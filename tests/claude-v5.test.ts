import { afterEach, describe, expect, it } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeInclusiveInputMigration, migrateClaudeInclusiveInput, opaqueClaudeFileId, PARSER_VERSION, scanClaude, SOURCE_ID } from '../src/main/claude'
import { TokenDatabase } from '../src/main/database'
import { estimateEventCost } from '../src/main/pricing'
import { providerMigrations, sourceDefinitions } from '../src/main/providers/registry'

const SESSION = 'session-alpha'
const OPUS = 'claude-opus-5-5'
type Usage = { input?: number; output?: number; read?: number; write?: number; oneHour?: number; thinking?: number; webSearch?: number }

const assistant = (id: string, time: string, usage: Usage, options: { session?: string; model?: string } = {}): string => JSON.stringify({
  type: 'assistant', sessionId: options.session ?? SESSION, timestamp: time,
  message: {
    id, role: 'assistant', model: options.model ?? OPUS, content: [{ type: 'text', text: 'CLAUDE-V5-CONTENT-SENTINEL' }],
    usage: {
      input_tokens: usage.input ?? 0, output_tokens: usage.output ?? 0, cache_read_input_tokens: usage.read ?? 0, cache_creation_input_tokens: usage.write ?? 0,
      cache_creation: { ephemeral_5m_input_tokens: (usage.write ?? 0) - (usage.oneHour ?? 0), ephemeral_1h_input_tokens: usage.oneHour ?? 0 },
      ...(usage.thinking === undefined ? {} : { output_tokens_details: { thinking_tokens: usage.thinking } }),
      ...(usage.webSearch === undefined ? {} : { server_tool_use: { web_search_requests: usage.webSearch } })
    }
  }
})
const user = (time: string, session = SESSION): string => JSON.stringify({ type: 'user', sessionId: session, timestamp: time, message: { role: 'user', content: 'CLAUDE-V5-PROMPT-SENTINEL' } })
const costState = (models: Record<string, Usage>, session = SESSION): string => JSON.stringify({
  type: 'cost-state', sessionId: session, startTime: 1, totalCostUSD: 1.5, totalLinesAdded: 3,
  modelUsage: Object.fromEntries(Object.entries(models).map(([model, usage]) => [model, {
    inputTokens: usage.input ?? 0, outputTokens: usage.output ?? 0, cacheReadInputTokens: usage.read ?? 0, cacheCreationInputTokens: usage.write ?? 0,
    cacheCreationEphemeral5mInputTokens: (usage.write ?? 0) - (usage.oneHour ?? 0), cacheCreationEphemeral1hInputTokens: usage.oneHour ?? 0,
    thinkingTokens: usage.thinking ?? 0, webSearchRequests: usage.webSearch ?? 0, costUSD: 0.5
  }]))
})
const lines = (...records: string[]): string => records.map((record) => `${record}\n`).join('')

const cleanup: string[] = []
const databases: TokenDatabase[] = []
afterEach(() => { while (databases.length) databases.pop()!.close(); while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true }) })

function setup(): { db: TokenDatabase; root: string; main: string; subagent: string; directory: string } {
  const directory = mkdtempSync(join(tmpdir(), 'tokenstats-claude-v5-')); cleanup.push(directory)
  const root = join(directory, 'projects')
  mkdirSync(join(root, 'project-one', SESSION, 'subagents'), { recursive: true })
  const db = new TokenDatabase(join(directory, 'usage.sqlite'), sourceDefinitions, providerMigrations); databases.push(db)
  return { db, root, directory, main: join(root, 'project-one', `${SESSION}.jsonl`), subagent: join(root, 'project-one', SESSION, 'subagents', 'agent-one.jsonl') }
}
const scan = (db: TokenDatabase, root: string): number => { db.beginScan(SOURCE_ID, 'claude', PARSER_VERSION); return scanClaude(db, root).events }
type Row = { model: string; input: number; output: number; read: number; write: number; oneHour: number | null; reasoning: number | null; total: number; webSearch: number | null; occurredAt: string }
const rows = (db: TokenDatabase, supplemental: 0 | 1): Row[] => db.db.prepare('SELECT model,input_tokens input,output_tokens output,cached_input_tokens read,cache_write_input_tokens write,cache_write_one_hour_input_tokens oneHour,reasoning_output_tokens reasoning,total_tokens total,web_search_requests webSearch,occurred_at occurredAt FROM usage_events WHERE supplemental=? ORDER BY occurred_at,model').all(supplemental) as Row[]
const sum = (items: Row[], field: keyof Row): number => items.reduce((total, row) => total + Number(row[field] ?? 0), 0)

