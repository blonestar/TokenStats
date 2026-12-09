import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix, relative, win32 } from 'node:path'
import type Database from 'better-sqlite3'
import type { Warning } from '../shared/contracts'
import type { IngestionStore, ProviderLocation, ProviderMigration, SourceDefinition, UsageEvent } from './ingestion/contracts'
import type { ProviderModule } from './providers/contracts'
import { sourceRoot } from './providers/discovery'
import { parseCostState, reconcileSessionTotals, type SessionTotals, type UsageCounters } from './claude-session-totals'
import { emptySums, errorCode, formatSums, listCounts, safeName, tally, usageFieldSet, type Detail } from './diagnostics/details'

const SOURCE_ID = 'claude-current-user'
const PARSER_VERSION = 'claude-jsonl-v5'
const SOURCE_DEFINITION: SourceDefinition = { sourceId: SOURCE_ID, providerId: 'claude', label: 'Claude Code & Desktop', kind: 'claude' }
const MAX_WARNINGS = 20
type Json = Record<string, unknown>
const safeNumber = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
const text = (value: unknown, maximum = 200): string | null => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maximum ? value.trim() : null
const timestamp = (value: unknown): string | null => { const result = text(value); return result && !Number.isNaN(Date.parse(result)) ? new Date(result).toISOString() : null }
const keys = [['input_tokens', 'inputTokens'], ['output_tokens', 'outputTokens'], ['cache_read_input_tokens', 'cachedInputTokens'], ['cache_creation_input_tokens', 'cacheWriteInputTokens']] as const
const object = (value: unknown): Json | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : null

// Assistant messages are keyed by the API message ID alone, so a message that another session file repeats is counted once.
const messageEventId = (messageId: string): string => createHash('sha256').update(`claude-message\0${messageId}`).digest('hex')
// Event ID used up to claude-jsonl-v4; a rescan moves those rows to the message ID.
const sessionMessageEventId = (sessionId: string, messageId: string): string => createHash('sha256').update(`claude\0${sessionId}\0${messageId}`).digest('hex')

type ClaudeUsageEvent = UsageEvent & { legacyEventId: string }

export function extractClaudeEvent(record: Json, relativeFile: string, byteOffset: number): ClaudeUsageEvent | null {
  const message = object(record.message); const usage = object(message?.usage)
  // `sessionId` names the transcript file and matches session totals; a few records also carry a different `session_id`.
  const sessionId = text(record.sessionId) ?? text(record.session_id); const occurredAt = timestamp(record.timestamp); const model = text(message?.model, 100)
  if (record.type !== 'assistant' || !sessionId || !occurredAt || !message || message.role !== 'assistant' || !model || !usage) return null
  const messageId = text(message.id) ?? text(record.uuid)
  if (!messageId) return null
  const values = { inputTokens: null, outputTokens: null, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningOutputTokens: null, totalTokens: null } as Pick<UsageEvent, 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'reasoningOutputTokens' | 'totalTokens'>
  let total = 0; let found = false
  for (const [source, target] of keys) { const value = safeNumber(usage[source]); if (value !== null) { values[target] = value; total += value; found = true } else if (usage[source] !== undefined) throw new Error('invalid token number') }
  let cacheWriteOneHourInputTokens: number | null = null
  const details = object(usage.cache_creation)
  if (details) {
    const hasBreakdown = details.ephemeral_5m_input_tokens !== undefined || details.ephemeral_1h_input_tokens !== undefined
    const fiveMinute = details.ephemeral_5m_input_tokens === undefined ? 0 : safeNumber(details.ephemeral_5m_input_tokens)
    const oneHour = details.ephemeral_1h_input_tokens === undefined ? 0 : safeNumber(details.ephemeral_1h_input_tokens)
    if (hasBreakdown) {
      if (fiveMinute === null || oneHour === null) throw new Error('invalid Claude cache creation breakdown')
      const detailedTotal = fiveMinute + oneHour
      if (!Number.isSafeInteger(detailedTotal)) throw new Error('invalid Claude cache creation breakdown')
      if (values.cacheWriteInputTokens === null) { values.cacheWriteInputTokens = detailedTotal; total += detailedTotal; found = true }
      if (values.cacheWriteInputTokens !== detailedTotal) throw new Error('inconsistent Claude cache creation breakdown')
      cacheWriteOneHourInputTokens = oneHour
    }
  }
  if (!found) return null
  if (values.inputTokens !== null) values.inputTokens += (values.cachedInputTokens ?? 0) + (values.cacheWriteInputTokens ?? 0)
  // Thinking tokens are part of the output count, so they are not added to the total.
  const thinking = safeNumber(object(usage.output_tokens_details)?.thinking_tokens)
  if (thinking !== null && thinking <= (values.outputTokens ?? 0)) values.reasoningOutputTokens = thinking
  const webSearchRequests = safeNumber(object(usage.server_tool_use)?.web_search_requests)
  return { ...values, cacheWriteOneHourInputTokens, webSearchRequests, totalTokens: total, eventId: messageEventId(messageId), legacyEventId: sessionMessageEventId(text(record.session_id) ?? sessionId, messageId), sourceId: SOURCE_ID, sessionId, occurredAt, relativeFile, byteOffset, parserVersion: PARSER_VERSION, model }
}

