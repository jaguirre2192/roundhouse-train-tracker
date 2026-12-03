import { createHash } from "node:crypto";
import type { StaleReport, StaleReportDigestGroup, StaleReportReason, StaleReportTrust } from "../domain/stale-report.js";
import { createSchemaIfMissing } from "./schema-initialization.js";

interface ReportRow extends Record<string, SqlStorageValue> {
  trip_id: string; source: string; service_date: string; service: string | null; operator: string | null;
  country: string | null; origin: string | null; destination: string | null; reason: string; trust: string;
  last_checked: string | null; last_position: string | null; refresh_failed: number; note: string | null;
  app_version: string; received: number;
}

export const staleReportRetentionMilliseconds = 30 * 24 * 60 * 60_000;
export const staleReportDigestIntervalMilliseconds = 24 * 60 * 60_000;
/** A rider can report the same train once a day; reporting again only updates the row. */
const reporterWindowMilliseconds = 24 * 60 * 60_000;
/** One network may report at most this many different trains a day. */
export const staleReportsPerReporterPerDay = 20;

export type StaleReportOutcome = "recorded" | "updated" | "limited";

/** Rows hold the public service and what the app saw. The reporter is kept only as a salted
 * hash of the already opaque client key and the train, so it can neither be joined to other
 * tables nor reversed. */
export class StaleReportStore {
  private initialized = false;
  constructor(private readonly sql: SqlStorage) {}

  record(report: StaleReport, clientKey: string, now: number): StaleReportOutcome {
    this.prepare();
    const day = Math.floor(now / reporterWindowMilliseconds);
    const reporter = createHash("sha256").update(`stale-report:v1:${day}:${clientKey}`).digest("hex");
    const id = createHash("sha256").update(`${reporter}:${report.trip.id}`).digest("hex");
    const existing = this.sql.exec("SELECT 1 FROM stale_reports WHERE id = ?", id).toArray().length > 0;
    if (!existing) {
      const count = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM stale_reports WHERE reporter = ? AND received > ?",
        reporter, now - reporterWindowMilliseconds).one().n;
      if (count >= staleReportsPerReporterPerDay) return "limited";
    }
    this.sql.exec(`INSERT INTO stale_reports (id, reporter, trip_id, source, service_date, service, operator, country, origin,
        destination, reason, trust, last_checked, last_position, refresh_failed, note, app_version, received, digested)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT(id) DO UPDATE SET reason = excluded.reason, trust = excluded.trust, last_checked = excluded.last_checked,
        last_position = excluded.last_position, refresh_failed = excluded.refresh_failed,
        note = COALESCE(excluded.note, stale_reports.note), app_version = excluded.app_version, received = excluded.received`,
    id, reporter, report.trip.id, report.trip.source, report.trip.serviceDate, report.trip.service, report.trip.operator,
    report.trip.countryCode, report.trip.origin, report.trip.destination, report.reason, report.observed.trust,
    report.observed.lastCheckedAt, report.observed.lastPositionAt, report.observed.refreshFailed ? 1 : 0, report.note,
    `${report.app.version} (${report.app.build}) ${report.app.platform}`, now);
    return existing ? "updated" : "recorded";
  }

  /** Reports not yet sent in a digest, one group per train. */
  pendingGroups(): StaleReportDigestGroup[] {
    if (!this.hasTable()) return [];
    const rows = this.sql.exec<ReportRow>(`SELECT trip_id, source, service_date, service, operator, country, origin,
        destination, reason, trust, last_checked, last_position, refresh_failed, note, app_version, received
      FROM stale_reports WHERE digested = 0 ORDER BY received`).toArray();
    const groups = new Map<string, StaleReportDigestGroup>();
    const iso = (value: number) => new Date(value).toISOString();
    const latest = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);
    for (const row of rows) {
      const group = groups.get(row.trip_id) ?? {
        tripId: row.trip_id, source: row.source, serviceDate: row.service_date, service: row.service,
        operator: row.operator, countryCode: row.country,
        route: row.origin && row.destination ? `${row.origin} → ${row.destination}` : null,
        reporters: 0, reasons: [], lastCheckedAt: null, lastPositionAt: null, refreshFailed: 0, trust: [], notes: [],
        firstAt: iso(row.received), lastAt: iso(row.received), appVersions: [],
      };
      group.reporters += 1;
      const reason = row.reason as StaleReportReason;
      if (!group.reasons.includes(reason)) group.reasons.push(reason);
      const trust = row.trust as StaleReportTrust;
      if (!group.trust.includes(trust)) group.trust.push(trust);
      group.lastCheckedAt = latest(group.lastCheckedAt, row.last_checked);
      group.lastPositionAt = latest(group.lastPositionAt, row.last_position);
      group.refreshFailed += row.refresh_failed;
      if (row.note && group.notes.length < 5) group.notes.push(row.note);
      if (!group.appVersions.includes(row.app_version)) group.appVersions.push(row.app_version);
      group.lastAt = iso(row.received);
      groups.set(row.trip_id, group);
    }
    return [...groups.values()];
  }

  markDigested(now: number): void {
    if (!this.hasTable()) return;
    this.sql.exec("UPDATE stale_reports SET digested = 1 WHERE digested = 0 AND received <= ?", now);
    this.sql.exec("INSERT INTO stale_report_state (key, value) VALUES ('last_digest', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", now);
  }

  lastDigestAt(): number | null {
    if (!this.hasTable()) return null;
    const row = this.sql.exec<{ value: number }>("SELECT value FROM stale_report_state WHERE key = 'last_digest'").toArray()[0];
    return row?.value ?? null;
  }

  prune(now: number): void {
    if (!this.hasTable()) return;
    this.sql.exec("DELETE FROM stale_reports WHERE received <= ?", now - staleReportRetentionMilliseconds);
  }

  private hasTable(): boolean {
    return this.initialized || this.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'stale_reports'").toArray().length > 0;
  }

  private prepare(): void {
    if (this.initialized) return;
    createSchemaIfMissing(this.sql, `CREATE TABLE IF NOT EXISTS stale_reports (
      id TEXT PRIMARY KEY, reporter TEXT NOT NULL, trip_id TEXT NOT NULL, source TEXT NOT NULL, service_date TEXT NOT NULL,
      service TEXT, operator TEXT, country TEXT, origin TEXT, destination TEXT, reason TEXT NOT NULL, trust TEXT NOT NULL,
      last_checked TEXT, last_position TEXT, refresh_failed INTEGER NOT NULL, note TEXT, app_version TEXT NOT NULL,
      received INTEGER NOT NULL, digested INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS stale_reports_pending ON stale_reports (digested, received);
    CREATE INDEX IF NOT EXISTS stale_reports_reporter ON stale_reports (reporter, received);
    CREATE TABLE IF NOT EXISTS stale_report_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL)`);
    this.initialized = true;
  }
}