describe('Claude claude-jsonl-v5 transcript records', () => {
  it('keeps the largest value of each field and the earliest time across repeated message lines and scans', () => {
    const { db, root, main } = setup()
    writeFileSync(main, lines(user('2026-12-01T09:00:00Z'), assistant('msg-stream', '2026-12-01T09:00:01Z', { input: 10, output: 1, read: 100, write: 20, oneHour: 20 })))
    expect(scan(db, root)).toBe(1)
    appendFileSync(main, lines(assistant('msg-stream', '2026-12-01T09:00:05Z', { input: 10, output: 40, read: 100, write: 20, oneHour: 20 }), assistant('msg-stream', '2026-12-01T09:00:06Z', { input: 10, output: 7, read: 100, write: 20, oneHour: 20 })))
    expect(scan(db, root)).toBe(0)
    expect(rows(db, 0)).toEqual([{ model: OPUS, input: 130, output: 40, read: 100, write: 20, oneHour: 20, reasoning: null, total: 170, webSearch: null, occurredAt: '2026-12-01T09:00:01.000Z' }])
    expect(JSON.stringify(db.db.prepare('SELECT * FROM usage_events').all())).not.toContain('SENTINEL')
  })

  it('stores thinking tokens as reasoning output without adding them to the total or the price', () => {
    const { db, root, main } = setup()
    writeFileSync(main, lines(assistant('msg-thinking', '2026-12-01T09:00:00Z', { input: 1_000, output: 500, thinking: 300, webSearch: 2 }), assistant('msg-invalid-thinking', '2026-12-01T09:01:00Z', { input: 1, output: 5, thinking: 9 })))
    expect(scan(db, root)).toBe(2)
    const [thinking, invalid] = rows(db, 0)
    expect(thinking).toMatchObject({ output: 500, reasoning: 300, total: 1_500, webSearch: 2 })
    expect(invalid).toMatchObject({ output: 5, reasoning: null })
    const event = { sourceId: SOURCE_ID, model: OPUS, occurredAt: thinking.occurredAt, inputTokens: 1_000, outputTokens: 500, cachedInputTokens: 0, cacheWriteInputTokens: 0, cacheWriteOneHourInputTokens: 0 }
    expect(estimateEventCost({ ...event, reasoningOutputTokens: 300 })?.amountUsd).toBe(estimateEventCost({ ...event, reasoningOutputTokens: null })?.amountUsd)
  })

  it('counts a message repeated under another session once and moves v4 rows to the message ID', () => {
    const { db, root, main } = setup()
    const copy = join(root, 'project-one', 'session-copy.jsonl')
    const v4Id = createHash('sha256').update(`claude\0${SESSION}\0msg-shared`).digest('hex')
    db.db.prepare("INSERT INTO usage_events (event_id,source_id,session_id,occurred_at,input_tokens,output_tokens,cached_input_tokens,cache_write_input_tokens,reasoning_output_tokens,total_tokens,relative_file,byte_offset,parser_version,inserted_at,model,included) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)")
      .run(v4Id, SOURCE_ID, SESSION, '2026-12-01T09:00:00.000Z', 12, 4, 0, 0, null, 16, opaqueClaudeFileId('project-one/session-alpha.jsonl'), 0, 'claude-jsonl-v4', '2026-12-01T09:00:00.000Z', OPUS)
    writeFileSync(main, lines(assistant('msg-shared', '2026-12-01T09:00:00Z', { input: 12, output: 4 })))
    writeFileSync(copy, lines(assistant('msg-shared', '2026-12-01T09:00:00Z', { input: 12, output: 4 }, { session: 'session-copy' }), assistant('msg-new', '2026-12-01T10:00:00Z', { input: 3, output: 1 }, { session: 'session-copy' })))
    expect(scan(db, root)).toBe(1)
    expect(db.db.prepare('SELECT session_id session,total_tokens total,parser_version version FROM usage_events ORDER BY occurred_at').all()).toEqual([
      { session: SESSION, total: 16, version: PARSER_VERSION }, { session: 'session-copy', total: 4, version: PARSER_VERSION }
    ])
    expect(db.db.prepare('SELECT count(*) FROM usage_events WHERE event_id=?').pluck().get(v4Id)).toBe(0)
    expect(scan(db, root)).toBe(0)
  })
})

