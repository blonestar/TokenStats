import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TokenDatabase } from '../src/main/database'
import { collectDiagnostics, type DiagnosticsInput } from '../src/main/diagnostics/collect'
import { currentSources } from '../src/main/providers/registry'
import { scanAllSources } from '../src/main/scan'
import { DEFAULT_REFRESH_SETTINGS, DEFAULT_UPDATE_SETTINGS } from '../src/shared/contracts'
import { formatDiagnostics, formatProblemReport } from '../src/shared/problem-report'

const USER = 'tsuser-k7q'
const SECRETS = ['CLAUDE-PROMPT-SENTINEL', 'CLAUDE-CONTENT-SENTINEL', 'must-not-persist', 'acme-secret-project', 'secret-session-name', 'ghp_FAKE_TOKEN_VALUE', 'override-folder-value', 'claude-session-a', USER]
const cleanup: Array<{ directory: string; database?: TokenDatabase }> = []

afterEach(() => {
  for (const { directory, database } of cleanup.splice(0)) {
    database?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

function write(file: string, content: string): void {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content)
}

type Shape = { platform: NodeJS.Platform; homeParent: string[]; env?: (home: string, base: string) => NodeJS.ProcessEnv }

function fixture(shape: Shape): { input: DiagnosticsInput; home: string; base: string; database: TokenDatabase } {
  const base = mkdtempSync(join(tmpdir(), 'tokenstats-diagnostics-'))
  const home = join(base, ...shape.homeParent, USER)
  const env = { GITHUB_TOKEN: 'ghp_FAKE_TOKEN_VALUE', ...shape.env?.(home, base) }
  write(join(home, '.codex', 'sessions', '2026', '08', '01', 'rollout-acme-secret-project.jsonl'), readFileSync(join(__dirname, 'fixtures', 'rollout.jsonl'), 'utf8'))
  write(join(home, '.codex', 'archived_sessions', 'rollout-old.jsonl'), 'must-not-persist\n')
  const claudeRoot = env.CLAUDE_CONFIG_DIR ?? join(home, '.claude')
  write(join(claudeRoot, 'projects', '-home-acme-secret-project', 'secret-session-name.jsonl'), readFileSync(join(__dirname, 'fixtures', 'claude.jsonl'), 'utf8') + '{not json CLAUDE-PROMPT-SENTINEL\n')
  const database = new TokenDatabase(join(base, 'userData', 'tokenstats.sqlite'))
  cleanup.push({ directory: base, database })
  const sources = currentSources(home, env)
  scanAllSources(database, sources)
  const input: DiagnosticsInput = {
    now: new Date('2026-12-08T10:00:00Z'),
    app: { version: '0.1.15', build: 'packaged', electron: '43.8.4', chrome: '140.0.0.0', node: '24.0.0' },
    system: { platform: shape.platform, release: '10.0.26100', arch: 'x64', locale: 'sr-Latn-RS', timeZone: 'Europe/Belgrade', display: 'x11', gpu: { gpu_compositing: 'enabled', 'bad key!': 'x', webgl: 'not a value' } },
    home,
    env,
    sources,
    snapshot: database.diagnosticsSnapshot(),
    sourceSettings: { hiddenSourceIds: [], excludedSourceIds: ['copilot-current-user'] },
    refreshSettings: DEFAULT_REFRESH_SETTINGS,
    updateSettings: DEFAULT_UPDATE_SETTINGS,
    updateStatus: 'unsupported',
    errors: []
  }
  return { input, home, base, database }
}

function expectNoLeaks(value: unknown, base: string): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of SECRETS) expect(text).not.toContain(secret)
  expect(text).not.toContain(base)
}

// The POSIX-shaped cases use real temporary folders, so they need POSIX paths and permissions; the Windows-shaped case runs everywhere.
const posixHost = process.platform !== 'win32'

