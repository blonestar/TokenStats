import { describe, expect, it } from 'vitest'
import { isAllowedExternalUrl } from '../src/main/external-links'
import type { DiagnosticsReport, DiagnosticsSource } from '../src/shared/contracts'
import { buildIssueLink, formatProblemReport, MAX_ISSUE_URL_LENGTH, problemTitle, SCREENSHOT_PLACEHOLDER } from '../src/shared/problem-report'

const source = (sourceId: string, label: string): DiagnosticsSource => ({ sourceId, label, status: 'not found', storedParserVersion: null, currentParserVersion: `${sourceId}-v1`, lastSuccessfulScan: null, root: `~/.${sourceId}`, rootExists: false, matchingFiles: 0, fileListingError: null, relatedFiles: [], locations: [], details: [], events: 0, includedEvents: 0, firstEventAt: null, lastEventAt: null, stored: { tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 }, supplementalEvents: 0, eventsByParser: {}, eventsByModel: {}, trackedFiles: 0 }, recentRunWarnings: 0, envOverrides: {} })

function report(runs = 0): DiagnosticsReport {
  return {
    generatedAt: '2026-12-08T10:00:00.000Z',
    app: { version: '0.1.15', build: 'packaged', electron: '43.8.4', chrome: '140.0.0.0', node: '24.0.0' },
    system: { platform: 'win32', release: '10.0.26100', arch: 'x64', locale: 'en-US', timeZone: 'Europe/Belgrade', display: 'x11', gpu: { gpu_compositing: 'disabled_software', webgl: 'unavailable_software' } },
    database: { schemaVersion: 7, providerMigrations: ['claude-file-identifiers@1'] },
    sources: [source('codex', 'Codex'), source('claude', 'Claude Code')],
    alternativeLocations: [{ label: 'Claude Desktop (APPDATA)', path: '%APPDATA%\\Claude', exists: true, kind: 'directory', files: 12, jsonlFiles: 0, topLevelDirectories: ['Local Storage'], truncated: false, error: null }],
    recentScanRuns: Array.from({ length: runs }, (_, index) => ({ sourceId: 'claude', startedAt: `2026-12-08T10:${String(index % 60).padStart(2, '0')}:00.000Z`, finishedAt: null, status: 'success', filesScanned: index, eventsImported: 0, warningCount: 1, warnings: ['Skipped malformed or invalid Claude usage record.'] })),
    errors: [],
    settings: { hiddenSourceIds: [], excludedSourceIds: [], refresh: { enabled: true, intervalMinutes: 1 }, updates: { enabled: true, checkOnStartup: true, intervalHours: 6, status: 'unsupported' } }
  }
}

const body = (url: string): string => new URL(url).searchParams.get('body') ?? ''

