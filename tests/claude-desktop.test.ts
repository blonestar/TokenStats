import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeDesktopRoots, claudeDesktopUserDataDirs, opaqueClaudeFileId, scanClaude, scanClaudeRoots } from '../src/main/claude'
import { TokenDatabase } from '../src/main/database'
import { currentSources, providerMigrations, sourceDefinitions } from '../src/main/providers/registry'

const transcript = readFileSync(join(__dirname, 'fixtures', 'claude-desktop.jsonl'), 'utf8')
const cleanup: Array<{ db: TokenDatabase; directory: string }> = []
afterEach(() => { while (cleanup.length) { const item = cleanup.pop()!; item.db.close(); rmSync(item.directory, { recursive: true, force: true }) } })

function setup(): { db: TokenDatabase; directory: string } {
  const directory = mkdtempSync(join(tmpdir(), 'tokenstats-claude-desktop-'))
  const db = new TokenDatabase(join(directory, 'usage.sqlite'), sourceDefinitions, providerMigrations)
  cleanup.push({ db, directory })
  return { db, directory }
}
function write(file: string, content: string): void { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, content) }
const eventCount = (db: TokenDatabase): unknown => db.db.prepare('SELECT count(*) FROM usage_events').pluck().get()
const tokenTotal = (db: TokenDatabase): unknown => db.db.prepare('SELECT sum(total_tokens) FROM usage_events').pluck().get()

// Anonymized Claude Desktop layout: <userData>/local-agent-mode-sessions/<account>/<org>/<local_session>/.claude/projects/<slug>/<cli session>.jsonl
const cowork = ['local-agent-mode-sessions', 'account-a', 'org-a', 'local_session-a', '.claude', 'projects', '-sessions-session-a', 'desktop-cli-session-a.jsonl']
const localChat = ['local-agent-mode-sessions', 'account-a', 'org-a', 'local_session-b', '.claude', 'projects', '-sessions-session-b', 'desktop-cli-session-b.jsonl']
// Code-tab session metadata lives here, but its transcripts are written to the regular CLI projects root.
const codeTabMetadata = ['claude-code-sessions', 'account-a', 'org-a', 'local_session-c', '.claude', 'projects', '-home-user-repo', 'metadata-only.jsonl']
const canDenyAccess = typeof process.getuid === 'function' && process.getuid() !== 0

