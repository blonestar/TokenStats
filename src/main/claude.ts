import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix, relative, win32 } from 'node:path'
import type Database from 'better-sqlite3'
import type { Warning } from '../shared/contracts'
import type { IngestionStore, ProviderLocation, ProviderMigration, SourceDefinition, UsageEvent } from './ingestion/contracts'
import type { ProviderModule } from './providers/contracts'
import { sourceRoot } from './providers/discovery'

const SOURCE_ID = 'claude-current-user'
const PARSER_VERSION = 'claude-jsonl-v4'
const SOURCE_DEFINITION: SourceDefinition = { sourceId: SOURCE_ID, providerId: 'claude', label: 'Claude Code & Desktop', kind: 'claude' }
const MAX_WARNINGS = 20
type Json = Record<string, unknown>
const safeNumber = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
const text = (value: unknown, maximum = 200): string | null => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maximum ? value.trim() : null
const timestamp = (value: unknown): string | null => { const result = text(value); return result && !Number.isNaN(Date.parse(result)) ? new Date(result).toISOString() : null }
const keys = [['input_tokens', 'inputTokens'], ['output_tokens', 'outputTokens'], ['cache_read_input_tokens', 'cachedInputTokens'], ['cache_creation_input_tokens', 'cacheWriteInputTokens']] as const

export function extractClaudeEvent(line: string, relativeFile: string, byteOffset: number): UsageEvent | null {
  const record = JSON.parse(line) as Json; const message = record.message as Json | undefined; const usage = message?.usage as Json | undefined
  const sessionId = text(record.session_id) ?? text(record.sessionId); const occurredAt = timestamp(record.timestamp); const model = text(message?.model, 100)
  if (record.type !== 'assistant' || !sessionId || !occurredAt || message?.role !== 'assistant' || !model || !usage) return null
  const messageId = text(message.id) ?? text(record.uuid)
  if (!messageId) return null
  const values = { inputTokens: null, outputTokens: null, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningOutputTokens: null, totalTokens: null } as Pick<UsageEvent, 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'reasoningOutputTokens' | 'totalTokens'>
  let total = 0; let found = false
  for (const [source, target] of keys) { const value = safeNumber(usage[source]); if (value !== null) { values[target] = value; total += value; found = true } else if (usage[source] !== undefined) throw new Error('invalid token number') }
  let cacheWriteOneHourInputTokens: number | null = null
  const cacheCreation = usage.cache_creation
  if (typeof cacheCreation === 'object' && cacheCreation !== null && !Array.isArray(cacheCreation)) {
    const details = cacheCreation as Json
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
  return { ...values, cacheWriteOneHourInputTokens, totalTokens: total, eventId: createHash('sha256').update(`claude\0${sessionId}\0${messageId}`).digest('hex'), sourceId: SOURCE_ID, sessionId, occurredAt, relativeFile, byteOffset, parserVersion: PARSER_VERSION, model }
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

export function scanClaudeFile(db: IngestionStore, root: string, file: string, warnings: Warning[], rootKey = ''): number { const fileId = opaqueClaudeFileId(relative(root, file).replaceAll('\\', '/'), rootKey); const content = readFileSync(file); let cursor = db.getCursor(SOURCE_ID, fileId); if (cursor > content.length) cursor = 0; let position = cursor; const events: UsageEvent[] = []; while (position < content.length) { const end = content.indexOf(10, position); if (end < 0) break; const offset = position; const line = content.subarray(position, end).toString('utf8').trim(); position = end + 1; if (!line) continue; try { const event = extractClaudeEvent(line, fileId, offset); if (event) events.push(event) } catch { if (warnings.length < MAX_WARNINGS) warnings.push({ message: 'Skipped malformed or invalid Claude usage record.', count: 1 }) } } return db.writeFile(SOURCE_ID, fileId, position, events, true) }

/**
 * Scans every root into the one Claude source. A transcript present under two
 * roots yields the same event IDs (session ID + message ID), so it is stored
 * once; the last root scanned owns the stored row, so callers list the CLI
 * root, which holds the original transcript, last.
 */
export function scanClaudeRoots(db: IngestionStore, roots: readonly ClaudeRoot[]): { files: number; events: number; warnings: Warning[] } {
  const warnings: Warning[] = []; const tally = emptyTally(); let fileCount = 0; let events = 0
  for (const root of roots) {
    for (const file of rootFiles(root, tally)) tolerate(tally, () => { events += scanClaudeFile(db, root.path, file, warnings, root.key); fileCount += 1 })
  }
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
      locations: (root) => claudeLocations(roots(root))
    }]
  },
  migrations: [claudeLegacyFileMigration]
}
export { PARSER_VERSION, SOURCE_ID }
