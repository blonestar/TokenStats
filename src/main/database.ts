import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createMigrationBackup, dataCounts, dataTables, type DatabaseDataCounts } from './database-backup'
import type { IngestionStore, LegacyUsage, ProviderMigration, SourceDefinition, UsageEvent } from './ingestion/contracts'
import { costKey, summarizeCosts, unknownCost } from './pricing'
import { providerMigrations as registeredProviderMigrations, sourceDefinitions as registeredSourceDefinitions } from './providers/registry'
import { DEFAULT_SOURCE_SETTINGS, type CostEstimate, type Dashboard, type DashboardBucket, type DashboardPeriod, type DashboardRange, type DiagnosticsStoredUsage, type SourceSettings, type SourceStatus, type TokenUsage, type DashboardUsage, type Warning } from '../shared/contracts'

export type { UsageEvent } from './ingestion/contracts'
export { verifyDatabaseBackup, type DatabaseDataCounts } from './database-backup'

export type TraySummary = {
  todayTokens: number
  monthTokens: number
  eventCount: number
  todayCost: CostEstimate
  monthCost: CostEstimate
}

export type DiagnosticsSnapshot = {
  schemaVersion: number
  providerMigrations: string[]
  sources: Record<string, { status: SourceStatus; parserVersion: string; lastSuccessfulScan: string | null }>
  events: Record<string, { events: number; includedEvents: number; firstEventAt: string | null; lastEventAt: string | null }>
  stored: Record<string, DiagnosticsStoredUsage>
  recentRunWarnings: Record<string, number>
  recentRuns: Array<{ sourceId: string; startedAt: string; finishedAt: string | null; status: string; filesScanned: number; eventsImported: number; warningCount: number; warnings: string[] }>
}

const warningMessages = (json: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(json)
    return Array.isArray(parsed) ? parsed.flatMap((warning) => typeof warning?.message === 'string' ? [warning.message] : []) : []
  } catch {
    return []
  }
}

const periods: DashboardPeriod[] = ['today', 'yesterday', 'thisWeek', 'lastWeek', 'thisMonth', 'lastMonth', 'last6Months']
const validPeriod = (value: unknown): DashboardPeriod => periods.includes(value as DashboardPeriod) ? value as DashboardPeriod : 'thisMonth'
const localDate = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const startOfDay = (date: Date): Date => { const value = new Date(date); value.setHours(0, 0, 0, 0); return value }
const startOfWeek = (date: Date): Date => { const value = startOfDay(date); const daysFromMonday = (value.getDay() + 6) % 7; value.setDate(value.getDate() - daysFromMonday); return value }
const dateBucket = (period: DashboardPeriod, start: Date, end: Date): DashboardBucket => {
  const days = (end.getTime() - start.getTime()) / 86_400_000
  if (period === 'today' || period === 'yesterday' || (period === 'custom' && days <= 1)) return 'hour'
  if (period === 'last6Months' || (period === 'custom' && days > 62)) return 'month'
  return 'day'
}
const rangeFromDates = (period: DashboardPeriod, start: Date, end: Date): DashboardRange => {
  const endLabel = new Date(end)
  endLabel.setDate(endLabel.getDate() - 1)
  return {
    start: start.toISOString(),
    end: end.toISOString(),
    startLabel: localDate(start),
    endLabel: localDate(endLabel),
    label: period === 'today' ? localDate(start) : `${localDate(start)} to ${localDate(endLabel)}`,
    bucket: dateBucket(period, start, end)
  }
}
function parseLocalDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? startOfDay(date) : null
}

function rangeFor(periodInput: unknown, now: Date): { period: DashboardPeriod; range: DashboardRange } {
  if (typeof periodInput === 'object' && periodInput !== null && (periodInput as { period?: unknown }).period === 'custom') {
    const custom = periodInput as { startDate?: unknown; endDate?: unknown }
    const start = parseLocalDate(custom.startDate)
    const selectedEnd = parseLocalDate(custom.endDate)
    if (start && selectedEnd && selectedEnd >= start) {
      const end = new Date(selectedEnd)
      end.setDate(end.getDate() + 1)
      return { period: 'custom', range: rangeFromDates('custom', start, end) }
    }
  }
  const period = validPeriod(periodInput); const today = startOfDay(now); let start: Date; let end: Date
  if (period === 'today') { start = today; end = new Date(start); end.setDate(end.getDate() + 1) }
  else if (period === 'yesterday') { end = today; start = new Date(end); start.setDate(start.getDate() - 1) }
  else if (period === 'thisWeek') { start = startOfWeek(today); end = new Date(start); end.setDate(end.getDate() + 7) }
  else if (period === 'lastWeek') { end = startOfWeek(today); start = new Date(end); start.setDate(start.getDate() - 7) }
  else if (period === 'thisMonth') { start = new Date(today); start.setDate(1); end = new Date(start); end.setMonth(end.getMonth() + 1) }
  else if (period === 'lastMonth') { end = new Date(today); end.setDate(1); start = new Date(end); start.setMonth(start.getMonth() - 1) }
  else { end = new Date(today); end.setDate(1); end.setMonth(end.getMonth() + 1); start = new Date(end); start.setMonth(start.getMonth() - 6) }
  return { period, range: rangeFromDates(period, start, end) }
}