const larger = (left: number | null | undefined, right: number | null | undefined): number | null => left == null ? right ?? null : right == null ? left : Math.max(left, right)

// Streamed messages repeat on several lines, and older CLIs wrote partial output first: each token field keeps its largest
// value, the event keeps its earliest time (with that line's session and file), and the model of the latest line.
// A row from an earlier parser version may carry an outdated session, so it never wins a tie.
export function mergeClaudeEvents(stored: UsageEvent, line: ClaudeUsageEvent): ClaudeUsageEvent {
  const earlier = stored.occurredAt < line.occurredAt || (stored.occurredAt === line.occurredAt && stored.parserVersion === PARSER_VERSION) ? stored : line
  const uncached = (event: UsageEvent): number | null => event.inputTokens == null ? null : Math.max(0, event.inputTokens - (event.cachedInputTokens ?? 0) - (event.cacheWriteInputTokens ?? 0))
  const cacheWriteInputTokens = larger(stored.cacheWriteInputTokens, line.cacheWriteInputTokens)
  const largerOneHour = larger(stored.cacheWriteOneHourInputTokens, line.cacheWriteOneHourInputTokens)
  const oneHour = largerOneHour === null ? null : Math.min(largerOneHour, cacheWriteInputTokens ?? 0)
  const cachedInputTokens = larger(stored.cachedInputTokens, line.cachedInputTokens)
  const uncachedInput = larger(uncached(stored), uncached(line))
  const outputTokens = larger(stored.outputTokens, line.outputTokens)
  const inputTokens = uncachedInput === null ? null : uncachedInput + (cachedInputTokens ?? 0) + (cacheWriteInputTokens ?? 0)
  return {
    ...line,
    sessionId: earlier.sessionId, occurredAt: earlier.occurredAt, relativeFile: earlier.relativeFile, byteOffset: earlier.byteOffset,
    inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens, cacheWriteOneHourInputTokens: oneHour,
    reasoningOutputTokens: larger(stored.reasoningOutputTokens, line.reasoningOutputTokens),
    webSearchRequests: larger(stored.webSearchRequests, line.webSearchRequests),
    totalTokens: (uncachedInput ?? 0) + (cachedInputTokens ?? 0) + (cacheWriteInputTokens ?? 0) + (outputTokens ?? 0),
    supplemental: false
  }
}

// Returns the timestamp of the last timestamped record that ends before `end`.
function precedingTimestamp(content: Buffer, end: number): string | null {
  let lineEnd = end - 1
  while (lineEnd > 0) {
    const lineStart = content.lastIndexOf(10, lineEnd - 1) + 1
    try { const value = timestamp((JSON.parse(content.subarray(lineStart, lineEnd).toString('utf8')) as Json).timestamp); if (value) return value } catch { /* skip malformed lines */ }
    lineEnd = lineStart - 1
  }
  return null
}

/**
 * Opaque, path-free file identifier. The Claude Code CLI root keeps the
 * original (empty) root key so existing cursors stay valid; every other root
 * adds its key, so equal relative paths under different roots never share a
 * cursor. Relative paths cannot contain NUL, so the two forms cannot collide.
 */