describe('Claude Desktop discovery', () => {
  it('resolves the Desktop userData folders per OS and honors CLAUDE_USER_DATA_DIR', () => {
    expect(claudeDesktopUserDataDirs({ home: '/home/user', env: {}, platform: 'linux' })).toEqual([{ variant: 'default', path: '/home/user/.config/Claude' }, { variant: '3p', path: '/home/user/.config/Claude-3p' }])
    expect(claudeDesktopUserDataDirs({ home: '/home/user', env: { XDG_CONFIG_HOME: '/xdg' }, platform: 'linux' })[0].path).toBe('/xdg/Claude')
    expect(claudeDesktopUserDataDirs({ home: '/home/user', env: { XDG_CONFIG_HOME: 'relative' }, platform: 'linux' })[0].path).toBe('/home/user/.config/Claude')
    expect(claudeDesktopUserDataDirs({ home: '/Users/user', env: {}, platform: 'darwin' })).toEqual([{ variant: 'default', path: '/Users/user/Library/Application Support/Claude' }, { variant: '3p', path: '/Users/user/Library/Application Support/Claude-3p' }])
    expect(claudeDesktopUserDataDirs({ home: 'C:\\Users\\user', env: { APPDATA: 'C:\\Users\\user\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local' }, platform: 'win32' })).toEqual([{ variant: 'default', path: 'C:\\Users\\user\\AppData\\Roaming\\Claude' }, { variant: '3p', path: 'C:\\Users\\user\\AppData\\Local\\Claude-3p' }])
    expect(claudeDesktopUserDataDirs({ home: 'C:\\Users\\user', env: {}, platform: 'win32' })[0].path).toBe('C:\\Users\\user\\AppData\\Roaming\\Claude')
    expect(claudeDesktopUserDataDirs({ home: '/home/user', env: { CLAUDE_USER_DATA_DIR: '/custom/claude' }, platform: 'linux' })).toEqual([{ variant: 'custom', path: '/custom/claude' }])
    expect(claudeDesktopRoots({ home: '/home/user', env: {}, platform: 'linux' }).map(({ key, path }) => ({ key, path }))).toEqual([
      { key: 'desktop-default/local-agent-mode-sessions', path: '/home/user/.config/Claude/local-agent-mode-sessions' },
      { key: 'desktop-3p/local-agent-mode-sessions', path: '/home/user/.config/Claude-3p/local-agent-mode-sessions' }
    ])
    expect(claudeDesktopRoots({ home: 'C:\\Users\\user', env: {}, platform: 'win32' }).map(({ path }) => path)).toEqual(['C:\\Users\\user\\AppData\\Roaming\\Claude\\local-agent-mode-sessions', 'C:\\Users\\user\\AppData\\Local\\Claude-3p\\local-agent-mode-sessions'])
  })

  it('keeps the CLI file ID unchanged and separates Desktop roots', () => {
    expect(opaqueClaudeFileId('slug/session.jsonl')).toBe(opaqueClaudeFileId('slug/session.jsonl', ''))
    const ids = new Set(['', 'desktop-default/local-agent-mode-sessions', 'desktop-3p/local-agent-mode-sessions', 'desktop-custom/local-agent-mode-sessions'].map((key) => opaqueClaudeFileId('slug/session.jsonl', key)))
    expect(ids.size).toBe(4)
  })

  it('imports Cowork and local chat transcripts through the registry under CLAUDE_CONFIG_DIR and CLAUDE_USER_DATA_DIR', () => {
    const { db, directory } = setup()
    const userData = join(directory, 'Claude')
    write(join(userData, ...cowork), transcript)
    write(join(userData, ...localChat), transcript.replaceAll('desktop-cli-session-a', 'desktop-cli-session-b'))
    write(join(userData, ...codeTabMetadata), transcript.replaceAll('desktop-cli-session-a', 'code-tab-metadata'))
    write(join(directory, 'config', 'projects', 'slug', 'cli.jsonl'), transcript.replaceAll('desktop-cli-session-a', 'cli-session-c'))
    const [source] = currentSources(join(directory, 'home'), { CLAUDE_CONFIG_DIR: join(directory, 'config'), CLAUDE_USER_DATA_DIR: userData }, process.platform).filter((item) => item.providerId === 'claude')
    expect(source.root).toBe(join(directory, 'config', 'projects'))
    expect(source.scan(db, source.root)).toMatchObject({ files: 3, events: 6 })
    expect(source.scan(db, source.root)).toMatchObject({ files: 3, events: 0 })
    expect(db.db.prepare('SELECT session_id,count(*) count FROM usage_events GROUP BY session_id ORDER BY session_id').all()).toEqual([{ session_id: 'cli-session-c', count: 2 }, { session_id: 'desktop-cli-session-a', count: 2 }, { session_id: 'desktop-cli-session-b', count: 2 }])
    expect(db.db.prepare('SELECT input_tokens,cached_input_tokens,cache_write_input_tokens,cache_write_one_hour_input_tokens,output_tokens FROM usage_events WHERE session_id=? ORDER BY occurred_at LIMIT 1').get('desktop-cli-session-a')).toEqual({ input_tokens: 130, cached_input_tokens: 100, cache_write_input_tokens: 20, cache_write_one_hour_input_tokens: 20, output_tokens: 4 })
    const serialized = JSON.stringify(['usage_events', 'source_cursors', 'scan_runs', 'sources'].flatMap((table) => db.db.prepare(`SELECT * FROM ${table}`).all()))
    for (const secret of ['SENTINEL', 'local_session', 'account-a', 'org-a', '-home-user-repo', directory]) expect(serialized).not.toContain(secret)
  })

  it('counts a session present in both the CLI and the Desktop roots once', () => {
    const { db, directory } = setup()
    const cli = join(directory, 'claude', 'projects')
    const desktop = join(directory, 'Claude', 'local-agent-mode-sessions')
    write(join(cli, '-sessions-session-a', 'desktop-cli-session-a.jsonl'), transcript)
    expect(scanClaude(db, cli).events).toBe(2)
    write(join(desktop, ...cowork.slice(1)), transcript)
    const roots = [{ key: 'desktop-default/local-agent-mode-sessions', path: desktop, layout: 'desktop' as const }, { key: '', path: cli, layout: 'projects' as const }]
    expect(scanClaudeRoots(db, roots)).toMatchObject({ files: 2, events: 0 })
    expect(eventCount(db)).toBe(2)
    expect(tokenTotal(db)).toBe(10 + 4 + 100 + 20 + 5 + 7 + 120)
    expect(db.db.prepare('SELECT count(*) FROM source_cursors WHERE source_id=?').pluck().get('claude-current-user')).toBe(2)
    expect(scanClaudeRoots(db, roots).events).toBe(0)
    expect(eventCount(db)).toBe(2)
  })

  it('reads only .claude/projects transcripts, skips symlinks, and tolerates missing roots', () => {
    const { db, directory } = setup()
    const root = join(directory, 'Claude', 'local-agent-mode-sessions')
    write(join(root, ...cowork.slice(1)), transcript)
    write(join(root, 'account-a', 'org-a', 'local_session-a', 'outputs', 'notes.jsonl'), transcript.replaceAll('desktop-cli-session-a', 'not-a-transcript'))
    write(join(root, 'account-a', 'org-a', 'local_session-a', '.claude', 'todos', 'list.jsonl'), transcript.replaceAll('desktop-cli-session-a', 'not-a-transcript'))
    write(join(directory, 'elsewhere', '.claude', 'projects', 'slug', 'linked.jsonl'), transcript.replaceAll('desktop-cli-session-a', 'linked-session'))
    symlinkSync(join(directory, 'elsewhere'), join(root, 'account-a', 'org-a', 'local_linked'))
    const roots = [{ key: 'desktop-default/local-agent-mode-sessions', path: root, layout: 'desktop' as const }, { key: 'desktop-3p/local-agent-mode-sessions', path: join(directory, 'Claude-3p', 'local-agent-mode-sessions'), layout: 'desktop' as const }, { key: '', path: join(directory, 'missing', 'projects'), layout: 'projects' as const }]
    expect(scanClaudeRoots(db, roots)).toMatchObject({ files: 1, events: 2, warnings: [] })
    expect(db.db.prepare('SELECT DISTINCT session_id FROM usage_events').pluck().all()).toEqual(['desktop-cli-session-a'])
  })

  it.skipIf(!canDenyAccess)('skips unreadable CLI and Desktop entries, imports the readable ones, and reports one warning', () => {
    const { db, directory } = setup()
    const cli = join(directory, 'claude', 'projects')
    const desktop = join(directory, 'Claude', 'local-agent-mode-sessions')
    write(join(cli, 'readable', 'cli.jsonl'), transcript.replaceAll('desktop-cli-session-a', 'cli-readable'))
    write(join(cli, 'root-owned', 'cli.jsonl'), transcript.replaceAll('desktop-cli-session-a', 'cli-hidden'))
    write(join(cli, 'readable', 'unreadable-file.jsonl'), transcript.replaceAll('desktop-cli-session-a', 'cli-hidden-file'))
    write(join(desktop, ...cowork.slice(1)), transcript)
    write(join(desktop, 'account-a', 'org-b', 'local_session-z', '.claude', 'projects', 'slug', 'x.jsonl'), transcript.replaceAll('desktop-cli-session-a', 'desktop-hidden'))
    const denied = [join(cli, 'root-owned'), join(cli, 'readable', 'unreadable-file.jsonl'), join(desktop, 'account-a', 'org-b')]
    for (const path of denied) chmodSync(path, 0)
    try {
      const result = scanClaudeRoots(db, [{ key: 'desktop-default/local-agent-mode-sessions', path: desktop, layout: 'desktop' }, { key: '', path: cli, layout: 'projects' }])
      expect(result).toMatchObject({ files: 2, events: 4, warnings: [{ message: 'Skipped Claude folders or files that could not be read (permission denied).', count: 3 }] })
      expect(db.db.prepare('SELECT DISTINCT session_id FROM usage_events ORDER BY session_id').pluck().all()).toEqual(['cli-readable', 'desktop-cli-session-a'])
      expect(JSON.stringify(result.warnings)).not.toContain(directory)
    } finally {
      for (const path of denied) chmodSync(path, 0o700)
    }
  })
})