describe('diagnostics collector', () => {
  it.runIf(posixHost)('reports Linux source discovery, counts, and alternative locations without names or content', () => {
    const { input, home, base } = fixture({ platform: 'linux', homeParent: ['home'] })
    write(join(home, '.config', 'claude', 'statsig', 'cache-acme-secret-project.json'), '{}')
    const report = collectDiagnostics(input)

    const codex = report.sources.find((source) => source.sourceId === 'codex-current-user')!
    expect(codex).toMatchObject({ root: '~/.codex', rootExists: true, matchingFiles: 2, events: 2, status: 'healthy', currentParserVersion: 'codex-jsonl-v4', storedParserVersion: 'codex-jsonl-v4', envOverrides: { CODEX_HOME: false }, firstEventAt: '2026-08-01T12:00:00.000Z' })
    const claude = report.sources.find((source) => source.sourceId === 'claude-current-user')!
    expect(claude).toMatchObject({ root: '~/.claude/projects', rootExists: true, matchingFiles: 1, envOverrides: { CLAUDE_CONFIG_DIR: false } })
    expect(claude.events).toBeGreaterThan(0)
    expect(claude.recentRunWarnings).toBeGreaterThan(0)
    const copilot = report.sources.find((source) => source.sourceId === 'copilot-current-user')!
    expect(copilot).toMatchObject({ root: '~/.copilot/session-state', rootExists: false, matchingFiles: 0, events: 0, status: 'not found', relatedFiles: [{ label: 'OTel file', path: '~/.copilot/otel/tokenstats.jsonl', kind: 'missing' }, { label: 'Session store', path: '~/.copilot/session-store.db', kind: 'missing' }], envOverrides: { COPILOT_HOME: false, COPILOT_OTEL_FILE_EXPORTER_PATH: false } })

    expect(report.alternativeLocations).toEqual([
      expect.objectContaining({ label: 'Claude XDG config', path: '~/.config/claude', kind: 'directory', files: 1, topLevelDirectories: ['statsig'] }),
      expect.objectContaining({ label: 'Claude Desktop', path: '~/.config/Claude', kind: 'missing' }),
      expect.objectContaining({ label: 'Antigravity IDE (not read)', path: '~/.gemini/antigravity', kind: 'missing' })
    ])
    expect(report.recentScanRuns).toHaveLength(4)
    expect(report.recentScanRuns.flatMap((run) => run.warnings)).toContain('Skipped malformed or invalid Claude usage record.')
    expect(report.settings.excludedSourceIds).toEqual(['copilot-current-user'])
    expect(report.database.schemaVersion).toBe(10)
    expect(report.system).toMatchObject({ display: 'x11', gpu: { gpu_compositing: 'enabled' } })
    expect(Object.keys(report.system.gpu)).toEqual(['gpu_compositing'])
    expectNoLeaks(report, base)
    expectNoLeaks(formatProblemReport({ summary: 'Zero usage', details: '' }, report), base)
  })

  it.runIf(posixHost)('reports stored token sums, events per parser version and model, and tracked files beside the file facts', () => {
    const { input, base, database } = fixture({ platform: 'linux', homeParent: ['home'] })
    // A row left by an earlier parser version, with a model name that is not a plain identifier.
    database.db.prepare("INSERT INTO usage_events(event_id,source_id,session_id,occurred_at,input_tokens,output_tokens,cached_input_tokens,cache_write_input_tokens,reasoning_output_tokens,total_tokens,relative_file,byte_offset,parser_version,model,inserted_at) VALUES('legacy','codex-current-user','acme-secret-project','2026-07-01T00:00:00.000Z',1000,100,400,0,10,1100,'acme-secret-project',0,'codex-jsonl-v2','model with spaces; acme-secret-project','2026-07-01T00:00:00.000Z')").run()
    const report = collectDiagnostics({ ...input, snapshot: database.diagnosticsSnapshot() })
    const codex = report.sources.find((source) => source.sourceId === 'codex-current-user')!
    expect(codex.stored.eventsByParser).toEqual({ 'codex-jsonl-v4': 2, 'codex-jsonl-v2': 1 })
    expect(codex.stored.eventsByModel).toMatchObject({ other: 1 })
    expect(codex.stored.trackedFiles).toBe(codex.matchingFiles)
    expect(codex.stored.tokens.input).toBeGreaterThan(1000)
    expect(codex.details.map(({ label }) => label)).toContain('final cumulative tokens, threads without parent')
    const claude = report.sources.find((source) => source.sourceId === 'claude-current-user')!
    expect(claude.details.find(({ label }) => label === 'assistant usage lines')?.value).toMatch(/^\d+ · \d+ unique messages · 0 malformed usage lines$/)
    const text = formatDiagnostics(report)
    expect(text).toContain('  stored events by parser: codex-jsonl-v2 ×1, codex-jsonl-v4 ×2 · tracked files 2')
    expect(text).toMatch(/ {2}stored tokens: input \d+ \(cache read \d+, cache write \d+\) · output \d+ \(reasoning \d+\) · total \d+ · 0 supplemental events/)
    expectNoLeaks(report, base)
    expectNoLeaks(text, base)
  })

  it.runIf(posixHost)('names override variables instead of their values and reports only whether they are set', () => {
    const { input, base } = fixture({ platform: 'linux', homeParent: ['home'], env: (_home, root) => ({ CLAUDE_CONFIG_DIR: join(root, 'override-folder-value'), CODEX_HOME: join(root, 'override-folder-value', 'codex') }) })
    const report = collectDiagnostics(input)
    const claude = report.sources.find((source) => source.sourceId === 'claude-current-user')!
    expect(claude).toMatchObject({ root: '$CLAUDE_CONFIG_DIR/projects', rootExists: true, matchingFiles: 1, envOverrides: { CLAUDE_CONFIG_DIR: true } })
    expect(report.sources.find((source) => source.sourceId === 'codex-current-user')?.envOverrides).toEqual({ CODEX_HOME: true })
    expect(report.alternativeLocations.map((location) => location.path)).toEqual(['~/.codex/sessions', '~/.claude/projects', '~/.config/claude', '~/.config/Claude', '~/.gemini/antigravity'])
    expectNoLeaks(report, base)
  })

  it('probes Windows Claude Desktop folders with %APPDATA%, %LOCALAPPDATA%, and %USERPROFILE% paths', () => {
    const { input, home, base } = fixture({ platform: 'win32', homeParent: ['Users'], env: (home) => ({ APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') }) })
    write(join(home, 'AppData', 'Roaming', 'Claude', 'Local Storage', 'leveldb', '000003.log'), 'CLAUDE-PROMPT-SENTINEL')
    write(join(home, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'), '{"token":"ghp_FAKE_TOKEN_VALUE"}')
    const report = collectDiagnostics(input)
    expect(report.sources.find((source) => source.sourceId === 'claude-current-user')?.root).toBe('%USERPROFILE%\\.claude\\projects')
    expect(report.alternativeLocations).toEqual([
      expect.objectContaining({ label: 'Claude Desktop (APPDATA)', path: '%APPDATA%\\Claude', kind: 'directory', files: 2, jsonlFiles: 0, topLevelDirectories: ['Local Storage'] }),
      expect.objectContaining({ label: 'Claude Desktop (LOCALAPPDATA)', path: '%LOCALAPPDATA%\\Claude', exists: false, kind: 'missing' }),
      expect.objectContaining({ label: 'Claude Desktop installer (LOCALAPPDATA)', path: '%LOCALAPPDATA%\\AnthropicClaude', exists: false }),
      expect.objectContaining({ label: 'Antigravity IDE (not read)', path: '%USERPROFILE%\\.gemini\\antigravity', exists: false })
    ])
    const text = JSON.stringify(report)
    expect(text).not.toContain('claude_desktop_config')
    expect(text).not.toContain('leveldb')
    expectNoLeaks(report, base)
  })

  it.runIf(posixHost)('probes the macOS Claude Desktop folder under ~/Library', () => {
    const { input, home, base } = fixture({ platform: 'darwin', homeParent: ['Users'] })
    write(join(home, 'Library', 'Application Support', 'Claude', 'logs', 'main.log'), 'CLAUDE-CONTENT-SENTINEL')
    const report = collectDiagnostics(input)
    expect(report.alternativeLocations.at(-2)).toMatchObject({ label: 'Claude Desktop', path: '~/Library/Application Support/Claude', files: 1, topLevelDirectories: ['logs'] })
    expectNoLeaks(report, base)
  })

  it.runIf(posixHost)('reports unreadable Claude folders and Desktop session counts without failing the listing', () => {
    const { input, home, base } = fixture({ platform: 'linux', homeParent: ['home'] })
    const projects = join(home, '.claude', 'projects')
    const cowork = join(home, '.config', 'Claude', 'local-agent-mode-sessions', 'account-a', 'org-a')
    write(join(cowork, 'local_session-a', '.claude', 'projects', 'slug', 'acme-secret-project.jsonl'), '{}\n')
    mkdirSync(join(cowork, 'local_session-b', 'outputs'), { recursive: true })
    chmodSync(projects, 0o000)
    try {
      const report = collectDiagnostics(input)
      if (process.getuid?.() === 0) return
      const claude = report.sources.find((source) => source.sourceId === 'claude-current-user')!
      expect(claude).toMatchObject({ rootExists: true, matchingFiles: 1, fileListingError: null })
      expect(claude.locations).toEqual([
        { label: 'Claude Desktop Cowork & local chat (default)', path: '~/.config/Claude/local-agent-mode-sessions', exists: true, transcripts: 1, unreadable: 0, sessionFolders: 2, transcriptFolders: 1 },
        { label: 'Claude Desktop Cowork & local chat (3p)', path: '~/.config/Claude-3p/local-agent-mode-sessions', exists: false, transcripts: 0, unreadable: 0, sessionFolders: 0, transcriptFolders: 0 },
        { label: 'Claude Code projects (CLI and Desktop Code tab)', path: '~/.claude/projects', exists: true, transcripts: 0, unreadable: 1, sessionFolders: null, transcriptFolders: null }
      ])
      const text = formatProblemReport({ summary: 'Claude shows zero', details: '' }, report)
      expect(text).toContain('Claude Desktop Cowork & local chat (default): ~/.config/Claude/local-agent-mode-sessions · 2 session folders · 1 with .claude/projects · 1 transcripts · 0 unreadable')
      expect(text).toContain('Claude Code projects (CLI and Desktop Code tab): ~/.claude/projects · 0 transcripts · 1 unreadable')
      expect(text).toContain('Claude Desktop Cowork & local chat (3p): ~/.config/Claude-3p/local-agent-mode-sessions · missing')
      expectNoLeaks(report, base)
      expectNoLeaks(text, base)
    } finally {
      chmodSync(projects, 0o755)
    }
  })
})