export function opaqueClaudeFileId(relativeFile: string, rootKey = ''): string {
  return createHash('sha256').update(rootKey ? `claude-file\0${rootKey}\0${relativeFile}` : `claude-file\0${relativeFile}`).digest('hex')
}

/** A directory tree that holds Claude Code JSONL transcripts. */
export type ClaudeRoot = {
  /** Cursor discriminator; '' is the Claude Code CLI projects root. */
  key: string
  path: string
  /** `projects`: every `*.jsonl` below `path`. `desktop`: only `.claude/projects/**` trees below `path`. */
  layout: 'projects' | 'desktop'
}

/**
 * Claude Desktop session storage that holds Claude Code JSONL transcripts:
 * Cowork and local Desktop chat sessions write them under
 * `local-agent-mode-sessions/<account>/<org>/<local_session>/.claude/projects/`.
 * Code-tab sessions are not listed: Desktop runs them with the regular
 * `${CLAUDE_CONFIG_DIR:-~/.claude}/projects` root (its `claude-code-sessions`
 * folder holds only session metadata and scheduled tasks), which the CLI root
 * already covers.
 */
export const CLAUDE_DESKTOP_SESSION_FOLDERS = ['local-agent-mode-sessions'] as const
const DESKTOP_SEARCH_DEPTH = 6

type DesktopContext = { home: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform }

/**
 * Claude Desktop userData directories, as the official app resolves them:
 * `CLAUDE_USER_DATA_DIR` replaces everything; otherwise Electron's default
 * `Claude` folder plus the third-party-inference `Claude-3p` profile.
 */
export function claudeDesktopUserDataDirs({ home, env, platform }: DesktopContext): Array<{ variant: 'custom' | 'default' | '3p'; path: string }> {
  const path = platform === 'win32' ? win32 : posix
  const absolute = (value: string | undefined): string | null => value && path.isAbsolute(value) ? value : null
  const override = absolute(env.CLAUDE_USER_DATA_DIR)
  if (override) return [{ variant: 'custom', path: override }]
  if (platform === 'win32') {
    const appData = absolute(env.APPDATA) ?? path.join(home, 'AppData', 'Roaming')
    const localAppData = absolute(env.LOCALAPPDATA) ?? path.join(home, 'AppData', 'Local')
    return [{ variant: 'default', path: path.join(appData, 'Claude') }, { variant: '3p', path: path.join(localAppData, 'Claude-3p') }]
  }
  const appData = platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : absolute(env.XDG_CONFIG_HOME) ?? path.join(home, '.config')
  return [{ variant: 'default', path: path.join(appData, 'Claude') }, { variant: '3p', path: path.join(appData, 'Claude-3p') }]
}

export function claudeDesktopRoots(context: DesktopContext): ClaudeRoot[] {
  const path = context.platform === 'win32' ? win32 : posix
  return claudeDesktopUserDataDirs(context).flatMap(({ variant, path: userData }) => CLAUDE_DESKTOP_SESSION_FOLDERS.map((folder): ClaudeRoot => ({ key: `desktop-${variant}/${folder}`, path: path.join(userData, folder), layout: 'desktop' })))
}

const code = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ''
const unreadable = (error: unknown): boolean => ['EACCES', 'EPERM'].includes(code(error))
const missing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(code(error))
const UNREADABLE_WARNING = 'Skipped Claude folders or files that could not be read (permission denied).'

/** What a walk saw besides the transcripts; problem reports show it, and scans turn `unreadable` into one warning. */
type Tally = { unreadable: number; sessionFolders: number; transcriptFolders: number }
const emptyTally = (): Tally => ({ unreadable: 0, sessionFolders: 0, transcriptFolders: 0 })

/** Runs `action`; a missing entry is skipped, an unreadable one is skipped and counted, anything else is rethrown. */
function tolerate(tally: Tally, action: () => void): void {
  try { action() } catch (error) { if (missing(error)) return; if (unreadable(error)) { tally.unreadable += 1; return } throw error }
}

