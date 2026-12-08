import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanCopilot } from '../src/main/copilot'
import { TokenDatabase } from '../src/main/database'
import { providerMigrations, sourceDefinitions } from '../src/main/providers/registry'

const cleanup: Array<{ db: TokenDatabase; directory: string }> = []
afterEach(() => { while (cleanup.length) { const item = cleanup.pop()!; item.db.close(); rmSync(item.directory, { recursive: true, force: true }) } })

function setup(): { db: TokenDatabase; root: string; file: string; storeFile: string } {
  const directory = mkdtempSync(join(tmpdir(), 'tokenstats-copilot-'))
  const root = join(directory, 'session-state')
  mkdirSync(join(root, 'session-a'), { recursive: true })
  const db = new TokenDatabase(join(directory, 'usage.sqlite'), sourceDefinitions, providerMigrations)
  cleanup.push({ db, directory })
  return { db, root, file: join(root, 'session-a', 'events.jsonl'), storeFile: join(directory, 'session-store.db') }
}

const lines = (...records: object[]): string => records.map((record) => JSON.stringify(record)).join('\n') + '\n'
type Tokens = { input: number; output: number; read?: number; write?: number; reasoning?: number }
const usage = ({ input, output, read = 0, write = 0, reasoning = 0 }: Tokens) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write, reasoningTokens: reasoning })
const usageRecord = (id: string, time: string, tokens: Tokens, extra: object = {}) => ({
  type: 'session.usage_record', id: `event-${id}`, timestamp: time,
  data: { usage: { model: 'claude-opus-5.5', ...usage(tokens), cost: 15, reasoningSummary: 'COPILOT-REASONING-SENTINEL', accounting: { sourceSessionId: 'session-a', sequence: 1, usageId: `msg-${id}` }, ...extra } }
})
const shutdown = (time: string, tokens: Tokens, model = 'claude-opus-5.5') => ({ type: 'session.shutdown', id: `shutdown-${time}`, timestamp: time, data: { modelMetrics: { [model]: { requests: { count: 1 }, usage: usage(tokens) } } } })
const message = (id: string, time: string, output: number | undefined, model = 'claude-sonnet-5') => ({ type: 'assistant.message', id, timestamp: time, data: { model, content: 'COPILOT-CONTENT-SENTINEL', ...(output === undefined ? {} : { outputTokens: output }) } })
const rows = (db: TokenDatabase) => db.db.prepare('SELECT model,input_tokens input,output_tokens output,cached_input_tokens read,cache_write_input_tokens write,reasoning_output_tokens reasoning,total_tokens total,occurred_at occurredAt FROM usage_events ORDER BY occurred_at,model').all()
const totals = (db: TokenDatabase) => db.db.prepare('SELECT sum(input_tokens) input,sum(output_tokens) output,sum(cached_input_tokens) read,sum(cache_write_input_tokens) write,count(*) events FROM usage_events WHERE included=1').get()

function createStore(file: string, entries: Array<{ session: string; model: string; input: number; output: number; read?: number; write?: number; at?: string }>): void {
  const store = new Database(file)
  store.exec('CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn_index INTEGER, model TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER, token_details_json TEXT, created_at TEXT DEFAULT (datetime(\'now\')))')
  const insert = store.prepare('INSERT INTO assistant_usage_events(session_id,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,token_details_json,created_at) VALUES(?,?,?,?,?,?,0,?,?)')
  for (const entry of entries) insert.run(entry.session, entry.model, entry.input, entry.output, entry.read ?? 0, entry.write ?? 0, 'STORE-CONTENT-SENTINEL', entry.at ?? '2026-08-02 09:00:00')
  store.close()
}

