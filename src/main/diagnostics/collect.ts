import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { DiagnosticsDetail, DiagnosticsPathProbe, DiagnosticsReport, ErrorLogEntry, DiagnosticsSource, DiagnosticsSourceLocation, DiagnosticsStoredUsage, RefreshSettings, SourceSettings, UpdateSettings, UpdateStatus } from '../../shared/contracts'
import type { DiagnosticsSnapshot } from '../database'
import type { ProviderSource } from '../ingestion/contracts'
import { anonymizePath, redactUserText, type PathContext } from './anonymize'

// Override variables that change where a harness keeps its data. Only whether each is set is reported, never its value.
const ENV_OVERRIDES: Record<string, readonly string[]> = {
  codex: ['CODEX_HOME'],
  claude: ['CLAUDE_CONFIG_DIR', 'CLAUDE_USER_DATA_DIR'],
  copilot: ['COPILOT_HOME', 'COPILOT_OTEL_FILE_EXPORTER_PATH']
}
const ANCHOR_VARIABLES = ['CLAUDE_CONFIG_DIR', 'CLAUDE_USER_DATA_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'COPILOT_OTEL_FILE_EXPORTER_PATH', 'XDG_CONFIG_HOME', 'APPDATA', 'LOCALAPPDATA'] as const
const MAX_PROBE_ENTRIES = 20_000
const MAX_TOP_LEVEL_DIRECTORIES = 25
const MAX_WARNING_LENGTH = 200
const MAX_REPORTED_ERRORS = 10
const SAFE_DETAIL_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ,()./_-]{0,59}$/
const MAX_DETAILS = 30
const SAFE_DIRECTORY_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,63}$/
// Parser versions and model names come from parsers that limit them already; this keeps free text out of the report.
const SAFE_STORED_NAME = /^[A-Za-z0-9<][A-Za-z0-9 _.:/[\]<>-]{0,99}$/
const EMPTY_STORED: DiagnosticsStoredUsage = { tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 }, supplementalEvents: 0, eventsByParser: {}, eventsByModel: {}, trackedFiles: 0 }

export type DiagnosticsInput = {
  now: Date
  app: DiagnosticsReport['app']
  system: DiagnosticsReport['system'] & { platform: NodeJS.Platform }
  home: string
  env: NodeJS.ProcessEnv
  sources: readonly ProviderSource[]
  snapshot: DiagnosticsSnapshot
  sourceSettings: SourceSettings
  refreshSettings: RefreshSettings
  updateSettings: UpdateSettings
  updateStatus: UpdateStatus
  errors: readonly ErrorLogEntry[]
}

const errorCode = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(code) ? code : 'UNREADABLE'
}

const absoluteVariable = (env: NodeJS.ProcessEnv, name: string): string | undefined => {
  const value = env[name]
  return value && isAbsolute(value) ? value : undefined
}

function pathKind(path: string): DiagnosticsPathProbe['kind'] {
  try {
    const stat = lstatSync(path)
    return stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other'
  } catch {
    return 'missing'
  }
}

function probePath(path: string, context: PathContext): DiagnosticsPathProbe {
  const base = { path: anonymizePath(path, context), files: null, jsonlFiles: null, topLevelDirectories: [], truncated: false, error: null }
  const kind = pathKind(path)
  if (kind !== 'directory') return { ...base, exists: kind !== 'missing', kind }
  let files = 0
  let jsonlFiles = 0
  let entries = 0
  const topLevelDirectories: string[] = []
  let error: string | null = null
  const visit = (directory: string, depth: number): void => {
    for (const name of readdirSync(directory)) {
      if (entries >= MAX_PROBE_ENTRIES) return
      entries += 1
      const stat = lstatSync(join(directory, name))
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        if (depth === 0 && topLevelDirectories.length < MAX_TOP_LEVEL_DIRECTORIES && SAFE_DIRECTORY_NAME.test(name)) topLevelDirectories.push(redactUserText(name, context))
        visit(join(directory, name), depth + 1)
      } else if (stat.isFile()) {
        files += 1
        if (name.endsWith('.jsonl')) jsonlFiles += 1
      }
    }
  }
  try {
    visit(path, 0)
  } catch (cause) {
    error = errorCode(cause)
  }
  return { ...base, exists: true, kind, files, jsonlFiles, topLevelDirectories: topLevelDirectories.sort(), truncated: entries >= MAX_PROBE_ENTRIES, error }
}

function alternativeLocations(input: DiagnosticsInput): Array<{ label: string; path: string }> {
  const { home, env, system } = input
  const locations: Array<{ label: string; path: string }> = []
  if (absoluteVariable(env, 'CODEX_HOME')) locations.push({ label: 'Default Codex sessions (override active)', path: join(home, '.codex', 'sessions') })
  if (absoluteVariable(env, 'CLAUDE_CONFIG_DIR')) locations.push({ label: 'Default Claude Code projects (override active)', path: join(home, '.claude', 'projects') })
  if (absoluteVariable(env, 'COPILOT_HOME')) locations.push({ label: 'Default Copilot session state (override active)', path: join(home, '.copilot', 'session-state') })
  const configHome = absoluteVariable(env, 'XDG_CONFIG_HOME') ?? join(home, '.config')
  if (system.platform !== 'win32') locations.push({ label: 'Claude XDG config', path: join(configHome, 'claude') })
  if (system.platform === 'linux') locations.push({ label: 'Claude Desktop', path: join(configHome, 'Claude') })
  if (system.platform === 'win32') {
    const appData = absoluteVariable(env, 'APPDATA') ?? join(home, 'AppData', 'Roaming')
    const localAppData = absoluteVariable(env, 'LOCALAPPDATA') ?? join(home, 'AppData', 'Local')
    locations.push({ label: 'Claude Desktop (APPDATA)', path: join(appData, 'Claude') }, { label: 'Claude Desktop (LOCALAPPDATA)', path: join(localAppData, 'Claude') }, { label: 'Claude Desktop installer (LOCALAPPDATA)', path: join(localAppData, 'AnthropicClaude') })
  }
  if (system.platform === 'darwin') locations.push({ label: 'Claude Desktop', path: join(home, 'Library', 'Application Support', 'Claude') })
  locations.push({ label: 'Antigravity IDE (not read)', path: join(home, '.gemini', 'antigravity') })
  return locations
}

