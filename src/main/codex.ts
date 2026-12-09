import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs'
import nodePath from 'node:path'
import type Database from 'better-sqlite3'
import type { Warning } from '../shared/contracts'
import type { IngestionStore, LegacyUsage, ProviderMigration, ProviderScanResult, SourceDefinition, UsageEvent } from './ingestion/contracts'
import type { ProviderModule } from './providers/contracts'
import { sourceRoot, type PathApi } from './providers/discovery'
import { codexDetails } from './codex-diagnostics'

const SOURCE_ID = 'codex-current-user'
const PARSER_VERSION = 'codex-jsonl-v4'
const SOURCE_DEFINITION: SourceDefinition = { sourceId: SOURCE_ID, providerId: 'codex', label: 'Codex', kind: 'codex' }
const ROLLOUT_DIRECTORIES = ['sessions', 'archived_sessions'] as const
const MAX_WARNINGS = 20
const READ_CHUNK_BYTES = 64 * 1024
const MAX_HEAD_BYTES = 32 * 1024 * 1024
const TAIL_BYTES = 4096
const STATE_VERSION = 1
const UNKNOWN_MODEL = 'Unknown'
const MARKERS = ['last_token_usage', 'token_usage_record', 'turn_context', 'thread_settings'].map((marker) => Buffer.from(marker))

type Json = Record<string, unknown>
type Usage = Pick<UsageEvent, 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'reasoningOutputTokens' | 'totalTokens'>
// Parser state at a cursor: the last cumulative total, records not yet matched to a token_count, and the active model.
type ParserState = { total: string | null; pending: string[]; model: string }
// The lineage root is stored so a thread's token_count ids stay stable after an ancestor's file disappears.
type StoredState = ParserState & { version: typeof STATE_VERSION; cursor: number; tail: string; rootId: string }
export type CodexThread = { threadId: string; parentId: string | null; historyStartOrdinal: number | null }
export type RolloutFile = { threadKey: string; file: string; size: number }
type ParseContext = { thread: CodexThread; threadKey: string; rootId: string; legacy?: Map<string, string[]> }

const safeNumber = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
const text = (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null
const modelName = (value: unknown): string | null => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 100 ? value.trim() : null
const hash = (...parts: string[]): string => createHash('sha256').update(parts.join('\0')).digest('hex')
const usageFields = [['input_tokens', 'inputTokens'], ['cached_input_tokens', 'cachedInputTokens'], ['cache_write_input_tokens', 'cacheWriteInputTokens'], ['output_tokens', 'outputTokens'], ['reasoning_output_tokens', 'reasoningOutputTokens'], ['total_tokens', 'totalTokens']] as const
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.jsonl)?$/i
const FALLBACK_KEY = /^file-[0-9a-f]{64}$/

// Codex reports input including cached input and output including reasoning; the fields are stored as reported.
function parseUsage(value: unknown): Usage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const usage = value as Json
  const result: Usage = { inputTokens: null, outputTokens: null, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningOutputTokens: null, totalTokens: null }
  let numeric = false
  for (const [source, target] of usageFields) {
    const n = safeNumber(usage[source])
    if (n !== null) { result[target] = n; numeric = true } else if (usage[source] !== undefined && usage[source] !== null) throw new Error('invalid token number')
  }
  return numeric ? result : null
}

const usageKey = (usage: Usage): string => usageFields.map(([, field]) => usage[field] ?? '').join(',')

// The rollout file name ends with the thread id; files without one get a stable opaque key from their path below the rollout directory.
export function threadKeyForFile(relativePath: string): string {
  const normalized = relativePath.replaceAll('\\', '/')
  return UUID.exec(normalized.split('/').pop() ?? '')?.[1].toLowerCase() ?? `file-${hash('codex-file', normalized)}`
}

export function extractModel(line: string): string | null {
  return modelFromRecord(JSON.parse(line) as Json)
}

