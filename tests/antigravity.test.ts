import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { antigravityDetails, scanAntigravity } from '../src/main/antigravity'
import { TokenDatabase } from '../src/main/database'
import { providerMigrations, sourceDefinitions } from '../src/main/providers/registry'
import { encode, writeConversation } from './support/antigravity-db'

const CONVERSATION = '3b3a377a-8166-4aa4-8a9d-50b7bb4d3aa1'
const cleanup: Array<{ db: TokenDatabase; directory: string }> = []
afterEach(() => { for (const item of cleanup.splice(0)) { item.db.close(); rmSync(item.directory, { recursive: true, force: true }) } })

function setup(): { db: TokenDatabase; root: string; file: string } {
  const directory = mkdtempSync(join(tmpdir(), 'tokenstats-antigravity-'))
  const root = join(directory, 'conversations')
  mkdirSync(root)
  const db = new TokenDatabase(join(directory, 'usage.sqlite'), sourceDefinitions, providerMigrations)
  cleanup.push({ db, directory })
  return { db, root, file: join(root, `${CONVERSATION}.db`) }
}

const rows = (db: TokenDatabase) => db.db.prepare('SELECT session_id session,model,input_tokens input,cached_input_tokens read,cache_write_input_tokens write,output_tokens output,reasoning_output_tokens reasoning,total_tokens total,occurred_at occurredAt FROM usage_events ORDER BY occurred_at').all()
const bump = (file: string, seconds: number): void => utimesSync(file, seconds, seconds)

describe('Antigravity CLI conversations', () => {
  it('imports each model request with input including cache reads and writes, and thinking as reasoning output', () => {
    const { db, root, file } = setup()
    writeConversation(file, [
      { at: '2026-08-11T11:58:23.014Z', model: 'gemini-3.6-flash', input: 17545, output: 157, thinking: 148, responseId: 'response-a' },
      { at: '2026-08-11T11:58:36.015Z', model: 'gemini-3.6-flash', input: 5566, cacheRead: 12208, cacheWrite: 40, output: 679, thinking: 539, responseId: 'response-b' }
    ])

    expect(scanAntigravity(db, root)).toEqual({ files: 1, events: 2, warnings: [], status: 'healthy' })
    expect(rows(db)).toEqual([
      { session: CONVERSATION, model: 'gemini-3.6-flash', input: 17545, read: 0, write: 0, output: 157, reasoning: 148, total: 17702, occurredAt: '2026-08-11T11:58:23.014Z' },
      { session: CONVERSATION, model: 'gemini-3.6-flash', input: 17814, read: 12208, write: 40, output: 679, reasoning: 539, total: 18493, occurredAt: '2026-08-11T11:58:36.015Z' }
    ])
    expect(scanAntigravity(db, root).events).toBe(0)
    expect(rows(db)).toHaveLength(2)
  })

  it('stores no conversation content', () => {
    const { db, root, file } = setup()
    writeConversation(file, [{ at: '2026-08-11T11:58:23Z', model: 'gemini-3.6-flash', input: 10, output: 5, responseId: 'response-a' }])
    scanAntigravity(db, root)
    expect(JSON.stringify(db.db.prepare('SELECT * FROM usage_events').all())).not.toMatch(/CONTENT|Display Name|execution-id/)
  })

  it('rereads a changed conversation and keeps only its current requests', () => {
    const { db, root, file } = setup()
    writeConversation(file, [
      { at: '2026-08-11T10:00:00Z', model: 'gemini-3.6-flash', input: 100, output: 10, responseId: 'kept' },
      { at: '2026-08-11T10:01:00Z', model: 'gemini-3.6-flash', input: 200, output: 20, responseId: 'removed' }
    ])
    bump(file, 1_000)
    scanAntigravity(db, root)
    writeConversation(file, [
      { at: '2026-08-11T10:00:00Z', model: 'gemini-3.6-flash', input: 100, output: 10, responseId: 'kept' },
      { at: '2026-08-11T10:02:00Z', model: 'gemini-3.6-flash', input: 300, output: 30, responseId: 'added' }
    ])
    bump(file, 2_000)

    expect(scanAntigravity(db, root).events).toBe(1)
    expect(rows(db).map((row) => (row as { input: number }).input)).toEqual([100, 300])
  })

  it('skips malformed records with a warning and imports the rest', () => {
    const { db, root, file } = setup()
    writeConversation(file, [
      Uint8Array.from([0x0a, 0x7f, 0x01]),
      encode({ 1: { 19: 'gemini-3.6-flash' } }),
      { at: '2026-08-11T10:00:00Z', input: 100, output: 10 }
    ])

    const result = scanAntigravity(db, root)
    expect(result.events).toBe(1)
    expect(result.warnings).toEqual([{ message: 'Skipped malformed Antigravity usage record.', count: 1 }])
    expect(rows(db)).toMatchObject([{ model: 'Unknown', input: 100, output: 10 }])
  })

  it('reports a missing folder as not found and ignores files that are not conversation databases', () => {
    const { db, root } = setup()
    expect(scanAntigravity(db, join(root, 'missing'))).toEqual({ files: 0, events: 0, warnings: [], status: 'not found' })
    writeFileSync(join(root, 'notes.db'), 'not a conversation')
    writeFileSync(join(root, `${CONVERSATION}.db-wal`), '')
    expect(scanAntigravity(db, root).status).toBe('not found')
  })

  it('skips a conversation database it cannot open and reports it once', () => {
    const { db, root, file } = setup()
    writeFileSync(file, 'not a sqlite database at all, just text that is long enough to be checked')
    const result = scanAntigravity(db, root)
    expect(result).toMatchObject({ files: 1, events: 0, status: 'healthy' })
    expect(result.warnings).toEqual([{ message: 'Skipped 1 unreadable Antigravity conversation database.', count: 1 }])
  })
})

