/** A rider's report that a saved train is not updating. It names the public service and what
 * the app last saw, never the rider: no ticket, booking, name, location or device identity. */
export type StaleReportReason = "not_updating" | "not_moving" | "looks_wrong";
export type StaleReportTrust = "live" | "estimated" | "timetable" | "saved";

export interface StaleReport {
  trip: {
    id: string;
    source: string;
    nativeId: string;
    serviceDate: string;
    service: string | null;
    operator: string | null;
    countryCode: string | null;
    origin: string | null;
    destination: string | null;
  };
  reason: StaleReportReason;
  observed: {
    trust: StaleReportTrust;
    lastCheckedAt: string | null;
    lastPositionAt: string | null;
    refreshFailed: boolean;
  };
  note: string | null;
  app: { version: string; build: string; platform: string };
}

export class StaleReportValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(issues.join("; "));
    this.name = "StaleReportValidationError";
  }
}

const reasons = new Set<StaleReportReason>(["not_updating", "not_moving", "looks_wrong"]);
const trusts = new Set<StaleReportTrust>(["live", "estimated", "timetable", "saved"]);
const datePattern = /^\d{4}-\d{2}-\d{2}$/u;
export const staleReportNoteLimit = 280;

/** Free text is held to a short note and stripped of anything that reads like a booking
 * reference or contact detail before it is stored. */
export function redactNote(note: string): string {
  return note
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, "[email]")
    .replace(/\+?\d[\d\s().-]{7,}\d/gu, "[number]")
    .replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8}\b/gu, "[reference]")
    .replace(/\s+/gu, " ")
    .trim();
}

export function parseStaleReport(value: unknown): StaleReport {
  const issues: string[] = [];
  const object = (input: unknown, field: string): Record<string, unknown> => {
    if (input !== null && typeof input === "object" && !Array.isArray(input)) return input as Record<string, unknown>;
    issues.push(`${field} must be an object`);
    return {};
  };
  const text = (input: unknown, field: string, limit: number): string => {
    if (typeof input === "string" && input.trim() && [...input].length <= limit) return input.trim();
    issues.push(`${field} must be text of at most ${limit} characters`);
    return "";
  };
  const optionalText = (input: unknown, field: string, limit: number): string | null =>
    input === undefined || input === null ? null : text(input, field, limit);
  const optionalDate = (input: unknown, field: string): string | null => {
    if (input === undefined || input === null) return null;
    if (typeof input === "string" && input.length <= 40 && !Number.isNaN(Date.parse(input))) return new Date(input).toISOString();
    issues.push(`${field} must be an ISO date`);
    return null;
  };

  const body = object(value, "body");
  const trip = object(body.trip, "trip");
  const observed = object(body.observed, "observed");
  const app = object(body.app, "app");
  const serviceDate = text(trip.serviceDate, "trip.serviceDate", 10);
  if (serviceDate && !datePattern.test(serviceDate)) issues.push("trip.serviceDate must be an ISO date");
  const countryCode = optionalText(trip.countryCode, "trip.countryCode", 2);
  if (countryCode !== null && !/^[A-Z]{2}$/u.test(countryCode)) issues.push("trip.countryCode must be two capital letters");
  const reason = body.reason as StaleReportReason;
  if (!reasons.has(reason)) issues.push("reason is not recognized");
  const trust = observed.trust as StaleReportTrust;
  if (!trusts.has(trust)) issues.push("observed.trust is not recognized");
  if (typeof observed.refreshFailed !== "boolean") issues.push("observed.refreshFailed must be true or false");
  let note: string | null = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string" || [...body.note].length > staleReportNoteLimit) {
      issues.push(`note allows ${staleReportNoteLimit} characters`);
    } else {
      note = redactNote(body.note) || null;
    }
  }

  const report: StaleReport = {
    trip: {
      id: text(trip.id, "trip.id", 200),
      source: text(trip.source, "trip.source", 30),
      nativeId: text(trip.nativeId, "trip.nativeId", 200),
      serviceDate,
      service: optionalText(trip.service, "trip.service", 120),
      operator: optionalText(trip.operator, "trip.operator", 120),
      countryCode,
      origin: optionalText(trip.origin, "trip.origin", 120),
      destination: optionalText(trip.destination, "trip.destination", 120),
    },
    reason,
    observed: {
      trust,
      lastCheckedAt: optionalDate(observed.lastCheckedAt, "observed.lastCheckedAt"),
      lastPositionAt: optionalDate(observed.lastPositionAt, "observed.lastPositionAt"),
      refreshFailed: observed.refreshFailed === true,
    },
    note,
    app: {
      version: text(app.version, "app.version", 20),
      build: text(app.build, "app.build", 20),
      platform: text(app.platform, "app.platform", 20),
    },
  };
  if (issues.length > 0) throw new StaleReportValidationError(issues);
  return report;
}

export const staleReasonWords: Record<StaleReportReason, string> = {
  not_updating: "Times not updating",
  not_moving: "Train not moving on the map",
  looks_wrong: "Something looks wrong",
};

export interface StaleReportDigestGroup {
  tripId: string;
  source: string;
  serviceDate: string;
  service: string | null;
  operator: string | null;
  countryCode: string | null;
  route: string | null;
  reporters: number;
  reasons: StaleReportReason[];
  lastCheckedAt: string | null;
  lastPositionAt: string | null;
  refreshFailed: number;
  trust: StaleReportTrust[];
  notes: string[];
  firstAt: string;
  lastAt: string;
  appVersions: string[];
}

/** The day's reports as a plain-text email body, the most-reported trains first, grouped by
 * source so a broken feed reads as one problem rather than many. */
export function staleReportDigestText(groups: StaleReportDigestGroup[], now: Date): string {
  const total = groups.reduce((sum, group) => sum + group.reporters, 0);
  const bySource = new Map<string, number>();
  for (const group of groups) bySource.set(group.source, (bySource.get(group.source) ?? 0) + group.reporters);
  const lines = [
    `Roundhouse stale-train reports, ${now.toISOString().slice(0, 10)}`,
    "",
    `${total} report${total === 1 ? "" : "s"} about ${groups.length} train${groups.length === 1 ? "" : "s"}.`,
    "By source: " + [...bySource].sort((a, b) => b[1] - a[1]).map(([source, count]) => `${source} ${count}`).join(", "),
    "",
  ];
  const ordered = [...groups].sort((a, b) => b.reporters - a.reporters || a.lastAt.localeCompare(b.lastAt));
  for (const group of ordered) {
    lines.push(`• ${group.service ?? group.tripId}${group.operator ? ` (${group.operator})` : ""}, ${group.countryCode ?? "??"}, ${group.serviceDate}`);
    if (group.route) lines.push(`  ${group.route}`);
    lines.push(`  ${group.reporters} rider${group.reporters === 1 ? "" : "s"}: ${group.reasons.map((reason) => staleReasonWords[reason]).join("; ")}`);
    lines.push(`  App saw: ${group.trust.join("/")}; last checked ${group.lastCheckedAt ?? "never"}; last position ${group.lastPositionAt ?? "none"}; refresh failed for ${group.refreshFailed}`);
    lines.push(`  Trip ${group.tripId} via ${group.source}; reported ${group.firstAt} to ${group.lastAt}; app ${group.appVersions.join(", ")}`);
    for (const note of group.notes) lines.push(`  Note: “${note}”`);
    lines.push("");
  }
  lines.push("Reports carry no ticket, booking, name, location or device identity. Rows are deleted after 30 days.");
  return lines.join("\n");
}