describe('Copilot session usage', () => {
  it('imports per-request usage records while a session is active and keeps them idempotent', () => {
    const { db, root, file } = setup()
    writeFileSync(file, lines(message('m1', '2026-08-02T09:00:01Z', undefined, 'claude-opus-5.5'), usageRecord('a', '2026-08-02T09:00:00Z', { input: 100, output: 10, read: 60, write: 30, reasoning: 4 }), usageRecord('b', '2026-08-02T10:00:00Z', { input: 200, output: 20, read: 150 })))
    expect(scanCopilot(db, root)).toMatchObject({ files: 1, events: 2, status: 'healthy' })
    expect(rows(db)).toEqual([
      { model: 'claude-opus-5.5', input: 100, output: 10, read: 60, write: 30, reasoning: 4, total: 110, occurredAt: '2026-08-02T09:00:00.000Z' },
      { model: 'claude-opus-5.5', input: 200, output: 20, read: 150, write: 0, reasoning: 0, total: 220, occurredAt: '2026-08-02T10:00:00.000Z' }
    ])
    expect(scanCopilot(db, root).events).toBe(0)
    const serialized = JSON.stringify(db.db.prepare('SELECT * FROM usage_events').all())
    expect(serialized).not.toContain('SENTINEL')
    expect(serialized).not.toContain('msg-a')
  })

  it('keeps per-request rows when the shutdown snapshot reports the same totals', () => {
    const { db, root, file } = setup()
    writeFileSync(file, lines(usageRecord('a', '2026-08-02T09:00:00Z', { input: 100, output: 10 }), usageRecord('b', '2026-08-02T09:05:00Z', { input: 50, output: 5 }), shutdown('2026-08-02T09:10:00Z', { input: 150, output: 15 })))
    expect(scanCopilot(db, root).events).toBe(2)
    expect(totals(db)).toEqual({ input: 150, output: 15, read: 0, write: 0, events: 2 })
  })

  it('replaces output-only rows with per-request rows when a newer CLI appends them', () => {
    const { db, root, file } = setup()
    writeFileSync(file, lines(message('m1', '2026-08-02T09:00:00Z', 7)))
    expect(scanCopilot(db, root)).toMatchObject({ events: 1, status: 'session-state fallback' })
    appendFileSync(file, lines(usageRecord('a', '2026-08-02T09:01:00Z', { input: 80, output: 9 })))
    expect(scanCopilot(db, root).status).toBe('healthy')
    expect(rows(db)).toEqual([{ model: 'claude-opus-5.5', input: 80, output: 9, read: 0, write: 0, reasoning: 0, total: 89, occurredAt: '2026-08-02T09:01:00.000Z' }])
  })

  it('keeps an older snapshot when a resumed session adds output-only messages', () => {
    const { db, root, file } = setup()
    writeFileSync(file, lines(shutdown('2026-08-02T09:00:00Z', { input: 40, output: 8, read: 10 }, 'claude-sonnet-5'), { type: 'session.resume', id: 'resume', timestamp: '2026-08-02T09:30:00Z', data: {} }, message('m1', '2026-08-02T09:31:00Z', 5), message('m2', '2026-08-02T09:32:00Z', 3, 'gpt-5.6')))
    expect(scanCopilot(db, root).status).toBe('session-state fallback')
    expect(rows(db)).toEqual([
      { model: 'claude-sonnet-5', input: 40, output: 13, read: 10, write: 0, reasoning: 0, total: 53, occurredAt: '2026-08-02T09:31:00.000Z' },
      { model: 'gpt-5.6', input: null, output: 3, read: null, write: null, reasoning: null, total: 3, occurredAt: '2026-08-02T09:32:00.000Z' }
    ])
  })

  it('reads token-bearing checkpoints and ignores checkpoints without token data', () => {
    const { db, root, file } = setup()
    const checkpoint = { type: 'session.usage_checkpoint', id: 'checkpoint', timestamp: '2026-08-02T09:00:00Z', data: { totalPremiumRequests: 1, accountingSnapshot: { modelMetrics: { 'gpt-5.6': { usage: usage({ input: 30, output: 6 }) } } } } }
    const empty = { type: 'session.usage_checkpoint', id: 'checkpoint-old', timestamp: '2026-08-02T09:01:00Z', data: { totalNanoAiu: 1, totalPremiumRequests: 1 } }
    writeFileSync(file, lines(checkpoint, empty))
    expect(scanCopilot(db, root).status).toBe('healthy')
    expect(totals(db)).toEqual({ input: 30, output: 6, read: 0, write: 0, events: 1 })
  })

  it('uses the CLI session store for an older session that ended without a shutdown', () => {
    const { db, root, file, storeFile } = setup()
    writeFileSync(file, lines(message('m1', '2026-08-02T09:00:00Z', 7), message('m2', '2026-08-02T09:01:00Z', 5)))
    createStore(storeFile, [
      { session: 'session-a', model: 'claude-sonnet-5', input: 100, output: 7, read: 40, write: 50, at: '2026-08-02 09:00:00' },
      { session: 'session-a', model: 'claude-sonnet-5', input: 120, output: 5, read: 90, at: '2026-08-02T09:01:00.500Z' },
      { session: 'session-other', model: 'claude-sonnet-5', input: 1, output: 1 }
    ])
    expect(scanCopilot(db, root, undefined, storeFile)).toMatchObject({ events: 2, status: 'healthy', warnings: [] })
    expect(rows(db)).toEqual([
      { model: 'claude-sonnet-5', input: 100, output: 7, read: 40, write: 50, reasoning: 0, total: 107, occurredAt: '2026-08-02T09:00:00.000Z' },
      { model: 'claude-sonnet-5', input: 120, output: 5, read: 90, write: 0, reasoning: 0, total: 125, occurredAt: '2026-08-02T09:01:00.500Z' }
    ])
    expect(JSON.stringify(db.db.prepare('SELECT * FROM usage_events').all())).not.toContain('SENTINEL')
  })

  it('prefers the store when it covers more of a resumed session than the shutdown snapshot', () => {
    const { db, root, file, storeFile } = setup()
    writeFileSync(file, lines(shutdown('2026-08-02T09:00:00Z', { input: 100, output: 10 }, 'claude-sonnet-5')))
    createStore(storeFile, [{ session: 'session-a', model: 'claude-sonnet-5', input: 100, output: 10 }, { session: 'session-a', model: 'claude-sonnet-5', input: 60, output: 4, at: '2026-08-02 09:30:00' }])
    scanCopilot(db, root, undefined, storeFile)
    expect(totals(db)).toEqual({ input: 160, output: 14, read: 0, write: 0, events: 2 })
  })

  it('does not count a request twice when both usage records and store rows exist', () => {
    const { db, root, file, storeFile } = setup()
    writeFileSync(file, lines(usageRecord('a', '2026-08-02T09:00:00Z', { input: 100, output: 10 })))
    createStore(storeFile, [{ session: 'session-a', model: 'claude-opus-5.5', input: 100, output: 10 }])
    expect(scanCopilot(db, root, undefined, storeFile).events).toBe(1)
    expect(totals(db)).toEqual({ input: 100, output: 10, read: 0, write: 0, events: 1 })
  })

  it('rescans an unchanged events file when the store gains rows for that session', () => {
    const { db, root, file, storeFile } = setup()
    writeFileSync(file, lines(message('m1', '2026-08-02T09:00:00Z', 7)))
    createStore(storeFile, [{ session: 'session-a', model: 'claude-sonnet-5', input: 50, output: 7 }])
    scanCopilot(db, root, undefined, storeFile)
    const store = new Database(storeFile)
    store.prepare('INSERT INTO assistant_usage_events(session_id,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,created_at) VALUES(?,?,?,?,0,0,?)').run('session-a', 'claude-sonnet-5', 30, 3, '2026-08-02 09:05:00')
    store.close()
    expect(scanCopilot(db, root, undefined, storeFile).events).toBe(1)
    expect(totals(db)).toEqual({ input: 80, output: 10, read: 0, write: 0, events: 2 })
  })

  it('falls back to session-state events when the store is missing, unreadable, or has another schema', () => {
    const { db, root, file, storeFile } = setup()
    writeFileSync(file, lines(shutdown('2026-08-02T09:00:00Z', { input: 20, output: 4 })))
    expect(scanCopilot(db, root, undefined, storeFile)).toMatchObject({ status: 'healthy', warnings: [] })
    writeFileSync(storeFile, 'not a database')
    expect(scanCopilot(db, root, undefined, storeFile).warnings).toEqual([{ message: 'Could not read the Copilot session store; using session-state events only.', count: 1 }])
    rmSync(storeFile)
    new Database(storeFile).exec('CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY, session_id TEXT)').close()
    expect(scanCopilot(db, root, undefined, storeFile).warnings).toHaveLength(1)
    expect(totals(db)).toEqual({ input: 20, output: 4, read: 0, write: 0, events: 1 })
  })

  it('skips records owned by another session and warns about impossible token relationships', () => {
    const { db, root, file } = setup()
    const copied = usageRecord('copied', '2026-08-02T09:00:00Z', { input: 500, output: 50 })
    copied.data.usage.accounting.sourceSessionId = 'parent-session'
    writeFileSync(file, lines(copied, usageRecord('bad', '2026-08-02T09:01:00Z', { input: 10, output: 5, read: 8, write: 8 }), usageRecord('ok', '2026-08-02T09:02:00Z', { input: 10, output: 5, reasoning: 2 })))
    const result = scanCopilot(db, root)
    expect(result.warnings).toEqual([{ message: 'Skipped malformed or invalid Copilot usage record.', count: 1 }])
    expect(totals(db)).toEqual({ input: 10, output: 5, read: 0, write: 0, events: 1 })
  })
})