describe('problem report', () => {
  it('formats the description, the diagnostics, and the Windows path details', () => {
    const text = formatProblemReport({ summary: 'Claude Desktop shows zero', details: '' }, report())
    expect(text).toContain('### What went wrong\nClaude Desktop shows zero')
    expect(text).toContain('### Steps, expected and actual behavior\n_Not provided._')
    expect(text).toContain('App: TokenStats 0.1.15 (packaged) · Electron 43.8.4')
    expect(text).toContain('OS: win32 10.0.26100 x64 · x11 session · locale en-US')
    expect(text).toContain('GPU: gpu_compositing disabled_software, webgl unavailable_software')
    expect(text).toContain('Claude Desktop (APPDATA): %APPDATA%\\Claude · directory · 12 files (0 .jsonl) · top-level dirs: Local Storage')
  })

  it('lists critical errors in the report and their count in the summary', () => {
    const withErrors: DiagnosticsReport = { ...report(), errors: [{ area: 'scan', sourceId: 'claude-current-user', name: 'Error', code: 'EPERM', syscall: 'scandir', exitCode: null, frames: ['visit (scan-CahF5nGh.js:54:118)'], firstAt: '2026-12-01T10:00:00.000Z', lastAt: '2026-12-08T10:00:00.000Z', count: 12 }] }
    const text = formatProblemReport({ summary: 'Zero', details: '' }, withErrors)
    expect(text).toContain('Critical errors (newest first):\n  2026-12-08T10:00:00.000Z scan claude-current-user: Error EPERM (scandir) · 12× since 2026-12-01T10:00:00.000Z\n    at visit (scan-CahF5nGh.js:54:118)')
    expect(formatProblemReport({ summary: 'Zero', details: '' }, report())).toContain('Critical errors (newest first):\n  none')
    const summary = body(buildIssueLink({ summary: 'Zero', details: '' }, { ...withErrors, recentScanRuns: report(200).recentScanRuns }).url)
    expect(summary).toContain('Critical errors: 1\n2026-12-08T10:00:00.000Z scan claude-current-user: Error EPERM (scandir)')
  })

  it('builds a full, round-trippable GitHub issue URL when the report fits', () => {
    const problem = { summary: 'Zero & "100%" usage?\nSecond line #1', details: 'ćšđ 🙂 `code`' }
    const link = buildIssueLink(problem, report())
    expect(link.mode).toBe('full')
    expect(link.url.startsWith('https://github.com/blonestar/TokenStats/issues/new?title=')).toBe(true)
    const url = new URL(link.url)
    expect(url.searchParams.get('title')).toBe('Problem report: Zero & "100%" usage?')
    expect(url.searchParams.get('labels')).toBe('bug')
    expect(body(link.url)).toBe(formatProblemReport(problem, report()))
    expect(isAllowedExternalUrl(link.url)).toBe(true)
  })

  it('adds a screenshot placeholder only for a consented screenshot, in both link modes', () => {
    expect(formatProblemReport({ summary: 'Zero usage', details: '' }, report())).not.toContain('### Screenshot')
    const full = buildIssueLink({ summary: 'Zero usage', details: '', screenshot: true }, report())
    expect(full.mode).toBe('full')
    expect(body(full.url)).toContain(`### Screenshot\n${SCREENSHOT_PLACEHOLDER}`)
    const summary = buildIssueLink({ summary: 'Zero usage', details: '', screenshot: true }, report(200))
    expect(summary.mode).toBe('summary')
    expect(body(summary.url)).toContain(SCREENSHOT_PLACEHOLDER)
  })

  it('falls back to a summary when the full report would exceed the URL limit', () => {
    const link = buildIssueLink({ summary: 'Scan warnings', details: '' }, report(200))
    expect(link).toMatchObject({ mode: 'summary', truncatedDescription: false })
    expect(link.url.length).toBeLessThanOrEqual(MAX_ISSUE_URL_LENGTH)
    expect(body(link.url)).toContain('Claude Code: not found · ~/.claude missing · 0 matching files')
    expect(body(link.url)).toContain('paste it from the clipboard or attach the saved report file')
    expect(isAllowedExternalUrl(link.url)).toBe(true)
  })

  it('shortens a very long description by code point to stay under the limit', () => {
    const link = buildIssueLink({ summary: '🙂'.repeat(5000), details: 'x'.repeat(5000) }, report())
    expect(link).toMatchObject({ mode: 'summary', truncatedDescription: true })
    expect(link.url.length).toBeLessThanOrEqual(MAX_ISSUE_URL_LENGTH)
    expect(link.url.length).toBeGreaterThan(MAX_ISSUE_URL_LENGTH - 200)
    expect(body(link.url)).toContain('(shortened; see the full report)')
  })

  it('uses the first line of the description as a bounded title', () => {
    expect(problemTitle({ summary: '   ', details: '' })).toBe('Problem report: untitled')
    expect(problemTitle({ summary: `${'a'.repeat(120)}\nmore`, details: '' })).toBe(`Problem report: ${'a'.repeat(79)}…`)
  })
})