function modelFromRecord(record: Json): string | null {
  const payload = record.payload as Json | undefined
  if (record.type === 'turn_context') return modelName(payload?.model)
  if (record.type !== 'event_msg') return null
  const threadSettings = payload?.thread_settings as Json | undefined
  const collaborationMode = threadSettings?.collaboration_mode as Json | undefined
  const collaborationSettings = collaborationMode?.settings as Json | undefined
  return modelName(threadSettings?.model) ?? modelName(collaborationSettings?.model)
}

type RolloutLine = { bytes: Buffer; offset: number; nextOffset: number }
function* readLines(file: string, start: number): Generator<RolloutLine> {
  const descriptor = openSync(file, 'r')
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  let readOffset = start
  let pending = Buffer.alloc(0)
  let pendingOffset = start
  try {
    while (true) {
      const bytesRead = readSync(descriptor, chunk, 0, chunk.length, readOffset)
      if (bytesRead === 0) break
      const chunkData = chunk.subarray(0, bytesRead)
      const merged = pending.length > 0 ? Buffer.concat([pending, chunkData]) : chunkData
      let lineStart = 0
      while (true) {
        const newline = merged.indexOf(10, lineStart)
        if (newline < 0) break
        yield { bytes: merged.subarray(lineStart, newline), offset: pendingOffset + lineStart, nextOffset: pendingOffset + newline + 1 }
        lineStart = newline + 1
      }
      if (lineStart < merged.length) {
        pending = Buffer.from(merged.subarray(lineStart))
        pendingOffset += lineStart
      } else {
        pending = Buffer.alloc(0)
        pendingOffset = readOffset + bytesRead
      }
      readOffset += bytesRead
    }
  } finally {
    closeSync(descriptor)
  }
}

export function readThreadHead(file: string, threadKey: string): CodexThread {
  const fallback: CodexThread = { threadId: threadKey, parentId: null, historyStartOrdinal: null }
  for (const { bytes, offset } of readLines(file, 0)) {
    if (offset > MAX_HEAD_BYTES) return fallback
    try {
      const record = JSON.parse(bytes.toString('utf8')) as Json
      if (record.type !== 'session_meta') return fallback
      const payload = (record.payload ?? {}) as Json
      return { threadId: text(payload.id) ?? threadKey, parentId: text(payload.forked_from_id) ?? text(payload.parent_thread_id), historyStartOrdinal: safeNumber(payload.subagent_history_start_ordinal) }
    } catch {
      return fallback
    }
  }
  return fallback
}

function tailHash(file: string, cursor: number): string {
  const length = Math.min(cursor, TAIL_BYTES)
  const buffer = Buffer.alloc(length)
  const descriptor = openSync(file, 'r')
  try { readSync(descriptor, buffer, 0, length, cursor - length) } finally { closeSync(descriptor) }
  return hash('codex-tail', String(cursor), buffer.toString('base64'))
}

function readStoredState(value: string | null): StoredState | null {
  if (!value) return null
  try {
    const state = JSON.parse(value) as Partial<StoredState>
    const valid = state.version === STATE_VERSION && safeNumber(state.cursor) !== null && typeof state.tail === 'string' && (state.total === null || typeof state.total === 'string') && Array.isArray(state.pending) && state.pending.every((item) => typeof item === 'string') && typeof state.model === 'string' && typeof state.rootId === 'string'
    return valid ? state as StoredState : null
  } catch {
    return null
  }
}

/**
 * Source precedence, decided per record:
 * - every token_usage_record is imported, keyed by thread id and response id;
 * - a token_count is imported only when its cumulative total changed and no token_usage_record since the previous
 *   token_count carries the same usage, keyed by lineage root, total, and last usage so fork replays collapse;
 * - lines at or before a subagent fork's history start ordinal are the parent's replayed history and are skipped.
 */
