import { afterEach, describe, expect, it } from 'vitest'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path, { join } from 'node:path'
import { TokenDatabase, verifyDatabaseBackup } from '../src/main/database'
import { codexHome, migrateCodexThreadKeys, scanCodex, threadKeyForFile, PARSER_VERSION, SOURCE_ID } from '../src/main/codex'
import { providerMigrations, sourceDefinitions } from '../src/main/providers/registry'
import { currentSources } from '../src/main/scan'
import { THREAD_A, THREAD_B, THREAD_C, THREAD_GONE, add, compacted, jsonl, message, meta, nullInfo, paginated, record, rolloutName, tokenCount, turnContext, usage, zero } from './support/codex-rollout'

const cleanup: Array<{ db?: TokenDatabase; directory: string }> = []
afterEach(() => { while (cleanup.length) { const item = cleanup.pop()!; item.db?.close(); rmSync(item.directory, { recursive: true, force: true }) } })

function setup(): { db: TokenDatabase; home: string; directory: string; write: (threadId: string, lines: Array<Record<string, unknown>>, folder?: string, stamp?: string) => string } {
  const directory = mkdtempSync(join(tmpdir(), 'tokenstats-codex-'))
  const home = join(directory, 'codex-home')
  const db = new TokenDatabase(join(directory, 'usage.sqlite'), sourceDefinitions, providerMigrations)
  cleanup.push({ db, directory })
  const write = (threadId: string, lines: Array<Record<string, unknown>>, folder = 'sessions/2026/09/01', stamp?: string): string => {
    const target = join(home, ...folder.split('/'))
    mkdirSync(target, { recursive: true })
    const file = join(target, rolloutName(threadId, stamp))
    writeFileSync(file, jsonl(lines))
    return file
  }
  return { db, home, directory, write }
}

const rows = (db: TokenDatabase): Array<{ event_id: string; session_id: string; total_tokens: number; occurred_at: string }> => db.db.prepare('SELECT event_id,session_id,total_tokens,occurred_at FROM usage_events WHERE source_id=? ORDER BY occurred_at,event_id').all(SOURCE_ID) as Array<{ event_id: string; session_id: string; total_tokens: number; occurred_at: string }>
const total = (db: TokenDatabase, sessionId?: string): number => Number(db.db.prepare(`SELECT coalesce(sum(total_tokens),0) FROM usage_events WHERE source_id=?${sessionId ? ' AND session_id=?' : ''}`).pluck().get(...(sessionId ? [SOURCE_ID, sessionId] : [SOURCE_ID])))

// A pre-record thread: three requests with one duplicate token_count.
const u1 = usage(100, 10, 40)
const u2 = usage(200, 20, 150, 5)
const u3 = usage(300, 30, 250)
const legacyThread = [meta(THREAD_A), turnContext('gpt-5.6-sol'), message('2026-09-01T10:00:00.000Z'), tokenCount('2026-09-01T10:00:01.000Z', u1, u1), tokenCount('2026-09-01T10:01:00.000Z', add(u1, u2), u2), tokenCount('2026-09-01T10:01:01.000Z', add(u1, u2), u2), tokenCount('2026-09-01T10:02:00.000Z', add(add(u1, u2), u3), u3)]

