import { PROJECT_URL, type DiagnosticsPathProbe, type DiagnosticsReport, type DiagnosticsSource, type DiagnosticsSourceLocation, type DiagnosticsStoredUsage, type ErrorLogEntry } from './contracts'

/** `screenshot` adds a placeholder where the user pastes the consented screenshot; GitHub links cannot carry images. */
export type ProblemDescription = { summary: string; details: string; screenshot?: boolean }
export type IssueLink = { url: string; mode: 'full' | 'summary'; truncatedDescription: boolean }

export const ISSUE_URL_PATH = '/issues/new'
export const ISSUE_URL_PARAMETERS = ['title', 'body', 'labels'] as const
// GitHub rejects issue URLs somewhere above 8 KB; this leaves room for browsers and proxies.
export const MAX_ISSUE_URL_LENGTH = 7500
export const ISSUE_LABEL = 'bug'
const MAX_TITLE_LENGTH = 80

const day = (value: string | null): string => value ? value.slice(0, 10) : '—'
const list = (values: readonly string[]): string => values.length ? values.join(', ') : 'none'
// Cuts by code point so a shortened text never ends in half of a surrogate pair, which encodeURIComponent rejects.
const cutText = (text: string, limit: number): string => Array.from(text).slice(0, limit).join('')
const textLength = (text: string): number => Array.from(text).length
const count = (value: number | null, error: string | null = null): string => error ? `unreadable (${error})` : value === null ? '—' : String(value)

function probeLine(probe: DiagnosticsPathProbe): string {
  if (probe.kind !== 'directory') return probe.kind === 'missing' ? 'missing' : probe.kind
  const files = `${count(probe.files)}${probe.truncated ? '+' : ''} files (${count(probe.jsonlFiles)} .jsonl)`
  const directories = probe.topLevelDirectories.length ? ` · top-level dirs: ${probe.topLevelDirectories.join(', ')}` : ''
  return `directory · ${files}${directories}${probe.error ? ` · error ${probe.error}` : ''}`
}

function locationLine(location: DiagnosticsSourceLocation): string {
  if (!location.exists) return `  ${location.label}: ${location.path} · missing`
  const sessions = location.sessionFolders === null ? '' : ` · ${location.sessionFolders} session folders · ${location.transcriptFolders ?? 0} with .claude/projects`
  return `  ${location.label}: ${location.path}${sessions} · ${location.transcripts} transcripts · ${location.unreadable} unreadable`
}

function sourceSummaryLine(source: DiagnosticsSource): string {
  const files = source.fileListingError ? `files unreadable (${source.fileListingError})` : `${count(source.matchingFiles)} matching files`
  return `${source.label}: ${source.status} · ${source.root} ${source.rootExists ? 'exists' : 'missing'} · ${files} · ${source.events} events (${day(source.firstEventAt)} → ${day(source.lastEventAt)})`
}

function errorLine(entry: ErrorLogEntry): string {
  const what = [entry.name, entry.code, entry.syscall && `(${entry.syscall})`, entry.exitCode !== null && `exit ${entry.exitCode}`].filter(Boolean).join(' ')
  const repeats = entry.count > 1 ? ` · ${entry.count}× since ${entry.firstAt}` : ''
  return `${entry.lastAt} ${entry.area}${entry.sourceId ? ` ${entry.sourceId}` : ''}: ${what}${repeats}`
}

function environmentLines(report: DiagnosticsReport): string[] {
  return [
    `App: TokenStats ${report.app.version} (${report.app.build}) · Electron ${report.app.electron} · Chrome ${report.app.chrome} · Node ${report.app.node}`,
    `OS: ${report.system.platform} ${report.system.release} ${report.system.arch} · ${report.system.display} session · locale ${report.system.locale} · time zone ${report.system.timeZone}`,
    `GPU: ${Object.entries(report.system.gpu).map(([feature, status]) => `${feature} ${status}`).join(', ') || 'unknown'}`
  ]
}

const counts = (values: Record<string, number>): string => Object.entries(values).map(([name, value]) => `${name} ×${value}`).join(', ') || 'none'

function storedLines(stored: DiagnosticsStoredUsage): string[] {
  const { tokens } = stored
  return [
    `  stored tokens: input ${tokens.input} (cache read ${tokens.cacheRead}, cache write ${tokens.cacheWrite}) · output ${tokens.output} (reasoning ${tokens.reasoning}) · total ${tokens.total} · ${stored.supplementalEvents} supplemental events`,
    `  stored events by parser: ${counts(stored.eventsByParser)} · tracked files ${stored.trackedFiles}`,
    `  stored events by model: ${counts(stored.eventsByModel)}`
  ]
}