function parseThread(file: string, start: number, initial: ParserState, context: ParseContext, warnings: Warning[]): { events: UsageEvent[]; cursor: number; state: ParserState } {
  const state: ParserState = { total: initial.total, pending: [...initial.pending], model: initial.model }
  const events: UsageEvent[] = []
  const historyStart = context.thread.historyStartOrdinal
  let cursor = start
  const warn = (): void => { if (warnings.length < MAX_WARNINGS) warnings.push({ message: 'Skipped malformed or invalid Codex usage record.', count: 1 }) }
  const event = (usage: Usage, eventId: string, timestamp: string, byteOffset: number, model: string): UsageEvent => {
    const carried = context.legacy?.get(usageKey(usage))?.shift()
    return { ...usage, eventId, sourceId: SOURCE_ID, sessionId: context.threadKey, occurredAt: carried ?? new Date(timestamp).toISOString(), relativeFile: context.threadKey, byteOffset, parserVersion: PARSER_VERSION, model }
  }
  for (const { bytes, offset, nextOffset } of readLines(file, start)) {
    cursor = nextOffset
    if (!MARKERS.some((marker) => bytes.includes(marker))) continue
    try {
      const record = JSON.parse(bytes.toString('utf8')) as Json
      const payload = record.payload as Json | undefined
      if (record.type === 'turn_context' || (record.type === 'event_msg' && payload?.thread_settings !== undefined)) { state.model = modelFromRecord(record) ?? state.model; continue }
      const ordinal = safeNumber(record.ordinal)
      const replayed = historyStart !== null && ordinal !== null && ordinal <= historyStart
      const timestamp = text(record.timestamp)
      if (record.type === 'token_usage_record') {
        if (replayed) continue
        const usage = parseUsage(payload?.usage)
        const responseId = text(payload?.response_id)
        if (!usage) continue
        if (!responseId || !timestamp) { warn(); continue }
        state.pending.push(usageKey(usage))
        events.push(event(usage, hash('codex', text(payload?.thread_id) ?? context.thread.threadId, responseId), timestamp, offset, modelName(payload?.model) ?? state.model))
        continue
      }
      if (record.type !== 'event_msg') continue
      const info = payload?.info as Json | null | undefined
      if (!info) continue
      const last = parseUsage(info.last_token_usage)
      if (!last) continue
      const total = parseUsage(info.total_token_usage)
      const totalKey = total ? usageKey(total) : null
      const lastKey = usageKey(last)
      const pending = state.pending
      state.pending = []
      if (replayed) { if (totalKey !== null) state.total = totalKey; continue }
      const changed = totalKey === null || totalKey !== state.total
      if (totalKey !== null) state.total = totalKey
      if (!changed || pending.includes(lastKey)) continue
      if (!timestamp) { warn(); continue }
      events.push(event(last, hash('codex', context.rootId, totalKey ?? `no-total\0${timestamp}`, lastKey), timestamp, offset, state.model))
    } catch {
      warn()
    }
  }
  return { events, cursor, state }
}

function legacyIndex(rows: LegacyUsage[]): Map<string, string[]> {
  const index = new Map<string, string[]>()
  for (const row of rows) { const key = usageKey(row); const times = index.get(key) ?? []; times.push(row.occurredAt); index.set(key, times) }
  return index
}

function scanThread(db: IngestionStore, rollout: RolloutFile, context: Omit<ParseContext, 'legacy'>, resume: { start: number; state: ParserState }, warnings: Warning[]): number {
  const full = resume.start === 0
  // A full parse rebuilds the thread: rows from earlier parser versions lend their timestamps to matching usage and are then removed.
  const legacy = full ? legacyIndex(db.legacyEvents(SOURCE_ID, rollout.threadKey, PARSER_VERSION)) : undefined
  const parsed = parseThread(rollout.file, resume.start, resume.state, { ...context, legacy }, warnings)
  const stored: StoredState = { version: STATE_VERSION, cursor: parsed.cursor, tail: tailHash(rollout.file, parsed.cursor), rootId: context.rootId, ...parsed.state }
  return db.transaction(() => {
    const inserted = db.writeFile(SOURCE_ID, rollout.threadKey, parsed.cursor, parsed.events)
    if (full) db.deleteLegacyEvents(SOURCE_ID, rollout.threadKey, PARSER_VERSION)
    db.setFileSignature(SOURCE_ID, rollout.threadKey, JSON.stringify(stored))
    return inserted
  })
}