/** Every `*.jsonl` below `root`, without following symlinks. */
function files(root: string, tally: Tally = emptyTally()): string[] {
  const output: string[] = []
  const visit = (directory: string): void => tolerate(tally, () => {
    for (const name of readdirSync(directory)) {
      const file = join(directory, name)
      tolerate(tally, () => {
        const stat = lstatSync(file)
        if (stat.isSymbolicLink()) return
        if (stat.isDirectory()) visit(file)
        else if (stat.isFile() && name.endsWith('.jsonl')) output.push(file)
      })
    }
  })
  visit(root)
  return output.sort()
}

/** Transcripts below `<session storage>/.claude/projects/` only; outputs, uploads, and plugin caches are never read. */
function desktopFiles(root: string, tally: Tally = emptyTally()): string[] {
  const output: string[] = []
  const directoryAt = (path: string): boolean => { const stat = lstatSync(path); return !stat.isSymbolicLink() && stat.isDirectory() }
  const visit = (directory: string, depth: number): void => tolerate(tally, () => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      tolerate(tally, () => {
        if (!directoryAt(path)) return
        if (name.startsWith('local_')) tally.sessionFolders += 1
        if (name === '.claude') {
          const projects = join(path, 'projects')
          if (directoryAt(projects)) { tally.transcriptFolders += 1; output.push(...files(projects, tally)) }
        } else if (depth < DESKTOP_SEARCH_DEPTH) visit(path, depth + 1)
      })
    }
  })
  visit(root, 1)
  return output.sort()
}

const rootFiles = (root: ClaudeRoot, tally?: Tally): string[] => root.layout === 'desktop' ? desktopFiles(root.path, tally) : files(root.path, tally)

/** Per-root counts for problem reports; nothing is read except folder listings. */
export function claudeLocations(roots: readonly ClaudeRoot[]): ProviderLocation[] {
  return roots.map((root) => {
    const tally = emptyTally()
    const transcripts = rootFiles(root, tally).length
    const desktop = root.layout === 'desktop'
    return { label: desktop ? `Claude Desktop Cowork & local chat (${root.key.split('/')[0].replace('desktop-', '')})` : 'Claude Code projects (CLI and Desktop Code tab)', path: root.path, transcripts, unreadable: tally.unreadable, sessionFolders: desktop ? tally.sessionFolders : null, transcriptFolders: desktop ? tally.transcriptFolders : null }
  })
}

const KNOWN_USAGE_FIELDS = new Set(['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens_details'])
const REQUIRED_USAGE_FIELDS = ['input_tokens', 'output_tokens']

/** Why an assistant record with a usage object was not imported; mirrors the checks in `extractClaudeEvent`. */
function skipReason(record: Json): string {
  const message = object(record.message)
  if (!text(record.sessionId) && !text(record.session_id)) return 'no session ID'
  if (!timestamp(record.timestamp)) return 'no timestamp'
  if (message?.role !== 'assistant') return 'not an assistant message'
  if (!text(message.model, 100)) return 'no model'
  if (!text(message.id) && !text(record.uuid)) return 'no message ID'
  return 'no token fields'
}

/**
 * Facts for problem reports: Claude Code versions and entry points, assistant usage lines imported or skipped and
 * why, unknown usage token fields, models, and token totals of the transcripts and their session totals to set beside
 * the stored events. Every transcript is read, but only lines that mention usage or session totals are parsed.
 */
