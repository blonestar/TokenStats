import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { SourceStatus, Warning } from '../shared/contracts'
import type { IngestionStore, SourceDefinition, UsageEvent } from './ingestion/contracts'
import type { ProviderModule } from './providers/contracts'
import { extractCopilotOtelSpan, scanCopilotOtelFile } from './copilot-otel'
import { emptySums, errorCode, formatSums, listCounts, safeName, tally, usageFieldSet, type Detail, type TokenSums } from './diagnostics/details'
import { sourceRoot } from './providers/discovery'

const SOURCE_ID = 'copilot-current-user'
const PARSER_VERSION = 'copilot-events-v4'
const SOURCE_DEFINITION: SourceDefinition = { sourceId: SOURCE_ID, providerId: 'copilot', label: 'GitHub Copilot', kind: 'copilot' }
const MAX_WARNINGS = 20
type Json = Record<string, unknown>
type UsageValues = Pick<UsageEvent, 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'reasoningOutputTokens' | 'totalTokens'>
/** One model request as recorded by the Copilot CLI session store (`assistant_usage_events`). */
export type CopilotStoreRow = UsageValues & { id: number; model: string; occurredAt: string }
export type CopilotStore = Map<string, CopilotStoreRow[]>

const object = (value: unknown): Json | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : undefined
const safeNumber = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
const text = (value: unknown, maximum = 200): string | null => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maximum ? value.trim() : null
const timestamp = (value: unknown): string | null => {
  const result = text(value)
  if (!result) return null
  // SQLite datetime('now') values carry no zone marker but are UTC.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(result) ? `${result.replace(' ', 'T')}Z` : result
  return Number.isNaN(Date.parse(normalized)) ? null : new Date(normalized).toISOString()
}
const sessionName = (value: string | undefined): string | null => value && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value) ? value : null
const hash = (...parts: string[]): string => createHash('sha256').update(parts.join('\0')).digest('hex')
const warn = (warnings: Warning[], message: string): void => { if (warnings.length < MAX_WARNINGS) warnings.push({ message, count: 1 }) }
const keys = [['inputTokens', 'inputTokens'], ['outputTokens', 'outputTokens'], ['cacheReadTokens', 'cachedInputTokens'], ['cacheWriteTokens', 'cacheWriteInputTokens'], ['reasoningTokens', 'reasoningOutputTokens']] as const

function parseUsage(usage: Json): UsageValues | null {
  const values = { inputTokens: null, outputTokens: null, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningOutputTokens: null, totalTokens: null } as UsageValues
  let found = false
  for (const [source, target] of keys) {
    const value = safeNumber(usage[source])
    if (value !== null) { values[target] = value; found = true }
    else if (usage[source] !== undefined && usage[source] !== null) throw new Error('invalid token number')
  }
  const totalTokens = values.inputTokens !== null || values.outputTokens !== null ? (values.inputTokens ?? 0) + (values.outputTokens ?? 0) : null
  return found ? { ...values, totalTokens } : null
}

/** Copilot input counts include cache reads and writes, and output includes reasoning. */
function assertRelationships(values: UsageValues): void {
  if (values.inputTokens !== null && (values.cachedInputTokens ?? 0) + (values.cacheWriteInputTokens ?? 0) > values.inputTokens) throw new Error('invalid cache token relationship')
  if (values.outputTokens !== null && values.reasoningOutputTokens !== null && values.reasoningOutputTokens > values.outputTokens) throw new Error('invalid reasoning token relationship')
}

function event(values: UsageValues, eventId: string, sessionId: string, relativeFile: string, occurredAt: string, model: string, byteOffset: number): UsageEvent {
  return { ...values, eventId, sourceId: SOURCE_ID, sessionId, occurredAt, relativeFile, byteOffset, parserVersion: PARSER_VERSION, model }
}

/** Session/model aggregates share one ID so a newer aggregate replaces an older one. */
const aggregateId = (sessionId: string, model: string): string => hash('copilot', sessionId, model)