// Returns where to resume parsing, or null when the bytes up to the stored cursor are unchanged and nothing was appended.
function resumePoint(db: IngestionStore, rollout: RolloutFile): { start: number; state: ParserState } | null {
  const fresh = { start: 0, state: { total: null, pending: [], model: UNKNOWN_MODEL } }
  const stored = readStoredState(db.getFileSignature(SOURCE_ID, rollout.threadKey))
  const cursor = db.getCursor(SOURCE_ID, rollout.threadKey)
  if (!stored || stored.cursor !== cursor || cursor > rollout.size || tailHash(rollout.file, cursor) !== stored.tail) return fresh
  if (cursor === rollout.size) return null
  return { start: cursor, state: { total: stored.total, pending: stored.pending, model: stored.model } }
}

/** What a rollout walk passed over, for problem reports. */
export type RolloutWalk = { symlinks: number; otherFiles: number; inBoth: number; perDirectory: Record<typeof ROLLOUT_DIRECTORIES[number], number> }

export function rolloutFiles(codexHome: string, walk?: RolloutWalk): RolloutFile[] {
  const byThread = new Map<string, RolloutFile>()
  for (const directory of ROLLOUT_DIRECTORIES) {
    const root = nodePath.join(codexHome, directory)
    const visit = (folder: string): void => {
      let names: string[]
      try { names = readdirSync(folder).sort() } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
      for (const name of names) {
        const file = nodePath.join(folder, name)
        let stat
        try { stat = lstatSync(file) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error }
        if (stat.isSymbolicLink()) { if (walk) walk.symlinks += 1; continue }
        if (stat.isDirectory()) { visit(file); continue }
        if (!stat.isFile() || !/^rollout-.*\.jsonl$/.test(name)) { if (walk) walk.otherFiles += 1; continue }
        const threadKey = threadKeyForFile(nodePath.relative(root, file))
        const existing = byThread.get(threadKey)
        if (walk) { walk.perDirectory[directory] += 1; if (existing) walk.inBoth += 1 }
        // A thread present in both directories is one thread; the longer copy holds at least as much usage.
        if (!existing || stat.size > existing.size) byThread.set(threadKey, { threadKey, file, size: stat.size })
      }
    }
    visit(root)
  }
  return [...byThread.values()]
}