function describeLocations(source: ProviderSource, context: PathContext): DiagnosticsSourceLocation[] {
  try {
    return (source.locations?.(source.root) ?? []).map((location) => ({ ...location, path: anonymizePath(location.path, context), exists: pathKind(location.path) === 'directory' }))
  } catch {
    return []
  }
}

function describeDetails(source: ProviderSource, context: PathContext): DiagnosticsDetail[] {
  try {
    return (source.details?.(source.root) ?? []).filter(({ label }) => SAFE_DETAIL_LABEL.test(label)).slice(0, MAX_DETAILS).map(({ label, value }) => ({ label, value: redactUserText(String(value), context).slice(0, MAX_WARNING_LENGTH) }))
  } catch (error) {
    return [{ label: 'Details unavailable', value: errorCode(error) }]
  }
}

function describeStored(stored: DiagnosticsStoredUsage | undefined): DiagnosticsStoredUsage {
  const safe = (counts: Record<string, number>): Record<string, number> => {
    const result: Record<string, number> = {}
    for (const [name, value] of Object.entries(counts)) { const key = SAFE_STORED_NAME.test(name) ? name : 'other'; result[key] = (result[key] ?? 0) + value }
    return result
  }
  const value = stored ?? EMPTY_STORED
  return { ...value, tokens: { ...value.tokens }, eventsByParser: safe(value.eventsByParser), eventsByModel: safe(value.eventsByModel) }
}

function describeSource(source: ProviderSource, input: DiagnosticsInput, context: PathContext): DiagnosticsSource {
  const stored = input.snapshot.sources[source.sourceId]
  const events = input.snapshot.events[source.sourceId]
  let matchingFiles: number | null = null
  let fileListingError: string | null = null
  try {
    matchingFiles = source.countFiles(source.root)
  } catch (error) {
    fileListingError = errorCode(error)
  }
  return {
    sourceId: source.sourceId,
    label: source.label,
    status: stored?.status ?? 'not scanned',
    storedParserVersion: stored?.parserVersion ?? null,
    currentParserVersion: source.parserVersion,
    lastSuccessfulScan: stored?.lastSuccessfulScan ?? null,
    root: anonymizePath(source.root, context),
    rootExists: existsSync(source.root),
    matchingFiles,
    fileListingError,
    relatedFiles: (source.relatedFiles ?? []).map(({ label, path }) => ({ label, path: anonymizePath(path, context), kind: pathKind(path) })),
    locations: describeLocations(source, context),
    details: describeDetails(source, context),
    events: events?.events ?? 0,
    includedEvents: events?.includedEvents ?? 0,
    firstEventAt: events?.firstEventAt ?? null,
    lastEventAt: events?.lastEventAt ?? null,
    stored: describeStored(input.snapshot.stored[source.sourceId]),
    recentRunWarnings: input.snapshot.recentRunWarnings[source.sourceId] ?? 0,
    envOverrides: Object.fromEntries((ENV_OVERRIDES[source.providerId] ?? []).map((name) => [name, Boolean(input.env[name])]))
  }
}

export function collectDiagnostics(input: DiagnosticsInput): DiagnosticsReport {
  const context: PathContext = { platform: input.system.platform, home: input.home, anchors: Object.fromEntries(ANCHOR_VARIABLES.map((name) => [name, absoluteVariable(input.env, name)])) }
  const redact = (text: string): string => redactUserText(text, context).slice(0, MAX_WARNING_LENGTH)
  return {
    generatedAt: input.now.toISOString(),
    app: input.app,
    system: { platform: input.system.platform, release: input.system.release, arch: input.system.arch, locale: input.system.locale, timeZone: input.system.timeZone, display: input.system.display, gpu: Object.fromEntries(Object.entries(input.system.gpu).filter(([key, value]) => /^[a-z0-9_]{1,40}$/.test(key) && /^[a-z0-9_]{1,40}$/.test(value))) },
    database: { schemaVersion: input.snapshot.schemaVersion, providerMigrations: input.snapshot.providerMigrations },
    sources: input.sources.map((source) => describeSource(source, input, context)),
    alternativeLocations: alternativeLocations(input).map(({ label, path }) => ({ label, ...probePath(path, context) })),
    recentScanRuns: input.snapshot.recentRuns.map((run) => ({ ...run, warnings: run.warnings.map(redact) })),
    errors: input.errors.slice(0, MAX_REPORTED_ERRORS).map((entry) => ({ ...entry, frames: entry.frames.map(redact) })),
    settings: {
      hiddenSourceIds: [...input.sourceSettings.hiddenSourceIds],
      excludedSourceIds: [...input.sourceSettings.excludedSourceIds],
      refresh: { ...input.refreshSettings },
      updates: { ...input.updateSettings, status: input.updateStatus }
    }
  }
}