describe('Claude session totals (cost-state)', () => {
  it('adds compaction and hidden side calls once, at the time of the preceding record, and stays idempotent', () => {
    const { db, root, main, subagent } = setup()
    writeFileSync(main, lines(
      user('2026-12-01T09:00:00Z'),
      assistant('msg-1', '2026-12-01T09:00:01Z', { input: 10, output: 5, read: 1_000, write: 200, oneHour: 200, thinking: 2 }),
      costState({ [OPUS]: { input: 10, output: 5, read: 1_000, write: 200, oneHour: 200, thinking: 2 } }),
      user('2026-12-01T10:00:00Z'),
      assistant('msg-2', '2026-12-01T10:00:01Z', { input: 20, output: 10, read: 3_000, write: 100, oneHour: 100 }),
      // A compaction request (50,000 input, 900 output) and a hidden side call (506 input, 4,000 cache read) since the last record.
      costState({ [OPUS]: { input: 30 + 50_000, output: 15 + 900, read: 4_000, write: 300, oneHour: 300, thinking: 2 }, 'claude-haiku-5-5': { input: 506, output: 20, read: 4_000 } })
    ))
    writeFileSync(subagent, lines(assistant('msg-sub', '2026-12-01T10:30:00Z', { input: 7, output: 3, read: 0 })))
    // The subagent call is in both the transcript and the next session total.
    appendFileSync(main, lines(user('2026-12-01T11:00:00Z'), costState({ [OPUS]: { input: 30 + 50_000 + 7, output: 15 + 900 + 3, read: 4_000, write: 300, oneHour: 300, thinking: 2 }, 'claude-haiku-5-5': { input: 506, output: 20, read: 4_000 } })))
    expect(scan(db, root)).toBe(5)
    expect(rows(db, 1)).toEqual([
      { model: 'claude-haiku-5-5', input: 4_506, output: 20, read: 4_000, write: 0, oneHour: 0, reasoning: 0, total: 4_526, webSearch: 0, occurredAt: '2026-12-01T10:00:01.000Z' },
      { model: OPUS, input: 50_000, output: 900, read: 0, write: 0, oneHour: 0, reasoning: 0, total: 50_900, webSearch: 0, occurredAt: '2026-12-01T10:00:01.000Z' }
    ])
    expect(scan(db, root)).toBe(0)
    const fileId = opaqueClaudeFileId('project-one/session-alpha.jsonl')
    db.db.prepare('DELETE FROM source_cursors WHERE relative_file=?').run(fileId)
    expect(scan(db, root)).toBe(0)
    db.beginScan(SOURCE_ID, 'claude', 'claude-jsonl-v4')
    expect(scan(db, root)).toBe(0)
    expect(sum(rows(db, 1), 'total')).toBe(4_526 + 50_900)
    const dashboard = db.dashboard('thisMonth', new Date('2026-12-08T12:00:00Z'))
    expect(dashboard.modelTotals.find((row) => row.model === OPUS)).toMatchObject({ supplementalTokens: 50_900 })
    expect(dashboard.modelTotals.find((row) => row.model === 'claude-haiku-5-5')).toMatchObject({ supplementalTokens: 4_526, estimatedCost: { coverage: 'complete' } })
  })

  it('uses sessionId over a differing session_id so transcript and session totals agree', () => {
    const { db, root, main } = setup()
    const record = (id: string, time: string): string => JSON.stringify({ ...JSON.parse(assistant(id, time, { input: 30, output: 6 })), session_id: 'sdk-parent-session' })
    const v4Id = createHash('sha256').update('claude\0sdk-parent-session\0msg-both').digest('hex')
    db.db.prepare("INSERT INTO usage_events (event_id,source_id,session_id,occurred_at,input_tokens,output_tokens,cached_input_tokens,cache_write_input_tokens,reasoning_output_tokens,total_tokens,relative_file,byte_offset,parser_version,inserted_at,model,included) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)")
      .run(v4Id, SOURCE_ID, 'sdk-parent-session', '2026-12-01T09:00:00.000Z', 30, 6, 0, 0, null, 36, 'file', 0, 'claude-jsonl-v4', '2026-12-01T09:00:00.000Z', OPUS)
    writeFileSync(main, lines(record('msg-both', '2026-12-01T09:00:00Z'), record('msg-both-2', '2026-12-01T09:01:00Z'), costState({ [OPUS]: { input: 60, output: 12 } })))
    expect(scan(db, root)).toBe(1)
    expect(db.db.prepare('SELECT DISTINCT session_id FROM usage_events').pluck().all()).toEqual([SESSION])
    expect(rows(db, 1)).toEqual([])
  })

  it('adds nothing when the transcript covers the session total or a session has no total', () => {
    const { db, root, main } = setup()
    const other = join(root, 'project-one', 'session-plain.jsonl')
    writeFileSync(main, lines(assistant('msg-1', '2026-12-01T09:00:00Z', { input: 10, output: 5 }), assistant('msg-2', '2026-12-01T09:00:01Z', { input: 10, output: 5 }), costState({ [OPUS]: { input: 15, output: 10 } })))
    writeFileSync(other, lines(assistant('msg-3', '2026-12-01T09:00:00Z', { input: 10, output: 5 }, { session: 'session-plain' })))
    expect(scan(db, root)).toBe(3)
    expect(rows(db, 1)).toEqual([])
  })

  it('keeps deleted subagent usage, matches context-window model suffixes, and dates leading totals by the next record', () => {
    const { db, root, main, subagent } = setup()
    writeFileSync(subagent, lines(assistant('msg-sub', '2026-12-01T09:00:00Z', { input: 40, output: 10 })))
    expect(scan(db, root)).toBe(1)
    rmSync(subagent)
    writeFileSync(main, lines(costState({ [`${OPUS}[1m]`]: { input: 40 + 1 + 5, output: 10 + 1 + 1 } }), assistant('msg-main', '2026-12-01T09:30:00Z', { input: 1, output: 1 })))
    expect(scan(db, root)).toBe(2)
    expect(rows(db, 1)).toEqual([{ model: OPUS, input: 5, output: 1, read: 0, write: 0, oneHour: 0, reasoning: 0, total: 6, webSearch: 0, occurredAt: '2026-12-01T09:30:00.000Z' }])
  })

  it('dates a total that starts the next scan chunk by the last record before the cursor', () => {
    const { db, root, main } = setup()
    writeFileSync(main, lines(assistant('msg-1', '2026-12-01T09:00:00Z', { input: 10, output: 5 })))
    expect(scan(db, root)).toBe(1)
    appendFileSync(main, lines(costState({ [OPUS]: { input: 11, output: 5, webSearch: 1 } })))
    expect(scan(db, root)).toBe(1)
    expect(rows(db, 1)).toEqual([{ model: OPUS, input: 1, output: 0, read: 0, write: 0, oneHour: 0, reasoning: 0, total: 1, webSearch: 1, occurredAt: '2026-12-01T09:00:00.000Z' }])
  })

  it('leaves aggregate usage of a tiered model unpriced once it exceeds the lowest tier', () => {
    const base = { sourceId: SOURCE_ID, model: 'claude-haiku-5-5', occurredAt: '2026-12-01T09:00:00.000Z', outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, cacheWriteOneHourInputTokens: 0, reasoningOutputTokens: 0 }
    expect(estimateEventCost({ ...base, inputTokens: 90_000, supplemental: true })).not.toBeNull()
    expect(estimateEventCost({ ...base, inputTokens: 150_000, supplemental: true })).toBeNull()
    expect(estimateEventCost({ ...base, inputTokens: 150_000 })).not.toBeNull()
  })
})