describe('Codex v4 parser', () => {
  it('keeps event ids stable across the paginated in-place rewrite and imports zero new rows', () => {
    const { db, home, write } = setup()
    const file = write(THREAD_A, legacyThread)
    expect(scanCodex(db, home)).toMatchObject({ files: 1, events: 3 })
    const before = rows(db)
    expect(before.map((row) => row.total_tokens)).toEqual([110, 220, 330])
    const { mtime } = statSync(file)
    writeFileSync(file, jsonl(paginated(legacyThread)))
    utimesSync(file, mtime, mtime)
    expect(scanCodex(db, home).events).toBe(0)
    expect(rows(db)).toEqual(before)
    const u4 = usage(400, 40)
    appendFileSync(file, jsonl([tokenCount('2026-09-01T10:03:00.000Z', add(add(add(u1, u2), u3), u4), u4, legacyThread.length)]))
    expect(scanCodex(db, home).events).toBe(1)
    expect(total(db)).toBe(110 + 220 + 330 + 440)
  })

  it('counts consecutive duplicate token_count events once and ignores info: null', () => {
    const { db, home, write } = setup()
    write(THREAD_A, [meta(THREAD_A), nullInfo('2026-09-01T09:59:00.000Z'), ...legacyThread.slice(1), tokenCount('2026-09-01T10:02:01.000Z', add(add(u1, u2), u3), u3), nullInfo('2026-09-01T10:02:02.000Z')])
    const result = scanCodex(db, home)
    expect(result).toMatchObject({ events: 3, warnings: [] })
    expect(total(db)).toBe(660)
  })

  it('skips the replayed prefix of a legacy user fork without a history start ordinal', () => {
    const { db, home, write } = setup()
    write(THREAD_A, legacyThread, 'sessions/2026/09/02')
    const own = usage(500, 50, 300)
    // The fork sorts before its parent and replays the parent's token_count pairs with new timestamps.
    write(THREAD_B, [meta(THREAD_B, { forkedFrom: THREAD_A }), turnContext('gpt-5.6-sol'), tokenCount('2026-09-03T08:00:00.000Z', u1, u1), tokenCount('2026-09-03T08:00:00.000Z', add(u1, u2), u2), tokenCount('2026-09-03T08:00:00.000Z', add(u1, u2), u2), tokenCount('2026-09-03T08:00:00.000Z', add(add(u1, u2), u3), u3), tokenCount('2026-09-03T09:00:00.000Z', add(add(add(u1, u2), u3), own), own)], 'sessions/2026/09/01')
    expect(scanCodex(db, home).events).toBe(4)
    expect(total(db, THREAD_A)).toBe(660)
    expect(total(db, THREAD_B)).toBe(550)
    expect(rows(db).filter((row) => row.session_id === THREAD_A).map((row) => row.occurred_at)).toEqual(['2026-09-01T10:00:01.000Z', '2026-09-01T10:01:00.000Z', '2026-09-01T10:02:00.000Z'])
  })

  it('keeps a fork lineage stable after an ancestor file disappears and the fork is re-read', () => {
    const { db, home, write } = setup()
    const own = usage(70, 7)
    const own2 = usage(90, 9)
    const parentLines = [meta(THREAD_B, { forkedFrom: THREAD_A }), tokenCount('2026-09-02T08:00:00.000Z', u1, u1), tokenCount('2026-09-02T09:00:00.000Z', add(u1, own), own)]
    write(THREAD_A, [meta(THREAD_A), tokenCount('2026-09-01T10:00:01.000Z', u1, u1)])
    const parent = write(THREAD_B, parentLines)
    const forkLines = [meta(THREAD_C, { forkedFrom: THREAD_B }), ...parentLines.slice(1), tokenCount('2026-09-03T09:00:00.000Z', add(add(u1, own), own2), own2)]
    const fork = write(THREAD_C, forkLines)
    scanCodex(db, home)
    const before = total(db)
    expect(before).toBe(110 + 77 + 99)
    rmSync(parent)
    writeFileSync(fork, jsonl(paginated(forkLines)))
    expect(scanCodex(db, home).events).toBe(0)
    expect(total(db)).toBe(before)
  })

  it('skips subagent fork history at or before subagent_history_start_ordinal', () => {
    const { db, home, write } = setup()
    const parent = paginated([meta(THREAD_A), record('2026-09-01T10:00:00.000Z', THREAD_A, 'resp-a1', u1, u1), tokenCount('2026-09-01T10:00:01.000Z', u1, u1)])
    write(THREAD_A, parent)
    const own = usage(70, 7)
    const base = u1
    write(THREAD_C, [
      meta(THREAD_C, { parent: THREAD_A, historyStart: 3, ordinal: 0 }),
      { ...parent[1], ordinal: 1 },
      { ...parent[2], ordinal: 2 },
      record('2026-09-01T11:00:00.000Z', THREAD_A, 'resp-copied-with-new-id', usage(9, 9), usage(9, 9), 3),
      turnContext('gpt-5.6-luna', 4),
      record('2026-09-01T11:00:05.000Z', THREAD_C, 'resp-c1', own, own, 5),
      tokenCount('2026-09-01T11:00:06.000Z', add(base, own), own, 6)
    ])
    expect(scanCodex(db, home).events).toBe(2)
    expect(total(db, THREAD_C)).toBe(77)
    expect(db.db.prepare('SELECT model FROM usage_events WHERE session_id=?').pluck().get(THREAD_C)).toBe('gpt-5.6-luna')
  })

  it('imports a record-only compaction request and ignores the same-total re-estimate after compacted', () => {
    const { db, home, write } = setup()
    const r1 = usage(1000, 100, 800)
    const compaction = usage(900, 90)
    const reestimate = usage(50, 0)
    write(THREAD_A, paginated([
      meta(THREAD_A),
      turnContext('gpt-6.1-sol'),
      record('2026-09-05T10:00:00.000Z', THREAD_A, 'resp-1', r1, r1),
      tokenCount('2026-09-05T10:00:01.000Z', r1, r1),
      record('2026-09-05T10:05:00.000Z', THREAD_A, 'resp-compact', compaction, add(r1, compaction)),
      compacted('2026-09-05T10:05:01.000Z'),
      tokenCount('2026-09-05T10:05:02.000Z', r1, reestimate)
    ]))
    expect(scanCodex(db, home).events).toBe(2)
    expect(total(db)).toBe(1100 + 990)
  })

  it('handles a mixed token_count-then-record file and a token_count-only file', () => {
    const { db, home, write } = setup()
    const r = usage(60, 6)
    write(THREAD_A, [...legacyThread, record('2026-09-03T10:00:00.000Z', THREAD_A, 'resp-late', r, add(add(add(u1, u2), u3), r)), tokenCount('2026-09-03T10:00:01.000Z', add(add(add(u1, u2), u3), r), r)])
    write(THREAD_B, [meta(THREAD_B), tokenCount('2026-09-02T10:00:00.000Z', u2, u2), tokenCount('2026-09-02T10:01:00.000Z', add(u2, u3), u3)])
    expect(scanCodex(db, home).events).toBe(6)
    expect(total(db, THREAD_A)).toBe(660 + 66)
    expect(total(db, THREAD_B)).toBe(550)
  })

  it('matches a record and its token_count across an incremental scan boundary', () => {
    const { db, home, write } = setup()
    const r = usage(60, 6)
    const file = write(THREAD_A, [meta(THREAD_A), record('2026-09-03T10:00:00.000Z', THREAD_A, 'resp-1', r, r)])
    expect(scanCodex(db, home).events).toBe(1)
    appendFileSync(file, jsonl([tokenCount('2026-09-03T10:00:01.000Z', r, r)]))
    expect(scanCodex(db, home).events).toBe(0)
    expect(total(db)).toBe(66)
  })

  it('treats a rollout moved to archived_sessions as the same thread', () => {
    const { db, home, write } = setup()
    const file = write(THREAD_A, legacyThread)
    expect(scanCodex(db, home).events).toBe(3)
    mkdirSync(join(home, 'archived_sessions'), { recursive: true })
    renameSync(file, join(home, 'archived_sessions', rolloutName(THREAD_A)))
    expect(scanCodex(db, home)).toMatchObject({ files: 1, events: 0 })
    expect(total(db)).toBe(660)
    write(THREAD_B, [meta(THREAD_B), tokenCount('2026-09-02T10:00:00.000Z', u2, u2)], 'archived_sessions')
    expect(scanCodex(db, home)).toMatchObject({ files: 2, events: 1 })
  })

  it('reads lines longer than 64 KB', () => {
    const { db, home, write } = setup()
    const wide = tokenCount('2026-09-01T10:00:01.000Z', u1, u1)
    ;(wide.payload as { rate_limits: Record<string, unknown> }).rate_limits.padding = 'x'.repeat(70_000)
    write(THREAD_A, [meta(THREAD_A), { type: 'response_item', timestamp: '2026-09-01T10:00:00.000Z', payload: { content: 'y'.repeat(140_000) } }, wide])
    expect(scanCodex(db, home).events).toBe(1)
    expect(total(db)).toBe(110)
  })

  it('discovers CODEX_HOME overrides, including Windows paths, and scans both rollout directories', () => {
    expect(codexHome('/home/user', {} as NodeJS.ProcessEnv)).toBe(join('/home/user', '.codex'))
    expect(codexHome('/home/user', { CODEX_HOME: 'relative/codex' } as NodeJS.ProcessEnv)).toBe(join('/home/user', '.codex'))
    expect(codexHome('C:\\Users\\user', { CODEX_HOME: 'D:\\tools\\codex' } as NodeJS.ProcessEnv, path.win32)).toBe('D:\\tools\\codex')
    expect(codexHome('C:\\Users\\user', { CODEX_HOME: 'codex' } as NodeJS.ProcessEnv, path.win32)).toBe('C:\\Users\\user\\.codex')
    expect(threadKeyForFile(`sessions\\2026\\09\\01\\${rolloutName(THREAD_A)}`)).toBe(THREAD_A)
    expect(threadKeyForFile('2026\\09\\01\\rollout-no-id.jsonl')).toBe(threadKeyForFile('2026/09/01/rollout-no-id.jsonl'))
    const { db, home, write } = setup()
    write(THREAD_A, legacyThread)
    write(THREAD_B, [meta(THREAD_B), tokenCount('2026-09-02T10:00:00.000Z', u2, u2)], 'archived_sessions/2026/09/02')
    const [source] = currentSources('/nonexistent-home', { CODEX_HOME: home } as NodeJS.ProcessEnv)
    expect(source.root).toBe(home)
    expect(source.scan(db, source.root)).toMatchObject({ files: 2, events: 4 })
  })

  it('migrates a drifted v3 database: backup first, rebuild threads on disk, keep threads without files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tokenstats-codex-migration-'))
    cleanup.push({ directory })
    const home = join(directory, 'codex-home')
    const databaseFile = join(directory, 'usage.sqlite')
    const legacy = new TokenDatabase(databaseFile, sourceDefinitions, [])
    const insert = legacy.db.prepare('INSERT INTO usage_events (event_id,source_id,session_id,occurred_at,input_tokens,output_tokens,cached_input_tokens,cache_write_input_tokens,reasoning_output_tokens,total_tokens,relative_file,byte_offset,parser_version,inserted_at,model,included) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)')
    const v3 = (id: string, threadId: string, occurredAt: string, value: typeof u1, offset: number, insertedAt = '2026-09-01T12:00:00.000Z'): void => { const relativeFile = `2026/09/01/${rolloutName(threadId)}`; insert.run(id, SOURCE_ID, relativeFile.replace(/^.*rollout-/, '').replace(/\.jsonl$/, ''), occurredAt, value.input_tokens, value.output_tokens, value.cached_input_tokens, value.cache_write_input_tokens, value.reasoning_output_tokens, value.total_tokens, relativeFile, offset, 'codex-jsonl-v3', insertedAt, 'gpt-5.6-sol') }
    // Thread A: the original rows (true timestamps), a stale-ID duplicate re-imported after the rewrite, and a row no longer in the file.
    v3('a-original-1', THREAD_A, '2026-08-31T10:00:01.000Z', u1, 10)
    v3('a-original-2', THREAD_A, '2026-08-31T10:01:00.000Z', u2, 20)
    v3('a-original-3', THREAD_A, '2026-08-31T10:02:00.000Z', u3, 30)
    v3('a-stale-duplicate', THREAD_A, '2026-09-02T00:00:00.000Z', u3, 900, '2026-09-02T12:00:00.000Z')
    v3('a-gone', THREAD_A, '2026-08-30T00:00:00.000Z', usage(5, 5), 5)
    // Thread B: a legacy fork with replayed parent usage.
    v3('b-replay', THREAD_B, '2026-09-03T08:00:00.000Z', u1, 10)
    // A thread whose file is gone everywhere.
    v3('gone-thread', THREAD_GONE, '2026-07-01T00:00:00.000Z', usage(7, 7), 10)
    legacy.db.prepare('INSERT INTO source_cursors VALUES(?,?,?)').run(SOURCE_ID, `2026/09/01/${rolloutName(THREAD_A)}`, 42)
    legacy.db.prepare('INSERT INTO sources(id,kind,status,parser_version) VALUES(?,?,?,?)').run(SOURCE_ID, 'codex', 'healthy', 'codex-jsonl-v3')
    const countsBefore = legacy.getDataCounts()
    legacy.close()
    const writeRollout = (threadId: string, lines: Array<Record<string, unknown>>): void => { const folder = join(home, 'sessions', '2026', '09', '01'); mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, rolloutName(threadId)), jsonl(lines)) }
    // The rewrite collapsed thread A's timestamps; the v3 rows still hold the true ones.
    writeRollout(THREAD_A, paginated(legacyThread.map((line) => 'timestamp' in line && (line.type === 'event_msg') ? { ...line, timestamp: '2026-09-05T00:00:00.000Z' } : line)))
    const own = usage(500, 50)
    writeRollout(THREAD_B, [meta(THREAD_B, { forkedFrom: THREAD_A }), tokenCount('2026-09-03T08:00:00.000Z', u1, u1), tokenCount('2026-09-03T09:00:00.000Z', add(u1, own), own)])

    const db = new TokenDatabase(databaseFile, sourceDefinitions, providerMigrations)
    cleanup.push({ db, directory: join(directory, 'unused') })
    const backups = readdirSync(join(directory, 'backups'))
    const backup = backups.find((name) => name.endsWith('.sqlite'))!
    expect(backup).toMatch(/^tokenstats-migration-codex-thread-keys-1-/)
    expect(verifyDatabaseBackup(join(directory, 'backups', backup), countsBefore)).toBe(true)
    expect(JSON.parse(readFileSync(join(directory, 'backups', `${backup}.json`), 'utf8'))).toMatchObject({ reason: 'provider-migration', migration: 'codex-thread-keys@1', dataCounts: countsBefore })
    expect(db.db.prepare('SELECT DISTINCT session_id FROM usage_events ORDER BY 1').pluck().all()).toEqual([THREAD_A, THREAD_B, THREAD_GONE])
    expect(db.getCursor(SOURCE_ID, `2026/09/01/${rolloutName(THREAD_A)}`)).toBe(0)

    db.beginScan(SOURCE_ID, 'codex', PARSER_VERSION)
    scanCodex(db, home)
    expect(rows(db).map((row) => [row.session_id, row.total_tokens, row.occurred_at])).toEqual([
      [THREAD_GONE, 14, '2026-07-01T00:00:00.000Z'],
      [THREAD_A, 110, '2026-08-31T10:00:01.000Z'],
      [THREAD_A, 220, '2026-08-31T10:01:00.000Z'],
      [THREAD_A, 330, '2026-08-31T10:02:00.000Z'],
      [THREAD_B, 550, '2026-09-03T09:00:00.000Z']
    ])
    expect(db.db.prepare('SELECT count(*) FROM usage_events WHERE parser_version<>? AND session_id<>?').pluck().get(PARSER_VERSION, THREAD_GONE)).toBe(0)
    const after = rows(db)
    db.close()
    cleanup.pop()

    const reopened = new TokenDatabase(databaseFile, sourceDefinitions, providerMigrations)
    cleanup.push({ db: reopened, directory: join(directory, 'unused') })
    expect(readdirSync(join(directory, 'backups'))).toEqual(backups)
    migrateCodexThreadKeys(reopened.db)
    reopened.beginScan(SOURCE_ID, 'codex', PARSER_VERSION)
    expect(scanCodex(reopened, home).events).toBe(0)
    expect(rows(reopened)).toEqual(after)
  })

  it('leaves the migration pending and Codex unscanned when the backup cannot be written', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tokenstats-codex-backup-'))
    cleanup.push({ directory })
    const databaseFile = join(directory, 'usage.sqlite')
    const legacy = new TokenDatabase(databaseFile, sourceDefinitions, [])
    legacy.db.prepare('INSERT INTO usage_events (event_id,source_id,session_id,occurred_at,total_tokens,relative_file,byte_offset,parser_version,inserted_at) VALUES(?,?,?,?,?,?,?,?,?)').run('legacy', SOURCE_ID, 'old', '2026-08-01T00:00:00.000Z', 5, `2026/08/01/${rolloutName(THREAD_A)}`, 0, 'codex-jsonl-v3', '2026-08-01T00:00:00.000Z')
    legacy.close()
    writeFileSync(join(directory, 'backups'), 'not a directory')
    const db = new TokenDatabase(databaseFile, sourceDefinitions, providerMigrations)
    expect(db.providerMigrationPending('codex-thread-keys', 1)).toBe(true)
    const home = join(directory, 'codex-home')
    mkdirSync(join(home, 'sessions'), { recursive: true })
    writeFileSync(join(home, 'sessions', rolloutName(THREAD_A)), jsonl(legacyThread))
    expect(scanCodex(db, home)).toMatchObject({ events: 0, status: 'error' })
    expect(db.db.prepare('SELECT relative_file FROM usage_events').pluck().all()).toEqual([`2026/08/01/${rolloutName(THREAD_A)}`])
    db.close()
    rmSync(join(directory, 'backups'))
    const retried = new TokenDatabase(databaseFile, sourceDefinitions, providerMigrations)
    cleanup.push({ db: retried, directory: join(directory, 'unused') })
    expect(retried.providerMigrationPending('codex-thread-keys', 1)).toBe(false)
    retried.beginScan(SOURCE_ID, 'codex', PARSER_VERSION)
    expect(scanCodex(retried, home).events).toBe(3)
    expect(total(retried)).toBe(660)
  })

  it('creates no migration backup for a database without legacy Codex rows', () => {
    const { directory } = setup()
    expect(existsSync(join(directory, 'backups'))).toBe(false)
  })
})