const INSERT_EVENT = `INSERT OR IGNORE INTO usage_events (event_id,source_id,session_id,occurred_at,input_tokens,output_tokens,cached_input_tokens,cache_write_input_tokens,reasoning_output_tokens,total_tokens,relative_file,byte_offset,parser_version,inserted_at,model,included,cache_write_one_hour_input_tokens,supplemental,web_search_requests) VALUES (@eventId,@sourceId,@sessionId,@occurredAt,@inputTokens,@outputTokens,@cachedInputTokens,@cacheWriteInputTokens,@reasoningOutputTokens,@totalTokens,@relativeFile,@byteOffset,@parserVersion,@insertedAt,@model,@included,@cacheWriteOneHourInputTokens,@supplemental,@webSearchRequests)`
const UPDATE_EVENT = 'UPDATE usage_events SET source_id=@sourceId,session_id=@sessionId,occurred_at=@occurredAt,input_tokens=@inputTokens,output_tokens=@outputTokens,cached_input_tokens=@cachedInputTokens,cache_write_input_tokens=@cacheWriteInputTokens,reasoning_output_tokens=@reasoningOutputTokens,total_tokens=@totalTokens,relative_file=@relativeFile,byte_offset=@byteOffset,parser_version=@parserVersion,model=@model,included=@included,cache_write_one_hour_input_tokens=@cacheWriteOneHourInputTokens,supplemental=@supplemental,web_search_requests=@webSearchRequests WHERE event_id=@eventId'
const SELECT_EVENT = "SELECT event_id eventId,source_id sourceId,session_id sessionId,occurred_at occurredAt,input_tokens inputTokens,output_tokens outputTokens,cached_input_tokens cachedInputTokens,cache_write_input_tokens cacheWriteInputTokens,cache_write_one_hour_input_tokens cacheWriteOneHourInputTokens,reasoning_output_tokens reasoningOutputTokens,total_tokens totalTokens,relative_file relativeFile,byte_offset byteOffset,parser_version parserVersion,coalesce(model,'Unknown') model,included,supplemental,web_search_requests webSearchRequests FROM usage_events"
const eventRow = (event: UsageEvent): Record<string, unknown> => ({ ...event, cacheWriteOneHourInputTokens: event.cacheWriteOneHourInputTokens ?? null, included: event.included === false ? 0 : 1, supplemental: event.supplemental === true ? 1 : 0, webSearchRequests: event.webSearchRequests ?? null, insertedAt: new Date().toISOString() })
type StoredEventRow = Omit<UsageEvent, 'included' | 'supplemental'> & { included: number; supplemental: number }
const storedEvent = ({ included, supplemental, ...row }: StoredEventRow): UsageEvent => ({ ...row, included: included === 1, supplemental: supplemental === 1 })

const excludedSourceIds = (settings: SourceSettings): string[] => [...new Set([...settings.hiddenSourceIds, ...settings.excludedSourceIds])]
const sourceFilter = (excluded: readonly string[]): string => excluded.length === 0 ? '' : ` AND source_id NOT IN (${excluded.map(() => '?').join(',')})`
const tokenCategories = (totals: DashboardUsage): Dashboard['categories'] => {
  const count = (value: number | null): number => value ?? 0
  return [
    { category: 'Input', tokens: count(totals.inputTokens) },
    { category: 'Uncached input', tokens: Math.max(0, count(totals.inputTokens) - count(totals.cachedInputTokens) - count(totals.cacheWriteInputTokens)) },
    { category: 'Cache read', tokens: count(totals.cachedInputTokens) },
    { category: 'Cache write', tokens: count(totals.cacheWriteInputTokens) },
    { category: 'Output', tokens: count(totals.outputTokens) },
    { category: 'Reasoning', tokens: count(totals.reasoningOutputTokens) }
  ]
}

export class TokenDatabase implements IngestionStore {
  readonly db: Database.Database
  private readonly sourceDefinitions: readonly SourceDefinition[]
  private readonly providerMigrations: readonly ProviderMigration[]
  // WAL lets the scan worker's connection write while this connection keeps serving dashboard reads.
  constructor(file: string, sourceDefinitions: readonly SourceDefinition[] = registeredSourceDefinitions, providerMigrations: readonly ProviderMigration[] = registeredProviderMigrations) { mkdirSync(dirname(file), { recursive: true }); this.db = new Database(file); this.db.pragma('journal_mode = WAL'); this.db.pragma('busy_timeout = 10000'); this.sourceDefinitions = sourceDefinitions; this.providerMigrations = providerMigrations; this.migrate() }
  private migrate(): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, parser_version TEXT NOT NULL, last_successful_scan TEXT);