/** Per-request usage written by Copilot CLI 1.0.101 and later while the session is active. */
export function extractCopilotUsageRecord(record: Json, relativeFile: string, sessionId: string, byteOffset: number): UsageEvent | null {
  if (record.type !== 'session.usage_record') return null
  const usage = object(object(record.data)?.usage)
  const occurredAt = timestamp(record.timestamp)
  const model = text(usage?.model, 100)
  if (!usage || !occurredAt || !model) return null
  const accounting = object(usage.accounting)
  const owner = text(accounting?.sourceSessionId)
  if (owner && owner !== sessionId) return null
  const requestId = text(accounting?.usageId) ?? text(record.id)
  const values = parseUsage(usage)
  if (!requestId || !values || values.inputTokens === null || values.outputTokens === null) return null
  assertRelationships(values)
  return event(values, hash('copilot-usage', sessionId, requestId), sessionId, relativeFile, occurredAt, model, byteOffset)
}

/** Cumulative per-model totals from `session.shutdown` or a token-bearing `session.usage_checkpoint`. */
export function extractCopilotSnapshot(record: Json, relativeFile: string, sessionId: string, byteOffset: number): UsageEvent[] | null {
  if (record.type !== 'session.shutdown' && record.type !== 'session.usage_checkpoint') return null
  const data = object(record.data)
  const metrics = object(data?.modelMetrics) ?? object(object(data?.accountingSnapshot)?.modelMetrics)
  const occurredAt = timestamp(record.timestamp)
  if (!text(record.id) || !occurredAt || !metrics) return null
  const events: UsageEvent[] = []
  for (const [modelValue, metricValue] of Object.entries(metrics)) {
    const model = text(modelValue, 100)
    const usage = object(object(metricValue)?.usage)
    if (!model || !usage) continue
    const values = parseUsage(usage)
    if (values) events.push(event(values, aggregateId(sessionId, model), sessionId, relativeFile, occurredAt, model, byteOffset))
  }
  return events.length ? events : null
}

/** Output-only usage that Copilot CLI before 1.0.101 wrote on each assistant message. */
export function extractCopilotActiveMessage(record: Json, relativeFile: string, sessionId: string, byteOffset: number): UsageEvent | null {
  const data = object(record.data)
  const occurredAt = timestamp(record.timestamp)
  const model = text(data?.model, 100)
  if (record.type !== 'assistant.message' || !text(record.id) || !occurredAt || !model) return null
  const output = safeNumber(data?.outputTokens)
  if (data?.outputTokens !== undefined && output === null) throw new Error('invalid token number')
  if (output === null) return null
  return event({ inputTokens: null, outputTokens: output, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningOutputTokens: null, totalTokens: output }, aggregateId(sessionId, model), sessionId, relativeFile, occurredAt, model, byteOffset)
}

type ParsedEventsFile = { records: UsageEvent[]; snapshot: UsageEvent[]; position: number }

function parseEventsFile(content: Buffer, relativeFile: string, sessionId: string, warnings: Warning[]): ParsedEventsFile {
  const records = new Map<string, UsageEvent>()
  let snapshot: UsageEvent[] = []
  const tail = new Map<string, UsageEvent>()
  let position = 0
  while (position < content.length) {
    const end = content.indexOf(10, position)
    if (end < 0) break
    const offset = position
    const line = content.subarray(position, end).toString('utf8').trim()
    position = end + 1
    if (!line) continue
    try {
      const record = JSON.parse(line) as Json
      const usage = extractCopilotUsageRecord(record, relativeFile, sessionId, offset)
      if (usage) { records.set(usage.eventId, usage); continue }
      const totals = extractCopilotSnapshot(record, relativeFile, sessionId, offset)
      if (totals) { snapshot = totals; tail.clear(); continue }
      const message = extractCopilotActiveMessage(record, relativeFile, sessionId, offset)
      if (message) {
        const current = tail.get(message.eventId)
        tail.set(message.eventId, current ? { ...message, outputTokens: (current.outputTokens ?? 0) + (message.outputTokens ?? 0), totalTokens: (current.totalTokens ?? 0) + (message.totalTokens ?? 0) } : message)
      }
    } catch {
      warn(warnings, 'Skipped malformed or invalid Copilot usage record.')
    }
  }
  return { records: [...records.values()], snapshot: withTail(snapshot, tail), position }
}

/** Output written after the latest snapshot (a resumed or still-running older session) is added to that snapshot. */
function withTail(snapshot: UsageEvent[], tail: Map<string, UsageEvent>): UsageEvent[] {
  const merged = new Map(snapshot.map((item) => [item.eventId, item]))
  for (const [id, message] of tail) {
    const base = merged.get(id)
    merged.set(id, base ? { ...base, occurredAt: message.occurredAt, byteOffset: message.byteOffset, outputTokens: (base.outputTokens ?? 0) + (message.outputTokens ?? 0), totalTokens: (base.totalTokens ?? 0) + (message.outputTokens ?? 0) } : message)
  }
  return [...merged.values()]
}

