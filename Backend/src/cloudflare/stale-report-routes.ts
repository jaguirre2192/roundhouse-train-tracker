import { parseStaleReport, StaleReportValidationError, staleReportDigestText } from "../domain/stale-report.js";
import { boundedJSONBody, json } from "./http.js";
import { publicReadClientKey } from "./mutation-security.js";
import type { WorkerEnv } from "./env.js";
import type { TrainTrackerWatcher } from "./watcher-object.js";

/** A rider tells us a saved train is not updating. The answer never says whether anyone else
 * reported it, and a repeated report from the same network only refreshes the first one. */
export async function handleStaleReports(request: Request, env: WorkerEnv, watcher: DurableObjectStub<TrainTrackerWatcher>, path: string): Promise<Response | null> {
  if (path !== "/v1/stale-reports") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
  const body = await boundedJSONBody(request, 4_096);
  let report;
  try {
    report = parseStaleReport(body);
  } catch (error) {
    if (error instanceof StaleReportValidationError) return json({ error: "invalid_request", details: error.issues }, 400);
    throw error;
  }
  const outcome = await watcher.recordStaleReport(report, publicReadClientKey(request, env));
  if (outcome === "limited") return json({ error: "rate_limited" }, 429, { "retry-after": "3600" });
  return json({ received: true }, 202, { "cache-control": "no-store" });
}

export const staleReportSender = "reports@gettraintracker.com";

/** The plain-text digest as a minimal RFC 5322 message. */
export function staleReportMessage(text: string, now: Date, to: string): string {
  const id = `<stale-${now.getTime()}@gettraintracker.com>`;
  const body = Buffer.from(text, "utf8").toString("base64").replace(/.{76}/gu, "$&\r\n");
  return [
    `From: Roundhouse Reports <${staleReportSender}>`,
    `To: <${to}>`,
    `Subject: =?utf-8?B?${Buffer.from(`Roundhouse: stale-train reports ${now.toISOString().slice(0, 10)}`, "utf8").toString("base64")}?=`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: ${id}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
  ].join("\r\n");
}

export { staleReportDigestText };