export function scanCodex(db: IngestionStore, codexHome: string): ProviderScanResult {
  const warnings: Warning[] = []
  const rollouts = rolloutFiles(codexHome)
  // Rows from earlier parser versions must be re-keyed before a rebuild, or the rebuild would add to them instead of replacing them.
  if (db.providerMigrationPending(codexThreadKeyMigration.id, codexThreadKeyMigration.version)) return { files: rollouts.length, events: 0, warnings: [{ message: 'Codex was not scanned: upgrading its stored usage needs a verified database backup, which could not be created. Check free disk space; the upgrade is retried on the next start.', count: 1 }], status: 'error' }
  const byThread = new Map(rollouts.map((rollout) => [rollout.threadKey, rollout]))
  const heads = new Map<string, CodexThread>()
  const head = (threadKey: string): CodexThread | null => {
    const rollout = byThread.get(threadKey)
    if (!rollout) return null
    let value = heads.get(threadKey)
    if (!value) { value = readThreadHead(rollout.file, threadKey); heads.set(threadKey, value) }
    return value
  }
  const storedRoot = (threadKey: string): string | null => readStoredState(db.getFileSignature(SOURCE_ID, threadKey))?.rootId ?? null
  // Walks the fork lineage. A root stored by an earlier scan wins, even for an ancestor whose file is gone;
  // otherwise a missing ancestor file ends the walk at the last known id.
  const lineage = (threadKey: string): { rootId: string; depth: number } => {
    const seen = new Set([threadKey])
    let current = head(threadKey)!
    let depth = 0
    let rootId: string | null = storedRoot(threadKey)
    while (current.parentId && !seen.has(current.parentId)) {
      seen.add(current.parentId)
      depth += 1
      rootId ??= storedRoot(current.parentId)
      const parent = head(current.parentId)
      if (!parent) return { rootId: rootId ?? current.parentId, depth }
      current = parent
    }
    return { rootId: rootId ?? current.threadId, depth }
  }
  const pending = rollouts.flatMap((rollout) => { const resume = resumePoint(db, rollout); return resume ? [{ rollout, resume, ...lineage(rollout.threadKey) }] : [] })
  // Ancestors are written first so a fork's replayed usage collides with the parent's event ids instead of claiming them.
  pending.sort((a, b) => a.depth - b.depth || a.rollout.file.localeCompare(b.rollout.file))
  let events = 0
  for (const item of pending) events += scanThread(db, item.rollout, { thread: head(item.rollout.threadKey)!, threadKey: item.rollout.threadKey, rootId: item.rootId }, item.resume, warnings)
  return { files: rollouts.length, events, warnings }
}

const isThreadKey = (value: string): boolean => UUID.test(value) && value.length === 36 || FALLBACK_KEY.test(value)

// Re-keys rows written by earlier parser versions from rollout paths to thread ids; the next scan rebuilds each thread from its file.
export function migrateCodexThreadKeys(database: Database.Database): void {
  // One pass over the table; relative_file has no index, so a per-file UPDATE would rescan it for every rollout.
  database.function('codex_thread_key', { deterministic: true }, (file: unknown) => typeof file === 'string' && !isThreadKey(file) ? threadKeyForFile(file) : file)
  database.prepare('UPDATE usage_events SET relative_file=codex_thread_key(relative_file),session_id=codex_thread_key(relative_file) WHERE source_id=? AND parser_version<>?').run(SOURCE_ID, PARSER_VERSION)
  database.prepare('DELETE FROM source_cursors WHERE source_id=?').run(SOURCE_ID)
  database.prepare('DELETE FROM source_file_signatures WHERE source_id=?').run(SOURCE_ID)
}

export const codexThreadKeyMigration: ProviderMigration = {
  id: 'codex-thread-keys',
  version: 1,
  requiresBackup: (database) => database.prepare('SELECT 1 FROM usage_events WHERE source_id=? AND parser_version<>? LIMIT 1').get(SOURCE_ID, PARSER_VERSION) !== undefined,
  migrate: migrateCodexThreadKeys
}

function codexRolloutDetails(root: string): ReturnType<typeof codexDetails> {
  const walk: RolloutWalk = { symlinks: 0, otherFiles: 0, inBoth: 0, perDirectory: { sessions: 0, archived_sessions: 0 } }
  return codexDetails(rolloutFiles(root, walk), walk)
}

export function codexHome(home: string, env: NodeJS.ProcessEnv, path: PathApi = nodePath): string {
  return sourceRoot(env.CODEX_HOME, path.join(home, '.codex'), path)
}

export const codexProvider: ProviderModule = {
  id: 'codex',
  definition: SOURCE_DEFINITION,
  discover: ({ home, env }) => [{ ...SOURCE_DEFINITION, parserVersion: PARSER_VERSION, root: codexHome(home, env), scan: scanCodex, countFiles: (root) => rolloutFiles(root).length, details: codexRolloutDetails }],
  migrations: [codexThreadKeyMigration]
}

export { PARSER_VERSION, SOURCE_ID, UNKNOWN_MODEL }