const storeEvents = (rows: CopilotStoreRow[], sessionId: string, relativeFile: string): UsageEvent[] =>
  rows.map(({ id, model, occurredAt, ...values }) => event(values, hash('copilot-store', sessionId, String(id)), sessionId, relativeFile, occurredAt, model, 0))

const coverage = (events: UsageEvent[]): number => events.reduce((sum, item) => sum + (item.inputTokens ?? 0) + (item.outputTokens ?? 0), 0)

/**
 * Picks one complete view of a session, never a sum of views: per-request records,
 * then the CLI session store, then cumulative snapshots. The view covering the most
 * tokens wins, so a session resumed across CLI versions or one that crashed before
 * shutdown is not undercounted; ties keep the more granular view.
 */
export function selectCopilotSessionEvents(candidates: UsageEvent[][]): UsageEvent[] {
  let best: UsageEvent[] = []
  for (const candidate of candidates) if (candidate.length > 0 && (best.length === 0 || coverage(candidate) > coverage(best))) best = candidate
  return best
}

export function readCopilotStore(file: string | undefined, warnings: Warning[]): CopilotStore {
  const store: CopilotStore = new Map()
  if (!file) return store
  try { if (!lstatSync(file).isFile()) return store } catch { return store }
  let database: Database.Database | undefined
  try {
    database = new Database(file, { readonly: true, fileMustExist: true, timeout: 2000 })
    // Allowlisted numeric columns only; the same database also stores conversation text.
    const rows = database.prepare('SELECT id,session_id sessionId,model,input_tokens inputTokens,output_tokens outputTokens,cache_read_tokens cacheReadTokens,cache_write_tokens cacheWriteTokens,reasoning_tokens reasoningTokens,created_at createdAt FROM assistant_usage_events ORDER BY id').all() as Json[]
    for (const row of rows) {
      const sessionId = sessionName(typeof row.sessionId === 'string' ? row.sessionId : undefined)
      const model = text(row.model, 100)
      const occurredAt = timestamp(row.createdAt)
      const id = safeNumber(row.id)
      if (!sessionId || !model || !occurredAt || id === null) continue
      try {
        const values = parseUsage(row)
        if (!values || values.inputTokens === null || values.outputTokens === null) continue
        assertRelationships(values)
        const list = store.get(sessionId) ?? []
        list.push({ ...values, id, model, occurredAt })
        store.set(sessionId, list)
      } catch {
        warn(warnings, 'Skipped invalid Copilot session-store usage row.')
      }
    }
  } catch {
    warn(warnings, 'Could not read the Copilot session store; using session-state events only.')
    store.clear()
  } finally {
    database?.close()
  }
  return store
}

function files(root: string): string[] { const output: string[] = []; const visit = (directory: string): void => { for (const name of readdirSync(directory)) { const file = join(directory, name); const stat = lstatSync(file); if (stat.isSymbolicLink()) continue; if (stat.isDirectory()) visit(file); else if (stat.isFile() && name === 'events.jsonl') output.push(file) } }; try { visit(root) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }; return output.sort() }

type FileScan = { events: number; partial: boolean }

export function scanCopilotFile(db: IngestionStore, root: string, file: string, warnings: Warning[], store: CopilotStore = new Map()): FileScan {
  const relativeFile = relative(root, file).replaceAll('\\', '/')
  const sessionId = sessionName(relativeFile.split('/')[0])
  if (!sessionId) return { events: 0, partial: false }
  const content = readFileSync(file)
  const rows = store.get(sessionId) ?? []
  const inputs = `${content.length}|${rows.length}:${rows.at(-1)?.id ?? 0}|`
  const signature = db.getFileSignature(SOURCE_ID, relativeFile)
  if (db.getCursor(SOURCE_ID, relativeFile) === content.length && signature?.startsWith(inputs)) {
    db.activateFile(SOURCE_ID, relativeFile)
    return { events: 0, partial: signature.endsWith('|partial') }
  }
  const parsed = parseEventsFile(content, relativeFile, sessionId, warnings)
  const selected = selectCopilotSessionEvents([parsed.records, storeEvents(rows, sessionId, relativeFile), parsed.snapshot])
  const partial = selected.some((item) => item.inputTokens === null)
  const imported = db.reconcileSnapshot(SOURCE_ID, relativeFile, parsed.position, selected)
  db.setFileSignature(SOURCE_ID, relativeFile, `${inputs}${partial ? 'partial' : 'complete'}`)
  return { events: imported, partial }
}

