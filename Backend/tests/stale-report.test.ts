import { describe, expect, it } from "vitest";
import { redactNote, staleReportDigestText, type StaleReportDigestGroup } from "../src/domain/stale-report.js";

const group = (overrides: Partial<StaleReportDigestGroup>): StaleReportDigestGroup => ({
  tripId: "us:amtraker:171-18", source: "amtraker", serviceDate: "2026-12-02", service: "Northeast Regional 171",
  operator: "Amtrak", countryCode: "US", route: "Washington Union → New York Penn", reporters: 1,
  reasons: ["not_updating"], lastCheckedAt: "2026-12-02T15:00:00.000Z", lastPositionAt: null, refreshFailed: 0,
  trust: ["live"], notes: [], firstAt: "2026-12-02T15:01:00.000Z", lastAt: "2026-12-02T15:01:00.000Z",
  appVersions: ["1.8.5 (40) iOS"], ...overrides,
});

describe("stale-train report notes", () => {
  it("removes contact details and booking-like references but keeps train words", () => {
    expect(redactNote("ICE 1234 stuck. Email me at rider@example.com or +44 20 7946 0958, ref K7Q2MX"))
      .toBe("ICE 1234 stuck. Email me at [email] or [number], ref [reference]");
    expect(redactNote("  Still showing\nWilmington  ")).toBe("Still showing Wilmington");
  });
});

describe("stale-train digest", () => {
  it("leads with the most-reported train and totals by source", () => {
    const text = staleReportDigestText([
      group({}),
      group({ tripId: "se:trafiklab:1482", source: "trafiklab", service: "Öresundståg 1482", operator: "Skånetrafiken",
        countryCode: "SE", reporters: 3, reasons: ["not_moving", "not_updating"], notes: ["Map frozen at Lund"] }),
    ], new Date("2026-12-03T14:00:00Z"));
    expect(text).toContain("4 reports about 2 trains.");
    expect(text).toContain("By source: trafiklab 3, amtraker 1");
    expect(text.indexOf("Öresundståg 1482")).toBeLessThan(text.indexOf("Northeast Regional 171"));
    expect(text).toContain("3 riders: Train not moving on the map; Times not updating");
    expect(text).toContain("Note: “Map frozen at Lund”");
  });
});