export function formatDiagnostics(report: DiagnosticsReport): string {
  const { settings } = report
  const lines = [
    `Generated: ${report.generatedAt}`,
    ...environmentLines(report),
    `Database: schema ${report.database.schemaVersion ?? 'unknown'} · provider migrations ${list(report.database.providerMigrations)}`,
    `Settings: hidden ${list(settings.hiddenSourceIds)} · excluded ${list(settings.excludedSourceIds)} · refresh ${settings.refresh.enabled ? `every ${settings.refresh.intervalMinutes} min` : 'off'} · updates ${settings.updates.enabled ? `every ${settings.updates.intervalHours} h` : 'off'} (${settings.updates.status})`
  ]
  for (const source of report.sources) {
    const parser = source.storedParserVersion && source.storedParserVersion !== source.currentParserVersion ? `${source.currentParserVersion} (stored ${source.storedParserVersion})` : source.currentParserVersion
    lines.push(
      '',
      `Source ${source.sourceId} (${source.label}): ${source.status}`,
      `  parser: ${parser}`,
      `  root: ${source.root} · ${source.rootExists ? 'exists' : 'missing'} · matching files ${count(source.matchingFiles, source.fileListingError)}`,
      ...source.relatedFiles.map((file) => `  ${file.label}: ${file.path} · ${file.kind}`),
      ...source.locations.map(locationLine),
      ...source.details.map((detail) => `  ${detail.label}: ${detail.value}`),
      `  events: ${source.events} (${source.includedEvents} included) · ${day(source.firstEventAt)} → ${day(source.lastEventAt)}`,
      ...storedLines(source.stored),
      `  last successful scan: ${source.lastSuccessfulScan ?? 'never'} · warnings in recent runs: ${source.recentRunWarnings}`,
      `  env overrides: ${Object.entries(source.envOverrides).map(([name, set]) => `${name}=${set ? 'set' : 'unset'}`).join(', ') || 'none'}`
    )
  }
  lines.push('', 'Other known locations:', ...report.alternativeLocations.map((location) => `  ${location.label}: ${location.path} · ${probeLine(location)}`))
  lines.push('', 'Critical errors (newest first):')
  if (report.errors.length === 0) lines.push('  none')
  for (const entry of report.errors) {
    lines.push(`  ${errorLine(entry)}`)
    for (const frame of entry.frames) lines.push(`    at ${frame}`)
  }
  lines.push('', 'Recent scan runs (newest first):')
  if (report.recentScanRuns.length === 0) lines.push('  none')
  for (const run of report.recentScanRuns) {
    lines.push(`  ${run.startedAt} ${run.sourceId}: ${run.status} · files ${run.filesScanned} · events ${run.eventsImported} · warnings ${run.warningCount}${run.finishedAt ? '' : ' · unfinished'}`)
    for (const warning of run.warnings) lines.push(`    - ${warning}`)
  }
  return lines.join('\n')
}

function descriptionSection(problem: ProblemDescription): string {
  return [
    '### What went wrong',
    problem.summary.trim() || '_Not provided._',
    '',
    '### Steps, expected and actual behavior',
    problem.details.trim() || '_Not provided._',
    ...(problem.screenshot ? ['', '### Screenshot', SCREENSHOT_PLACEHOLDER] : [])
  ].join('\n')
}

export const SCREENSHOT_PLACEHOLDER = '_Replace this line with the TokenStats screenshot: select it and press Ctrl+V (⌘V on macOS). If the clipboard holds the report instead, click "Copy screenshot" in TokenStats first._'

const fenced = (text: string): string => ['```text', text, '```'].join('\n')

export function formatProblemReport(problem: ProblemDescription, report: DiagnosticsReport): string {
  return [descriptionSection(problem), '', '### Diagnostics', '', fenced(formatDiagnostics(report)), '', '_Generated by TokenStats "Report a problem". Contains diagnostic metadata only._'].join('\n')
}

export function formatProblemSummary(problem: ProblemDescription, report: DiagnosticsReport): string {
  return [
    descriptionSection(problem),
    '',
    '### Diagnostics summary',
    '',
    fenced([...environmentLines(report), ...report.sources.map(sourceSummaryLine), `Critical errors: ${report.errors.length}`, ...report.errors.slice(0, 3).map(errorLine)].join('\n')),
    '',
    '> The full diagnostics report was too long for a GitHub link. Please paste it from the clipboard or attach the saved report file below.'
  ].join('\n')
}

export function problemTitle(problem: ProblemDescription): string {
  const firstLine = problem.summary.trim().split(/\r?\n/)[0]?.trim() ?? ''
  const text = textLength(firstLine) > MAX_TITLE_LENGTH ? `${cutText(firstLine, MAX_TITLE_LENGTH - 1).trimEnd()}…` : firstLine
  return `Problem report: ${text || 'untitled'}`
}

export function issueUrl(title: string, body: string): string {
  return `${PROJECT_URL}${ISSUE_URL_PATH}?title=${encodeURIComponent(title)}&labels=${encodeURIComponent(ISSUE_LABEL)}&body=${encodeURIComponent(body)}`
}

/** Builds the prefilled GitHub issue link, falling back to a summary (and then a shortened description) to stay under the URL limit. */
export function buildIssueLink(problem: ProblemDescription, report: DiagnosticsReport, maxLength = MAX_ISSUE_URL_LENGTH): IssueLink {
  const title = problemTitle(problem)
  const full = issueUrl(title, formatProblemReport(problem, report))
  if (full.length <= maxLength) return { url: full, mode: 'full', truncatedDescription: false }
  const summary = (limit: number): string => {
    const cut = (text: string): string => textLength(text) > limit ? `${cutText(text, limit)}… (shortened; see the full report)` : text
    return issueUrl(title, formatProblemSummary({ ...problem, summary: cut(problem.summary), details: cut(problem.details) }, report))
  }
  const longest = Math.max(textLength(problem.summary), textLength(problem.details))
  if (summary(longest).length <= maxLength) return { url: summary(longest), mode: 'summary', truncatedDescription: false }
  let low = 0
  let high = longest
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (summary(middle).length <= maxLength) low = middle
    else high = middle - 1
  }
  return { url: summary(low), mode: 'summary', truncatedDescription: true }
}