export function scanCopilot(db: IngestionStore, sessionStateRoot: string, otelFile?: string, storeFile?: string): { files: number; events: number; warnings: Warning[]; status: SourceStatus } {
  const warnings: Warning[] = []
  const found = files(sessionStateRoot)
  const store = readCopilotStore(storeFile, warnings)
  let events = 0
  let partial = false
  for (const file of found) {
    const result = scanCopilotFile(db, sessionStateRoot, file, warnings, store)
    events += result.events
    partial ||= result.partial
  }
  const otel = otelFile ? scanCopilotOtelFile(db, otelFile, warnings) : null
  if (otel) events = Math.max(0, events + otel.events - otel.fallbackRemoved)
  const status: SourceStatus = otel && otel.files > 0 ? otel.status : found.length === 0 ? 'not found' : partial ? 'session-state fallback' : 'healthy'
  return { files: found.length + (otel?.files ?? 0), events, warnings, status }
}

const KNOWN_USAGE_FIELDS = new Set(['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'toolTokenCount', 'maxOutputTokens', 'maxPromptTokens'])
const REQUIRED_USAGE_FIELDS = ['inputTokens', 'outputTokens']
const STORE_COLUMNS = ['id', 'session_id', 'model', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'reasoning_tokens', 'created_at']

const addSums = (sums: TokenSums, events: readonly UsageEvent[]): void => {
  for (const item of events) {
    sums.input += item.inputTokens ?? 0
    sums.cacheRead += item.cachedInputTokens ?? 0
    sums.cacheWrite += item.cacheWriteInputTokens ?? 0
    sums.output += item.outputTokens ?? 0
    sums.reasoning += item.reasoningOutputTokens ?? 0
  }
}

/** Store columns and row counts; only the schema and allowlisted numeric columns are read. */
function storeDetails(storeFile: string): string {
  try { if (!lstatSync(storeFile).isFile()) return 'not a file' } catch (error) { return errorCode(error) === 'ENOENT' ? 'missing' : errorCode(error) }
  let database: Database.Database | undefined
  try {
    database = new Database(storeFile, { readonly: true, fileMustExist: true, timeout: 2000 })
    const columns = new Set((database.prepare('PRAGMA table_info(assistant_usage_events)').all() as Array<{ name: string }>).map(({ name }) => name))
    if (columns.size === 0) return 'no assistant_usage_events table'
    const missing = STORE_COLUMNS.filter((column) => !columns.has(column))
    if (missing.length > 0) return `missing columns ${missing.join(', ')}`
    const { rows, sessions } = database.prepare('SELECT count(*) rows,count(DISTINCT session_id) sessions FROM assistant_usage_events').get() as { rows: number; sessions: number }
    return `${rows} rows in ${sessions} sessions`
  } catch (error) {
    return `unreadable (${errorCode(error)})`
  } finally {
    database?.close()
  }
}

function otelDetails(otelFile: string): string {
  let content: Buffer
  try { if (!lstatSync(otelFile).isFile()) return 'not a regular file (not read)'; content = readFileSync(otelFile) } catch (error) { return errorCode(error) === 'ENOENT' ? 'missing' : `unreadable (${errorCode(error)})` }
  let lines = 0
  let chatSpans = 0
  let imported = 0
  let malformed = 0
  for (const line of content.toString('utf8').split('\n')) {
    if (!line.trim()) continue
    lines += 1
    if (!line.includes('"chat"')) continue
    chatSpans += 1
    try { if (extractCopilotOtelSpan(line)) imported += 1 } catch { malformed += 1 }
  }
  return `${lines} lines · ${chatSpans} chat lines · ${imported} complete spans · ${malformed} invalid`
}

/**
 * Facts for problem reports: Copilot CLI versions, which usage records each session holds, the view chosen per
 * session, unknown usage token fields, the session store and OTel file, and token totals of the chosen views.
 */
export function copilotDetails(sessionStateRoot: string, storeFile: string, otelFile: string): Detail[] {
  const warnings: Warning[] = []
  const found = files(sessionStateRoot)
  const store = readCopilotStore(storeFile, warnings)
  const versions = new Map<string, number>()
  const records = new Map<string, number>()
  const views = new Map<string, number>()
  const fieldSets = new Map<string, number>()
  const models = new Map<string, number>()
  const unreadable = new Map<string, number>()
  const sums = emptySums()
  let bytes = 0
  let invalidFolders = 0
  for (const file of found) {
    const relativeFile = relative(sessionStateRoot, file).replaceAll('\\', '/')
    const sessionId = sessionName(relativeFile.split('/')[0])
    if (!sessionId) { invalidFolders += 1; continue }
    let content: Buffer
    try { content = readFileSync(file) } catch (error) { tally(unreadable, errorCode(error)); continue }
    bytes += content.length
    let version: string | null = null
    for (const line of content.toString('utf8').split('\n')) {
      if (!line.includes('"session.') && !line.includes('"assistant.message"')) continue
      let record: Json
      try { record = JSON.parse(line) as Json } catch { tally(records, 'malformed'); continue }
      const data = object(record.data)
      if (record.type === 'session.start') version = text(data?.copilotVersion, 40) ?? version
      else if (record.type === 'session.usage_record') {
        tally(records, 'session.usage_record')
        const usage = object(data?.usage)
        if (usage) tally(fieldSets, usageFieldSet(usage, KNOWN_USAGE_FIELDS, REQUIRED_USAGE_FIELDS))
      } else if (record.type === 'session.shutdown' || (record.type === 'session.usage_checkpoint' && (object(data?.modelMetrics) ?? object(object(data?.accountingSnapshot)?.modelMetrics)))) tally(records, String(record.type))
      else if (record.type === 'assistant.message' && data?.outputTokens !== undefined) tally(records, 'assistant.message outputTokens')
    }
    tally(versions, version ? safeName(version) : 'unknown')
    const parsed = parseEventsFile(content, relativeFile, sessionId, [])
    const fromStore = storeEvents(store.get(sessionId) ?? [], sessionId, relativeFile)
    const selected = selectCopilotSessionEvents([parsed.records, fromStore, parsed.snapshot])
    const view = selected.length === 0 ? 'no usage' : selected === parsed.records ? 'per-request records' : selected === fromStore ? 'session store' : selected.some((item) => item.inputTokens === null) ? 'output-only fallback' : 'session snapshot'
    tally(views, view)
    for (const item of selected) tally(models, safeName(item.model))
    addSums(sums, selected)
  }
  return [
    { label: 'events.jsonl files', value: `${found.length} · ${Math.round(bytes / 1024 / 1024)} MB · ${invalidFolders} with an unusable folder name · unreadable ${listCounts(unreadable)}` },
    { label: 'Copilot CLI versions (session.start)', value: listCounts(versions) },
    { label: 'usage records', value: listCounts(records) },
    { label: 'chosen view per session', value: listCounts(views) },
    { label: 'usage_record fields', value: listCounts(fieldSets) },
    { label: 'models (chosen views)', value: listCounts(models) },
    { label: 'tokens in chosen views', value: formatSums(sums) },
    { label: 'session store', value: storeDetails(storeFile) },
    { label: 'OTel file', value: otelDetails(otelFile) }
  ]
}

export const copilotProvider: ProviderModule = {
  id: 'copilot',
  definition: SOURCE_DEFINITION,
  discover: ({ home, env }) => {
    const copilotHome = sourceRoot(env.COPILOT_HOME, join(home, '.copilot'))
    const otelFile = sourceRoot(env.COPILOT_OTEL_FILE_EXPORTER_PATH, join(copilotHome, 'otel', 'tokenstats.jsonl'))
    const storeFile = join(copilotHome, 'session-store.db')
    return [{ ...SOURCE_DEFINITION, parserVersion: PARSER_VERSION, root: join(copilotHome, 'session-state'), scan: (store, root) => scanCopilot(store, root, otelFile, storeFile), countFiles: (root) => files(root).length, relatedFiles: [{ label: 'OTel file', path: otelFile }, { label: 'Session store', path: storeFile }], details: (root) => copilotDetails(root, storeFile, otelFile) }]
  }
}
export { PARSER_VERSION, SOURCE_ID }