describe('claude-inclusive-input migration', () => {
  it('converts pre-v4 rows to inclusive input once, after a verified backup', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tokenstats-claude-v5-')); cleanup.push(directory)
    const file = join(directory, 'usage.sqlite')
    const legacy = new TokenDatabase(file, sourceDefinitions, [])
    const insert = legacy.db.prepare("INSERT INTO usage_events (event_id,source_id,session_id,occurred_at,input_tokens,output_tokens,cached_input_tokens,cache_write_input_tokens,reasoning_output_tokens,total_tokens,relative_file,byte_offset,parser_version,inserted_at,model,included) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)")
    const row = (id: string, input: number, read: number, write: number, total: number, version: string): void => { insert.run(id, SOURCE_ID, 'session-old', '2026-07-24T09:00:00.000Z', input, 5, read, write, null, total, 'file', 0, version, '2026-07-24T09:00:00.000Z', OPUS) }
    row('v2-cached', 10, 300, 40, 355, 'claude-jsonl-v2')
    row('v2-plain', 10, 0, 0, 15, 'claude-jsonl-v2')
    row('v4-inclusive', 350, 300, 40, 355, 'claude-jsonl-v4')
    expect(claudeInclusiveInputMigration.requiresBackup?.(legacy.db)).toBe(true)
    legacy.close()
    const db = new TokenDatabase(file, sourceDefinitions, providerMigrations); databases.push(db)
    const inputs = (): unknown => db.db.prepare('SELECT event_id id,input_tokens input,total_tokens total FROM usage_events ORDER BY event_id').all()
    expect(inputs()).toEqual([{ id: 'v2-cached', input: 350, total: 355 }, { id: 'v2-plain', input: 10, total: 15 }, { id: 'v4-inclusive', input: 350, total: 355 }])
    expect(readdirSync(join(directory, 'backups')).some((name) => name.includes('claude-inclusive-input-1'))).toBe(true)
    expect(migrateClaudeInclusiveInput(db.db)).toBe(0)
    expect(claudeInclusiveInputMigration.requiresBackup?.(db.db)).toBe(false)
    expect(db.dashboard({ period: 'custom', startDate: '2026-07-24', endDate: '2026-07-24' }).categories.find((item) => item.category === 'Uncached input')).toEqual({ category: 'Uncached input', tokens: 30 })
  })
})
