import { env, runInDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { TrainTrackerWatcher } from "../src/cloudflare/watcher-object.js";
import { staleReportMessage } from "../src/cloudflare/stale-report-routes.js";
import { RailProviderNotFoundError } from "../src/providers/provider.js";

const stub = () => env.WATCHER.getByName("global");
const report = (overrides: Record<string, unknown> = {}) => ({
  trip: { id: "us:amtraker:171-18", source: "amtraker", nativeId: "171-18", serviceDate: "2026-12-02",
    service: "Northeast Regional 171", operator: "Amtrak", countryCode: "US", origin: "Washington Union", destination: "New York Penn" },
  reason: "not_updating",
  observed: { trust: "live", lastCheckedAt: "2026-12-02T15:00:00Z", lastPositionAt: "2026-12-02T14:31:00Z", refreshFailed: false },
  note: "Stuck at Wilmington for 40 min. Booking ABC123, call +1 555 010 9999",
  app: { version: "1.8.5", build: "40", platform: "iOS" },
  ...overrides,
});
const post = (value: unknown, ip = "203.0.113.7") => SELF.fetch("https://roundhouse.test/v1/stale-reports", {
  method: "POST", headers: { "content-type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify(value),
});

describe("stale-train reports", () => {
  it("records a report once per rider and train, redacts the note and keeps no identity", async () => {
    expect((await post(report())).status).toBe(202);
    expect((await post(report({ reason: "not_moving" }))).status).toBe(202);
    expect((await post(report(), "198.51.100.4")).status).toBe(202);
    await runInDurableObject(stub(), async (_instance, state) => {
      const rows = state.storage.sql.exec("SELECT * FROM stale_reports").toArray();
      expect(rows).toHaveLength(2);
      const text = JSON.stringify(rows);
      expect(text).not.toMatch(/203\.0\.113|198\.51\.100|ABC123|555 010/u);
      expect(text).toContain("[reference]");
      expect(text).toContain("[number]");
      expect(rows.map((row) => row.reason).sort()).toEqual(["not_moving", "not_updating"]);
    });
  });

  it("rejects malformed reports and other methods", async () => {
    expect((await post(report({ reason: "spam" }))).status).toBe(400);
    expect((await post(report({ observed: { trust: "live" } }))).status).toBe(400);
    expect((await post(report({ note: "x".repeat(281) }))).status).toBe(400);
    expect((await SELF.fetch("https://roundhouse.test/v1/stale-reports")).status).toBe(405);
  });

  it("limits one network to twenty trains a day", async () => {
    for (let index = 0; index < 20; index += 1) {
      const trip = { ...report().trip, id: `us:amtraker:${index}`, nativeId: `${index}` };
      expect((await post(report({ trip }), "192.0.2.9")).status).toBe(202);
    }
    expect((await post(report({ trip: { ...report().trip, id: "us:amtraker:x", nativeId: "x" } }), "192.0.2.9")).status).toBe(429);
  });

  it("groups pending reports into one daily digest and waits a day before the next", async () => {
    await post(report(), "192.0.2.50");
    await post(report(), "192.0.2.51");
    await runInDurableObject(stub(), async (instance) => {
      const watcher = instance as TrainTrackerWatcher;
      const sent: Array<{ from: string; to: string }> = [];
      Object.assign(watcher, { env: { ...watcher["env"], STALE_REPORT_TO: "support@example.test",
        STALE_REPORT_MAIL: { send: async (message: { from: string; to: string }) => { sent.push({ from: message.from, to: message.to }); } } } });
      const now = Date.now() + 1_000;
      expect(await watcher.sendStaleReportDigest(now)).toBe("sent");
      expect(sent).toEqual([{ from: "reports@gettraintracker.com", to: "support@example.test" }]);
      expect(await watcher.sendStaleReportDigest(now + 60_000)).toBe("not_due");
      expect(await watcher.sendStaleReportDigest(now + 25 * 3_600_000)).toBe("nothing");
    });
  });

  it("writes a readable plain-text message", () => {
    const raw = staleReportMessage("Northeast Regional 171 · 2 riders", new Date("2026-12-02T15:00:00Z"), "support@example.test");
    expect(raw).toContain("From: Roundhouse Reports <reports@gettraintracker.com>");
    expect(raw).toContain("Content-Transfer-Encoding: base64");
    const body = raw.split("\r\n\r\n")[1]!.replace(/\r\n/gu, "");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("Northeast Regional 171 · 2 riders");
  });
});

describe("trip snapshots for a day the train does not run", () => {
  it("answer 404 rather than an internal error", async () => {
    // RPC dispatches through the class, so the stand-in goes on the prototype and is restored.
    let original: TrainTrackerWatcher["snapshot"] | undefined;
    await runInDurableObject(stub(), async (instance) => {
      const prototype = Object.getPrototypeOf(instance) as TrainTrackerWatcher;
      original = prototype.snapshot;
      prototype.snapshot = async () => { throw new RailProviderNotFoundError(); };
    });
    try {
      const response = await SELF.fetch("https://roundhouse.test/v1/trips/snapshot?id=us:amtraker:1-2&source=amtraker&nativeId=1-2&serviceDate=2026-11-30");
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "trip_not_found" });
    } finally {
      await runInDurableObject(stub(), async (instance) => {
        (Object.getPrototypeOf(instance) as TrainTrackerWatcher).snapshot = original!;
      });
    }
  });
});