export function claudeDetails(roots: readonly ClaudeRoot[]): Detail[] {
  const walk = emptyTally()
  const unreadableFiles = new Map<string, number>()
  const versions = new Map<string, number>()
  const entrypoints = new Map<string, number>()
  const skipped = new Map<string, number>()
  const fieldSets = new Map<string, number>()
  const models = new Map<string, number>()
  const messages = new Map<string, ClaudeUsageEvent>()
  // Latest cumulative counters per session and model; cost-state values only grow within a session.
  const sessionTotals = new Map<string, UsageCounters>()
  let transcripts = 0
  let bytes = 0
  let usageLines = 0
  let costStates = 0
  let invalidCostStates = 0
  let malformed = 0
  for (const root of roots) {
    for (const file of rootFiles(root, walk)) {
      let content: Buffer
      try { content = readFileSync(file) } catch (error) { tally(unreadableFiles, errorCode(error)); continue }
      transcripts += 1
      bytes += content.length
      let version: string | null = null
      let entrypoint: string | null = null
      for (let position = 0; position < content.length;) {
        const end = content.indexOf(10, position) < 0 ? content.length : content.indexOf(10, position)
        const line = content.subarray(position, end)
        position = end + 1
        const costState = line.includes('"cost-state"')
        if (!costState && !line.includes('"usage"')) continue
        let record: Json
        try { record = JSON.parse(line.toString('utf8')) as Json } catch { malformed += 1; continue }
        if (record.type === 'cost-state') {
          costStates += 1
          try {
            const state = parseCostState(record)
            if (!state) { invalidCostStates += 1; continue }
            for (const [model, counters] of state.models) {
              const key = `${state.sessionId}\0${model}`
              const previous = sessionTotals.get(key)
              sessionTotals.set(key, previous ? Object.fromEntries(Object.entries(counters).map(([name, value]) => [name, Math.max(value, previous[name as keyof UsageCounters])])) as UsageCounters : counters)
            }
          } catch { invalidCostStates += 1 }
          continue
        }
        const usage = object(object(record.message)?.usage)
        if (record.type !== 'assistant' || !usage) continue
        usageLines += 1
        version = text(record.version, 40) ?? version
        entrypoint = text(record.entrypoint, 40) ?? entrypoint
        tally(fieldSets, usageFieldSet(usage, KNOWN_USAGE_FIELDS, REQUIRED_USAGE_FIELDS))
        let event: ClaudeUsageEvent | null
        try { event = extractClaudeEvent(record, '', 0) } catch { tally(skipped, 'invalid token numbers'); continue }
        if (!event) { tally(skipped, skipReason(record)); continue }
        const earlier = messages.get(event.eventId)
        messages.set(event.eventId, earlier ? { ...mergeClaudeEvents(earlier, event), legacyEventId: earlier.legacyEventId } : event)
      }
      if (version) tally(versions, safeName(version))
      if (entrypoint) tally(entrypoints, safeName(entrypoint))
    }
  }
  const transcriptSums = emptySums()
  for (const event of messages.values()) {
    tally(models, safeName(event.model))
    transcriptSums.input += event.inputTokens ?? 0
    transcriptSums.cacheRead += event.cachedInputTokens ?? 0
    transcriptSums.cacheWrite += event.cacheWriteInputTokens ?? 0
    transcriptSums.output += event.outputTokens ?? 0
    transcriptSums.reasoning += event.reasoningOutputTokens ?? 0
  }
  const totalSums = emptySums()
  for (const counters of sessionTotals.values()) {
    const cacheWrite = counters.cacheWriteFiveMinute + counters.cacheWriteOneHour
    totalSums.input += counters.uncached + counters.cacheRead + cacheWrite
    totalSums.cacheRead += counters.cacheRead
    totalSums.cacheWrite += cacheWrite
    totalSums.output += counters.output
    totalSums.reasoning += counters.thinking
  }
  return [
    { label: 'transcripts read', value: `${transcripts} · ${Math.round(bytes / 1024 / 1024)} MB · unreadable files ${listCounts(unreadableFiles)} · unreadable folders ${walk.unreadable}` },
    { label: 'Claude Code versions (latest per transcript)', value: listCounts(versions) },
    { label: 'entry points (latest per transcript)', value: listCounts(entrypoints) },
    { label: 'assistant usage lines', value: `${usageLines} · ${messages.size} unique messages · ${malformed} malformed usage lines` },
    { label: 'skipped usage lines', value: listCounts(skipped) },
    { label: 'usage fields', value: listCounts(fieldSets) },
    { label: 'models (unique messages)', value: listCounts(models) },
    { label: 'tokens in transcripts', value: formatSums(transcriptSums) },
    { label: 'session totals (cost-state)', value: `${costStates} records · ${new Set([...sessionTotals.keys()].map((key) => key.split('\0')[0])).size} sessions · ${invalidCostStates} invalid` },
    { label: 'tokens in session totals', value: formatSums(totalSums) }
  ]
}