CREATE TABLE IF NOT EXISTS source_cursors (source_id TEXT NOT NULL, relative_file TEXT NOT NULL, byte_offset INTEGER NOT NULL, PRIMARY KEY(source_id, relative_file));
CREATE TABLE IF NOT EXISTS scan_runs (id INTEGER PRIMARY KEY, source_id TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, files_scanned INTEGER NOT NULL DEFAULT 0, events_imported INTEGER NOT NULL DEFAULT 0, warning_count INTEGER NOT NULL DEFAULT 0, warnings_json TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS usage_events (event_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, session_id TEXT NOT NULL, occurred_at TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, cached_input_tokens INTEGER, cache_write_input_tokens INTEGER, reasoning_output_tokens INTEGER, total_tokens INTEGER, relative_file TEXT NOT NULL, byte_offset INTEGER NOT NULL, parser_version TEXT NOT NULL, inserted_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS provider_migrations (migration_id TEXT NOT NULL, version INTEGER NOT NULL, applied_at TEXT NOT NULL, PRIMARY KEY(migration_id, version));
INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(1, datetime('now'));`)
    const hasV2 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=2').get()
    if (!hasV2) this.db.transaction(() => { this.db.exec('ALTER TABLE usage_events ADD COLUMN model TEXT'); this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(2, datetime('now'))").run() })()
    const hasV3 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=3').get()
    if (!hasV3) this.db.transaction(() => { this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(3, datetime('now'))").run() })()
    const hasV4 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=4').get()
    if (!hasV4) this.db.transaction(() => {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN included INTEGER NOT NULL DEFAULT 1; CREATE TABLE IF NOT EXISTS source_file_signatures (source_id TEXT NOT NULL, relative_file TEXT NOT NULL, prefix_hash TEXT NOT NULL, PRIMARY KEY(source_id, relative_file));')
      this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(4, datetime('now'))").run()
    })()
    const hasV5 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=5').get()
    if (!hasV5) this.db.transaction(() => {
      this.db.exec('ALTER TABLE source_file_signatures RENAME COLUMN prefix_hash TO file_signature')
      this.db.exec('DELETE FROM source_file_signatures')
      this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(5, datetime('now'))").run()
    })()
    const hasV6 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=6').get()
    if (!hasV6) this.db.transaction(() => {
      this.db.exec('CREATE TABLE IF NOT EXISTS provider_migrations (migration_id TEXT NOT NULL, version INTEGER NOT NULL, applied_at TEXT NOT NULL, PRIMARY KEY(migration_id, version))')
      this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(6, datetime('now'))").run()
    })()
    const hasV7 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=7').get()
    if (!hasV7) this.db.transaction(() => {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN cache_write_one_hour_input_tokens INTEGER')
      this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(7, datetime('now'))").run()
    })()
    const hasV8 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=8').get()
    if (!hasV8) this.db.transaction(() => {
      this.db.exec('CREATE INDEX IF NOT EXISTS usage_events_source_session ON usage_events(source_id, session_id)')
      this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(8, datetime('now'))").run()
    })()
    const hasV9 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=9').get()
    if (!hasV9) this.db.transaction(() => {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN supplemental INTEGER NOT NULL DEFAULT 0; ALTER TABLE usage_events ADD COLUMN web_search_requests INTEGER')
      this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(9, datetime('now'))").run()
    })()
    const hasV10 = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=10').get()
    if (!hasV10) this.db.transaction(() => {
      // Every dashboard and tray query filters by occurred_at; without this index each one reads the whole table.
      this.db.exec('CREATE INDEX IF NOT EXISTS usage_events_occurred_at ON usage_events(occurred_at)')
      this.db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES(10, datetime('now'))").run()
    })()
    const applied = this.db.prepare('SELECT 1 FROM provider_migrations WHERE migration_id=? AND version=?')
    const record = this.db.prepare('INSERT INTO provider_migrations(migration_id,version,applied_at) VALUES(?,?,?)')
    for (const migration of this.providerMigrations) {
      if (applied.get(migration.id, migration.version)) continue
      if (migration.requiresBackup?.(this.db)) {
        // Without a verified backup the migration stays pending and is retried on the next start; providers check providerMigrationPending.
        try { createMigrationBackup(this.db, migration) } catch { continue }
      }
      this.db.transaction(() => {
        migration.migrate(this.db)
        record.run(migration.id, migration.version, new Date().toISOString())
      })()
    }
  }
  providerMigrationPending(id: string, version: number): boolean { return this.providerMigrations.some((migration) => migration.id === id && migration.version === version) && !this.db.prepare('SELECT 1 FROM provider_migrations WHERE migration_id=? AND version=?').get(id, version) }
  transaction<T>(work: () => T): T { return this.db.transaction(work)() }
  legacyEvents(sourceId: string, sessionId: string, parserVersion: string): LegacyUsage[] { return this.db.prepare('SELECT input_tokens inputTokens,output_tokens outputTokens,cached_input_tokens cachedInputTokens,cache_write_input_tokens cacheWriteInputTokens,reasoning_output_tokens reasoningOutputTokens,total_tokens totalTokens,occurred_at occurredAt FROM usage_events WHERE source_id=? AND session_id=? AND parser_version<>? ORDER BY inserted_at,byte_offset,occurred_at').all(sourceId, sessionId, parserVersion) as LegacyUsage[] }
  deleteLegacyEvents(sourceId: string, sessionId: string, parserVersion: string): number { return Number(this.db.prepare('DELETE FROM usage_events WHERE source_id=? AND session_id=? AND parser_version<>?').run(sourceId, sessionId, parserVersion).changes) }
  findEvents(sourceId: string, eventIds: readonly string[]): UsageEvent[] { const find = this.db.prepare(`${SELECT_EVENT} WHERE source_id=? AND event_id=?`); return eventIds.flatMap((eventId) => { const row = find.get(sourceId, eventId) as StoredEventRow | undefined; return row ? [storedEvent(row)] : [] }) }
  deleteEvents(sourceId: string, eventIds: readonly string[]): number { const remove = this.db.prepare('DELETE FROM usage_events WHERE source_id=? AND event_id=?'); return this.db.transaction(() => eventIds.reduce((count, eventId) => count + Number(remove.run(sourceId, eventId).changes), 0))() }
  sessionEvents(sourceId: string, sessionId: string): UsageEvent[] { return (this.db.prepare(`${SELECT_EVENT} WHERE source_id=? AND session_id=? ORDER BY occurred_at,event_id`).all(sourceId, sessionId) as StoredEventRow[]).map(storedEvent) }
  getCursor(sourceId: string, relativeFile: string): number { return this.db.prepare('SELECT byte_offset FROM source_cursors WHERE source_id=? AND relative_file=?').pluck().get(sourceId, relativeFile) as number | undefined ?? 0 }
  getFileSignature(sourceId: string, relativeFile: string): string | null { return this.db.prepare('SELECT file_signature FROM source_file_signatures WHERE source_id=? AND relative_file=?').pluck().get(sourceId, relativeFile) as string | undefined ?? null }
  setFileSignature(sourceId: string, relativeFile: string, signature: string): void { this.db.prepare('INSERT INTO source_file_signatures VALUES(?,?,?) ON CONFLICT(source_id,relative_file) DO UPDATE SET file_signature=excluded.file_signature').run(sourceId, relativeFile, signature) }
  resetFileTracking(sourceId: string, relativeFile: string): void { this.db.transaction(() => { this.db.prepare('DELETE FROM source_cursors WHERE source_id=? AND relative_file=?').run(sourceId, relativeFile); this.db.prepare('DELETE FROM source_file_signatures WHERE source_id=? AND relative_file=?').run(sourceId, relativeFile) })() }
  writeFile(sourceId: string, relativeFile: string, cursor: number, events: UsageEvent[], updateExisting = false): number {
    const insert = this.db.prepare(INSERT_EVENT)
    const backfill = this.db.prepare("UPDATE usage_events SET model=? WHERE event_id=? AND (model IS NULL OR model='Unknown') AND ? <> 'Unknown'")
    const update = this.db.prepare(UPDATE_EVENT)
    const write = this.db.transaction(() => { let inserted = 0; for (const event of events) { const values = eventRow(event); const changed = insert.run(values).changes; inserted += changed; if (changed === 0 && updateExisting) update.run(values); else backfill.run(event.model, event.eventId, event.model) } this.db.prepare('INSERT INTO source_cursors VALUES(?,?,?) ON CONFLICT(source_id,relative_file) DO UPDATE SET byte_offset=excluded.byte_offset').run(sourceId, relativeFile, cursor); return inserted })
    return write()
  }
  reconcileSnapshot(sourceId: string, relativeFile: string, cursor: number, events: UsageEvent[]): number {
    if (events.length === 0) return this.writeFile(sourceId, relativeFile, cursor, [])
    const insert = this.db.prepare(INSERT_EVENT)
    const update = this.db.prepare(UPDATE_EVENT)
    const ids = events.map((event) => event.eventId)
    const stale = this.db.prepare(`DELETE FROM usage_events WHERE source_id=? AND relative_file=? AND session_id=? AND event_id NOT IN (${ids.map(() => '?').join(',')})`)
    return this.db.transaction(() => { let inserted = 0; for (const event of events) { const values = eventRow(event); const changed = insert.run(values).changes; inserted += changed; if (changed === 0) update.run(values) } stale.run(sourceId, relativeFile, events[0].sessionId, ...ids); this.db.prepare('INSERT INTO source_cursors VALUES(?,?,?) ON CONFLICT(source_id,relative_file) DO UPDATE SET byte_offset=excluded.byte_offset').run(sourceId, relativeFile, cursor); return inserted })()
  }
  activateFile(sourceId: string, relativeFile: string): number { return Number(this.db.prepare('UPDATE usage_events SET included=1 WHERE source_id=? AND relative_file=? AND included=0').run(sourceId, relativeFile).changes) }
  private usageAggregate(sourceId: string, relativeFile: string, sessionId: string, model: string, includeFile: boolean): TokenUsage & { count: number } {
    const fileClause = includeFile ? 'relative_file=?' : 'relative_file<>?'
    const row = this.db.prepare(`SELECT count(*) count,sum(input_tokens) inputTokens,sum(output_tokens) outputTokens,sum(cached_input_tokens) cachedInputTokens,sum(cache_write_input_tokens) cacheWriteInputTokens,sum(reasoning_output_tokens) reasoningOutputTokens,sum(total_tokens) totalTokens FROM usage_events WHERE source_id=? AND ${fileClause} AND session_id=? AND coalesce(model,'Unknown')=? AND included=1`).get(sourceId, relativeFile, sessionId, model) as TokenUsage & { count: number }
    return row
  }
  private usageAggregateAll(sourceId: string, relativeFile: string, sessionId: string, model: string): TokenUsage & { count: number } {
    const row = this.db.prepare('SELECT count(*) count,sum(input_tokens) inputTokens,sum(output_tokens) outputTokens,sum(cached_input_tokens) cachedInputTokens,sum(cache_write_input_tokens) cacheWriteInputTokens,sum(reasoning_output_tokens) reasoningOutputTokens,sum(total_tokens) totalTokens FROM usage_events WHERE source_id=? AND relative_file=? AND session_id=? AND coalesce(model,\'Unknown\')=?').get(sourceId, relativeFile, sessionId, model) as TokenUsage & { count: number }
    return row
  }
  fileEventCounts(sourceId: string, relativeFile: string): { total: number; included: number } { const row = this.db.prepare('SELECT count(*) total,sum(CASE WHEN included=1 THEN 1 ELSE 0 END) included FROM usage_events WHERE source_id=? AND relative_file=?').get(sourceId, relativeFile) as { total: number; included: number | null }; return { total: row.total, included: row.included ?? 0 } }
  deactivatePreferredFile(sourceId: string, relativeFile: string): number {
    const pairs = this.db.prepare('SELECT DISTINCT session_id sessionId,coalesce(model,\'Unknown\') model FROM usage_events WHERE source_id=? AND relative_file=?').all(sourceId, relativeFile) as Array<{ sessionId: string; model: string }>
    return this.db.transaction(() => {
      let restored = 0
      const fallbackCount = this.db.prepare('SELECT count(*) FROM usage_events WHERE source_id=? AND relative_file<>? AND session_id=? AND coalesce(model,\'Unknown\')=?')
      const deactivate = this.db.prepare('UPDATE usage_events SET included=0 WHERE source_id=? AND relative_file=? AND session_id=? AND coalesce(model,\'Unknown\')=? AND included<>0')
      const activateFallback = this.db.prepare('UPDATE usage_events SET included=1 WHERE source_id=? AND relative_file<>? AND session_id=? AND coalesce(model,\'Unknown\')=? AND included=0')
      const activateOtel = this.db.prepare('UPDATE usage_events SET included=1 WHERE source_id=? AND relative_file=? AND session_id=? AND coalesce(model,\'Unknown\')=? AND included=0')
      for (const pair of pairs) {
        if (Number(fallbackCount.pluck().get(sourceId, relativeFile, pair.sessionId, pair.model)) > 0) {
          deactivate.run(sourceId, relativeFile, pair.sessionId, pair.model)
          restored += Number(activateFallback.run(sourceId, relativeFile, pair.sessionId, pair.model).changes)
        } else {
          activateOtel.run(sourceId, relativeFile, pair.sessionId, pair.model)
        }
      }
      return restored
    })()
  }
  reconcilePreferredFile(sourceId: string, relativeFile: string): { removedFallback: number; activeEvents: number; completeEvents: number } {
    const pairs = this.db.prepare('SELECT DISTINCT session_id sessionId,coalesce(model,\'Unknown\') model FROM usage_events WHERE source_id=? AND relative_file=?').all(sourceId, relativeFile) as Array<{ sessionId: string; model: string }>
    let removedFallback = 0
    const reconcile = this.db.transaction(() => {
      for (const pair of pairs) {
        const otel = this.usageAggregateAll(sourceId, relativeFile, pair.sessionId, pair.model)
        const fallback = this.usageAggregate(sourceId, relativeFile, pair.sessionId, pair.model, false)
        const same = (fallbackValue: number | null, otelValue: number | null): boolean => fallbackValue === null || fallbackValue === otelValue
        const matches = fallback.count === 0 || (same(fallback.inputTokens, otel.inputTokens) && same(fallback.outputTokens, otel.outputTokens) && (fallback.inputTokens === null || same(fallback.totalTokens, otel.totalTokens)) && same(fallback.cachedInputTokens, otel.cachedInputTokens) && same(fallback.cacheWriteInputTokens, otel.cacheWriteInputTokens) && same(fallback.reasoningOutputTokens, otel.reasoningOutputTokens))
        this.db.prepare('UPDATE usage_events SET included=? WHERE source_id=? AND relative_file=? AND session_id=? AND coalesce(model,\'Unknown\')=?').run(matches ? 1 : 0, sourceId, relativeFile, pair.sessionId, pair.model)
        if (fallback.count > 0) removedFallback += Number(this.db.prepare('UPDATE usage_events SET included=? WHERE source_id=? AND relative_file<>? AND session_id=? AND coalesce(model,\'Unknown\')=? AND included<>?').run(matches ? 0 : 1, sourceId, relativeFile, pair.sessionId, pair.model, matches ? 0 : 1).changes)
      }
    })
    reconcile()
    const counts = this.fileEventCounts(sourceId, relativeFile)
    return { removedFallback, activeEvents: counts.included, completeEvents: counts.total }
  }
  beginScan(sourceId: string, kind: string, parserVersion: string): number {
    const source = this.db.prepare('SELECT parser_version FROM sources WHERE id=?').get(sourceId) as { parser_version: string } | undefined
    const begin = this.db.transaction(() => { if (source && source.parser_version !== parserVersion) { this.db.prepare('DELETE FROM source_cursors WHERE source_id=?').run(sourceId); this.db.prepare('DELETE FROM source_file_signatures WHERE source_id=?').run(sourceId) } this.db.prepare("INSERT INTO sources(id,kind,status,parser_version,last_successful_scan) VALUES(?,?, 'scanning', ?, NULL) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,status='scanning',parser_version=excluded.parser_version").run(sourceId, kind, parserVersion); return Number(this.db.prepare("INSERT INTO scan_runs(source_id,started_at,status) VALUES(?,?,'running')").run(sourceId, new Date().toISOString()).lastInsertRowid) })
    return begin()
  }
  finishScan(id: number, sourceId: string, result: { files: number; events: number; warnings: Warning[]; ok: boolean; status?: SourceStatus }): void { const now = new Date().toISOString(); const sourceStatus = result.ok ? (result.status ?? (result.files > 0 ? 'healthy' : 'not found')) : 'error'; this.db.prepare('UPDATE scan_runs SET finished_at=?,status=?,files_scanned=?,events_imported=?,warning_count=?,warnings_json=? WHERE id=?').run(now, result.ok ? 'success' : 'error', result.files, result.events, result.warnings.length, JSON.stringify(result.warnings), id); this.db.prepare('UPDATE sources SET status=?,last_successful_scan=CASE WHEN ? THEN ? ELSE last_successful_scan END WHERE id=?').run(sourceStatus, result.ok ? 1 : 0, now, sourceId) }
  dashboard(periodInput: unknown = 'thisMonth', now = new Date(), sourceSettings: SourceSettings = DEFAULT_SOURCE_SETTINGS): Dashboard {
    const { period, range } = rangeFor(periodInput, now); const excluded = excludedSourceIds(sourceSettings); const params = [range.start, range.end, ...excluded]
    const row = this.db.prepare(`SELECT count(*) eventCount,count(DISTINCT source_id || char(0) || session_id) sessionCount,count(DISTINCT strftime('%Y-%m-%d', occurred_at, 'localtime')) activeDayCount,coalesce(sum(input_tokens),0) inputTokens,coalesce(sum(output_tokens),0) outputTokens,coalesce(sum(cached_input_tokens),0) cachedInputTokens,coalesce(sum(cache_write_input_tokens),0) cacheWriteInputTokens,coalesce(sum(cache_write_one_hour_input_tokens),0) cacheWriteOneHourInputTokens,coalesce(sum(reasoning_output_tokens),0) reasoningOutputTokens,coalesce(sum(total_tokens),0) totalTokens FROM usage_events WHERE included=1 AND occurred_at>=? AND occurred_at<?${sourceFilter(excluded)}`).get(...params) as Record<string, number>
    const bucket = range.bucket === 'hour' ? "strftime('%Y-%m-%d %H:00', occurred_at, 'localtime')" : range.bucket === 'month' ? "strftime('%Y-%m', occurred_at, 'localtime')" : "strftime('%Y-%m-%d', occurred_at, 'localtime')"
    const costEvents = this.db.prepare(`SELECT source_id sourceId,coalesce(model,'Unknown') model,occurred_at occurredAt,input_tokens inputTokens,output_tokens outputTokens,cached_input_tokens cachedInputTokens,cache_write_input_tokens cacheWriteInputTokens,cache_write_one_hour_input_tokens cacheWriteOneHourInputTokens,reasoning_output_tokens reasoningOutputTokens,supplemental FROM usage_events WHERE included=1 AND occurred_at>=? AND occurred_at<?${sourceFilter(excluded)}`).all(...params) as Array<Pick<UsageEvent, 'sourceId' | 'model' | 'occurredAt' | 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'cacheWriteOneHourInputTokens' | 'reasoningOutputTokens' | 'supplemental'>>
    const costs = summarizeCosts(costEvents)
    const usage = 'coalesce(sum(input_tokens),0) inputTokens,coalesce(sum(output_tokens),0) outputTokens,coalesce(sum(cached_input_tokens),0) cachedInputTokens,coalesce(sum(cache_write_input_tokens),0) cacheWriteInputTokens,coalesce(sum(cache_write_one_hour_input_tokens),0) cacheWriteOneHourInputTokens,coalesce(sum(reasoning_output_tokens),0) reasoningOutputTokens,coalesce(sum(total_tokens),0) totalTokens'
    const trend = this.db.prepare(`SELECT ${bucket} bucket,coalesce(model,'Unknown') model,source_id sourceId,count(*) eventCount,${usage} FROM usage_events WHERE included=1 AND occurred_at>=? AND occurred_at<?${sourceFilter(excluded)} GROUP BY bucket,model,source_id ORDER BY bucket,model,source_id`).all(...params) as Dashboard['trend']
    type ModelTotalRow = DashboardUsage & { model: string; sourceId: string; eventCount: number; supplementalTokens: number }
    const modelTotalRows = this.db.prepare(`SELECT coalesce(model,'Unknown') model,source_id sourceId,count(*) eventCount,${usage},coalesce(sum(CASE WHEN supplemental=1 THEN total_tokens ELSE 0 END),0) supplementalTokens FROM usage_events WHERE included=1 AND occurred_at>=? AND occurred_at<?${sourceFilter(excluded)} GROUP BY model,source_id ORDER BY totalTokens DESC,model,source_id`).all(...params) as ModelTotalRow[]
    const modelTotals = modelTotalRows.map((model) => ({ ...model, estimatedCost: costs.bySeries.get(costKey(model.sourceId, model.model)) ?? unknownCost(model.eventCount) }))
    const daily = this.db.prepare(`SELECT ${bucket} day,coalesce(sum(total_tokens),0) totalTokens FROM usage_events WHERE included=1 AND occurred_at>=? AND occurred_at<?${sourceFilter(excluded)} GROUP BY day ORDER BY day DESC`).all(...params) as Dashboard['daily']
    const sources = this.sourceDefinitions.map(({ sourceId, providerId, label }) => { const source = this.db.prepare('SELECT status,last_successful_scan lastSuccessfulScan FROM sources WHERE id=?').get(sourceId) as { status: SourceStatus; lastSuccessfulScan: string | null } | undefined; const recent = this.db.prepare('SELECT files_scanned filesScanned,events_imported eventsImported,warnings_json FROM scan_runs WHERE source_id=? ORDER BY id DESC LIMIT 1').get(sourceId) as { filesScanned: number; eventsImported: number; warnings_json: string } | undefined; return { sourceId, providerId, label, status: source?.status ?? 'not scanned', lastSuccessfulScan: source?.lastSuccessfulScan ?? null, filesScanned: recent?.filesScanned ?? 0, eventsImported: recent?.eventsImported ?? 0, warnings: recent ? JSON.parse(recent.warnings_json) : [], visible: !sourceSettings.hiddenSourceIds.includes(sourceId), included: !sourceSettings.excludedSourceIds.includes(sourceId) } })
    const totals: DashboardUsage = { inputTokens: row.inputTokens, outputTokens: row.outputTokens, cachedInputTokens: row.cachedInputTokens, cacheWriteInputTokens: row.cacheWriteInputTokens, cacheWriteOneHourInputTokens: row.cacheWriteOneHourInputTokens, reasoningOutputTokens: row.reasoningOutputTokens, totalTokens: row.totalTokens }
    const categories = tokenCategories(totals)
    return { period, range, totals, estimatedCost: costs.total, pricingSnapshots: costs.snapshots, eventCount: row.eventCount, sessionCount: row.sessionCount, activeDayCount: row.activeDayCount, daily, trend, modelTotals, categories, sources }
  }
  traySummary(now = new Date(), sourceSettings: SourceSettings = DEFAULT_SOURCE_SETTINGS): TraySummary {
    const excluded = excludedSourceIds(sourceSettings)
    const today = rangeFor('today', now).range
    const month = rangeFor('thisMonth', now).range
    const totalIn = (range: DashboardRange): number => Number(this.db.prepare(`SELECT coalesce(sum(total_tokens),0) FROM usage_events WHERE included=1 AND occurred_at>=? AND occurred_at<?${sourceFilter(excluded)}`).pluck().get(range.start, range.end, ...excluded) ?? 0)
    const costIn = (range: DashboardRange): CostEstimate => {
      const events = this.db.prepare(`SELECT source_id sourceId,coalesce(model,'Unknown') model,occurred_at occurredAt,input_tokens inputTokens,output_tokens outputTokens,cached_input_tokens cachedInputTokens,cache_write_input_tokens cacheWriteInputTokens,cache_write_one_hour_input_tokens cacheWriteOneHourInputTokens,reasoning_output_tokens reasoningOutputTokens,supplemental FROM usage_events WHERE included=1 AND occurred_at>=? AND occurred_at<?${sourceFilter(excluded)}`).all(range.start, range.end, ...excluded) as Array<Pick<UsageEvent, 'sourceId' | 'model' | 'occurredAt' | 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'cacheWriteOneHourInputTokens' | 'reasoningOutputTokens' | 'supplemental'>>
      return summarizeCosts(events).total
    }
    return {
      todayTokens: totalIn(today),
      monthTokens: totalIn(month),
      eventCount: Number(this.db.prepare(`SELECT count(*) FROM usage_events WHERE included=1${sourceFilter(excluded)}`).pluck().get(...excluded) ?? 0),
      todayCost: costIn(today),
      monthCost: costIn(month)
    }
  }
  getDataCounts(): DatabaseDataCounts { return dataCounts(this.db) }
  // Non-content metadata for problem reports: no session IDs, file IDs, or token rows leave this method.
  diagnosticsSnapshot(recentRunLimit = 15, runsPerSource = 5): DiagnosticsSnapshot {
    const rows = <T>(sql: string, ...params: unknown[]): T[] => this.db.prepare(sql).all(...params) as T[]
    const sources = Object.fromEntries(rows<{ id: string; status: SourceStatus; parserVersion: string; lastSuccessfulScan: string | null }>('SELECT id,status,parser_version parserVersion,last_successful_scan lastSuccessfulScan FROM sources')
      .map(({ id, ...source }) => [id, source]))
    const events = Object.fromEntries(rows<{ sourceId: string; events: number; includedEvents: number; firstEventAt: string | null; lastEventAt: string | null }>('SELECT source_id sourceId,count(*) events,sum(included) includedEvents,min(occurred_at) firstEventAt,max(occurred_at) lastEventAt FROM usage_events GROUP BY source_id')
      .map(({ sourceId, ...stats }) => [sourceId, { ...stats, includedEvents: Number(stats.includedEvents ?? 0) }]))
    const recentRunWarnings = Object.fromEntries(rows<{ sourceId: string; warnings: number }>('SELECT source_id sourceId,sum(warning_count) warnings FROM (SELECT source_id,warning_count,row_number() OVER (PARTITION BY source_id ORDER BY id DESC) position FROM scan_runs) WHERE position<=? GROUP BY source_id', runsPerSource)
      .map(({ sourceId, warnings }) => [sourceId, Number(warnings ?? 0)]))
    const recentRuns = rows<{ sourceId: string; startedAt: string; finishedAt: string | null; status: string; filesScanned: number; eventsImported: number; warningCount: number; warningsJson: string }>('SELECT source_id sourceId,started_at startedAt,finished_at finishedAt,status,files_scanned filesScanned,events_imported eventsImported,warning_count warningCount,warnings_json warningsJson FROM scan_runs ORDER BY id DESC LIMIT ?', recentRunLimit)
      .map(({ warningsJson, ...run }) => ({ ...run, warnings: [...new Set(warningMessages(warningsJson))] }))
    const providerMigrations = rows<{ id: string }>("SELECT migration_id || '@' || version id FROM provider_migrations ORDER BY migration_id,version").map(({ id }) => id)
    return { schemaVersion: this.schemaVersion(), providerMigrations, sources, events, stored: this.storedUsage(), recentRunWarnings, recentRuns }
  }
  private storedUsage(modelLimit = 12): Record<string, DiagnosticsStoredUsage> {
    const rows = <T>(sql: string, ...params: unknown[]): T[] => this.db.prepare(sql).all(...params) as T[]
    const stored: Record<string, DiagnosticsStoredUsage> = {}
    const entry = (sourceId: string): DiagnosticsStoredUsage => stored[sourceId] ??= { tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 }, supplementalEvents: 0, eventsByParser: {}, eventsByModel: {}, trackedFiles: 0 }
    for (const row of rows<{ sourceId: string; parserVersion: string; events: number; input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number; total: number; supplemental: number }>('SELECT source_id sourceId,parser_version parserVersion,count(*) events,coalesce(sum(input_tokens),0) input,coalesce(sum(cached_input_tokens),0) cacheRead,coalesce(sum(cache_write_input_tokens),0) cacheWrite,coalesce(sum(output_tokens),0) output,coalesce(sum(reasoning_output_tokens),0) reasoning,coalesce(sum(total_tokens),0) total,sum(supplemental) supplemental FROM usage_events GROUP BY source_id,parser_version')) {
      const target = entry(row.sourceId)
      for (const key of ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning', 'total'] as const) target.tokens[key] += row[key]
      target.supplementalEvents += row.supplemental
      target.eventsByParser[row.parserVersion] = row.events
    }
    for (const row of rows<{ sourceId: string; model: string | null; events: number }>('SELECT source_id sourceId,model,events FROM (SELECT source_id,model,count(*) events,row_number() OVER (PARTITION BY source_id ORDER BY count(*) DESC,model) position FROM usage_events GROUP BY source_id,model) WHERE position<=?', modelLimit)) entry(row.sourceId).eventsByModel[row.model ?? 'unknown'] = row.events
    for (const row of rows<{ sourceId: string; files: number }>('SELECT source_id sourceId,count(*) files FROM source_cursors GROUP BY source_id')) entry(row.sourceId).trackedFiles = row.files
    return stored
  }
  schemaVersion(): number { return Number(this.db.prepare('SELECT max(version) FROM schema_migrations').pluck().get() ?? 0) }
  async backup(destination: string): Promise<void> { await this.db.backup(destination) }
  clearImportedData(): void {
    this.db.transaction(() => {
      for (const table of dataTables) this.db.prepare(`DELETE FROM ${table}`).run()
    })()
  }
  // Changes whenever another connection, such as the scan worker, commits to the database.
  dataVersion(): number { return Number(this.db.pragma('data_version', { simple: true })) }
  close(): void { this.db.close() }
}