describe('Antigravity problem-report details', () => {
  it('counts databases, requests, skipped rows, usage fields, models, and tokens without IDs or content', () => {
    const { root, file } = setup()
    writeConversation(file, [
      { at: '2026-08-11T10:00:00Z', model: 'gemini-3.6-flash', input: 100, cacheRead: 50, output: 10, thinking: 4, responseId: 'response-a' },
      { at: '2026-08-11T10:01:00Z', model: 'gemini-3.6-flash', input: 200, output: 20 },
      encode({ 1: { 4: { 2: 5 } } }),
      Uint8Array.from([0x0a, 0x7f, 0x01])
    ])
    writeFileSync(join(root, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.db'), 'not a sqlite database at all, just text that is long enough to be checked')
    mkdirSync(join(root, '..', 'log'))
    writeFileSync(join(root, '..', 'log', 'cli-20261209_091938.log'), 'I1209 server.go] Language server version: 1.5.27\nUSER PROMPT CONTENT\n')

    const details = Object.fromEntries(antigravityDetails(root).map(({ label, value }) => [label, value]))
    expect(details).toEqual({
      'agy version (from log)': '1.5.27',
      'conversation databases': '2 found · 1 read · 0 with pending WAL',
      'unreadable databases': 'SQLITE_NOTADB ×1',
      'gen_metadata rows': '4 · 2 requests with usage · 1 without response ID',
      'skipped rows': 'malformed ×1, no request time ×1',
      'usage field sets': '1,2,3,5,6,8,9,10,11 ×1, 1,2,3,6,8,9,10 ×1, 2 ×1',
      models: 'gemini-3.6-flash ×2',
      'tokens in files': 'input 350 (cache read 50) · output 30 (reasoning 4)',
      'newest request': '2026-08-11T10:01:00.000Z'
    })
    expect(JSON.stringify(details)).not.toMatch(/CONTENT|response-a|3b3a377a|aaaaaaaa/)
  })

  it('reports an unknown version when there is no log', () => {
    const { root } = setup()
    expect(antigravityDetails(root)[0]).toEqual({ label: 'agy version (from log)', value: 'unknown' })
  })
})