export function scanClaudeFile(db: IngestionStore, root: string, file: string, warnings: Warning[], sessionTotals: SessionTotals[] = [], rootKey = ''): number {
  const fileId = opaqueClaudeFileId(relative(root, file).replaceAll('\\', '/'), rootKey)
  const content = readFileSync(file)
  let cursor = db.getCursor(SOURCE_ID, fileId); if (cursor > content.length) cursor = 0
  let position = cursor
  const events = new Map<string, ClaudeUsageEvent>()
  const totals: SessionTotals[] = []
  // Session totals carry no timestamp; they take the nearest earlier one, or the next one at the start of a file.
  let previous: string | null | undefined = cursor === 0 ? null : undefined
  let undated: Array<Omit<SessionTotals, 'occurredAt' | 'fileCursor'>> = []
  const warn = (): void => { if (warnings.length < MAX_WARNINGS) warnings.push({ message: 'Skipped malformed or invalid Claude usage record.', count: 1 }) }
  while (position < content.length) {
    const end = content.indexOf(10, position); if (end < 0) break
    const offset = position; const line = content.subarray(position, end).toString('utf8').trim(); position = end + 1
    if (!line) continue
    try {
      const record = JSON.parse(line) as Json
      const recordTime = timestamp(record.timestamp)
      if (recordTime) { previous = recordTime; for (const state of undated) totals.push({ ...state, occurredAt: recordTime, fileCursor: 0 }); undated = [] }
      if (record.type === 'cost-state') {
        const state = parseCostState(record)
        if (!state) continue
        if (previous === undefined) previous = precedingTimestamp(content, cursor)
        const located = { ...state, relativeFile: fileId, byteOffset: offset }
        if (previous) totals.push({ ...located, occurredAt: previous, fileCursor: 0 }); else undated.push(located)
        continue
      }
      const event = extractClaudeEvent(record, fileId, offset)
      if (!event) continue
      const earlier = events.get(event.eventId)
      events.set(event.eventId, earlier ? { ...mergeClaudeEvents(earlier, event), legacyEventId: earlier.legacyEventId } : event)
    } catch { warn() }
  }
  sessionTotals.push(...totals.map((state) => ({ ...state, fileCursor: position })))
  return db.transaction(() => {
    const parsed = [...events.values()]
    const stored = new Map(db.findEvents(SOURCE_ID, [...parsed.map((event) => event.eventId), ...parsed.map((event) => event.legacyEventId)]).map((event) => [event.eventId, event]))
    const merged = parsed.map((event) => [stored.get(event.eventId), stored.get(event.legacyEventId)].reduce<ClaudeUsageEvent>((result, row) => row && row.supplemental !== true ? mergeClaudeEvents(row, result) : result, event))
    const legacy = parsed.flatMap((event) => event.legacyEventId !== event.eventId && stored.has(event.legacyEventId) ? [event.legacyEventId] : [])
    const inserted = db.writeFile(SOURCE_ID, fileId, position, merged.map(({ legacyEventId: _legacy, ...event }) => event), true)
    return Math.max(0, inserted - db.deleteEvents(SOURCE_ID, legacy))
  })
}

/**
 * Scans every root into the one Claude source. A transcript present under two
 * roots yields the same event IDs (the API message ID), so it is stored once
 * and its repeated lines are merged field-wise.
 */
export function scanClaudeRoots(db: IngestionStore, roots: readonly ClaudeRoot[]): { files: number; events: number; warnings: Warning[] } {
  const warnings: Warning[] = []; const tally = emptyTally(); const sessionTotals: SessionTotals[] = []; let fileCount = 0; let events = 0
  for (const root of roots) {
    for (const file of rootFiles(root, tally)) tolerate(tally, () => { events += scanClaudeFile(db, root.path, file, warnings, sessionTotals, root.key); fileCount += 1 })
  }
  // Session totals are reconciled once, after every file of every root, so a session split across roots is compared as a whole.
  events += reconcileSessionTotals(db, SOURCE_ID, PARSER_VERSION, sessionTotals)
  // One aggregated warning, however many entries were unreadable.
  if (tally.unreadable > 0) warnings.unshift({ message: UNREADABLE_WARNING, count: tally.unreadable })
  return { files: fileCount, events, warnings }
}
export function scanClaude(db: IngestionStore, projectsRoot: string): { files: number; events: number; warnings: Warning[] } { return scanClaudeRoots(db, [{ key: '', path: projectsRoot, layout: 'projects' }]) }

export function migrateLegacyClaudeFiles(database: Database.Database): void {
  const isOpaqueFileId = (value: string): boolean => /^[a-f0-9]{64}$/.test(value)
  const cursorRows = database.prepare('SELECT relative_file,byte_offset FROM source_cursors WHERE source_id=?').all(SOURCE_ID) as Array<{ relative_file: string; byte_offset: number }>
  for (const row of cursorRows) {
    if (isOpaqueFileId(row.relative_file)) continue
    const fileId = opaqueClaudeFileId(row.relative_file)
    database.prepare('INSERT INTO source_cursors(source_id,relative_file,byte_offset) VALUES(?,?,?) ON CONFLICT(source_id,relative_file) DO UPDATE SET byte_offset=max(byte_offset,excluded.byte_offset)').run(SOURCE_ID, fileId, row.byte_offset)
    database.prepare('DELETE FROM source_cursors WHERE source_id=? AND relative_file=?').run(SOURCE_ID, row.relative_file)
  }
  const eventRows = database.prepare('SELECT event_id,relative_file FROM usage_events WHERE source_id=?').all(SOURCE_ID) as Array<{ event_id: string; relative_file: string }>
  for (const row of eventRows) if (!isOpaqueFileId(row.relative_file)) database.prepare('UPDATE usage_events SET relative_file=? WHERE event_id=?').run(opaqueClaudeFileId(row.relative_file), row.event_id)
}

export const claudeLegacyFileMigration: ProviderMigration = { id: 'claude-file-identifiers', version: 1, migrate: migrateLegacyClaudeFiles }

// claude-jsonl-v1 to v3 stored uncached input in `input_tokens`; v4 and later store input including cache reads and
// writes. Only rows whose total still equals the four-way sum are converted, so a second run changes nothing.
const NON_INCLUSIVE_CLAUDE_ROWS = "source_id=? AND parser_version IN ('claude-jsonl-v1','claude-jsonl-v2','claude-jsonl-v3') AND input_tokens IS NOT NULL AND coalesce(cached_input_tokens,0)+coalesce(cache_write_input_tokens,0)>0 AND total_tokens=input_tokens+coalesce(output_tokens,0)+coalesce(cached_input_tokens,0)+coalesce(cache_write_input_tokens,0)"
export function migrateClaudeInclusiveInput(database: Database.Database): number {
  return Number(database.prepare(`UPDATE usage_events SET input_tokens=input_tokens+coalesce(cached_input_tokens,0)+coalesce(cache_write_input_tokens,0) WHERE ${NON_INCLUSIVE_CLAUDE_ROWS}`).run(SOURCE_ID).changes)
}
export const claudeInclusiveInputMigration: ProviderMigration = {
  id: 'claude-inclusive-input',
  version: 1,
  requiresBackup: (database) => database.prepare(`SELECT 1 FROM usage_events WHERE ${NON_INCLUSIVE_CLAUDE_ROWS} LIMIT 1`).get(SOURCE_ID) !== undefined,
  migrate: (database) => { migrateClaudeInclusiveInput(database) }
}

export const claudeProvider: ProviderModule = {
  id: 'claude',
  definition: SOURCE_DEFINITION,
  discover: ({ home, env, platform = process.platform }) => {
    const configRoot = sourceRoot(env.CLAUDE_CONFIG_DIR, join(home, '.claude'))
    const desktopRoots = claudeDesktopRoots({ home, env, platform })
    const roots = (root: string): ClaudeRoot[] => [...desktopRoots, { key: '', path: root, layout: 'projects' }]
    return [{
      ...SOURCE_DEFINITION,
      parserVersion: PARSER_VERSION,
      root: join(configRoot, 'projects'),
      scan: (store, root) => scanClaudeRoots(store, roots(root)),
      countFiles: (root) => roots(root).reduce((total, item) => total + rootFiles(item).length, 0),
      locations: (root) => claudeLocations(roots(root)),
      details: (root) => claudeDetails(roots(root))
    }]
  },
  migrations: [claudeLegacyFileMigration, claudeInclusiveInputMigration]
}
export { PARSER_VERSION, SOURCE_ID }
