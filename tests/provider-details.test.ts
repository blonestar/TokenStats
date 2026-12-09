import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { claudeDetails } from '../src/main/claude'
import { codexProvider } from '../src/main/codex'
import { copilotDetails } from '../src/main/copilot'
import { meta, record, rolloutName, THREAD_A, THREAD_B, THREAD_C, THREAD_GONE, tokenCount, turnContext, usage, jsonl } from './support/codex-rollout'

// Problem-report facts for Codex, Claude, and Copilot: counts, versions, field names, and token totals only.
const cleanup: string[] = []
afterEach(() => { while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true }) })

function directory(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), `tokenstats-details-${prefix}-`))
  cleanup.push(path)
  return path
}
function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}
const asMap = (details: Array<{ label: string; value: string | number }>): Record<string, string | number> => Object.fromEntries(details.map(({ label, value }) => [label, value]))
function expectNoLeaks(details: unknown, secrets: readonly string[]): void {
  const text = JSON.stringify(details)
  for (const secret of secrets) expect(text).not.toContain(secret)
}

describe('Codex problem-report details', () => {
  it('reports files, headers, lineage, usage format, fields, models, and final totals', () => {
    const home = directory('codex')
    const sessions = join(home, 'sessions', '2026', '09', '01')
    // A large message after the last token_count pushes it out of the first 64 KB tail window.
    const large = JSON.stringify({ timestamp: '2026-09-01T00:03:00.000Z', type: 'response_item', payload: { type: 'message', content: 'must-not-persist'.repeat(8_000) } })
    const rootThread = jsonl([meta(THREAD_A), turnContext('gpt-test'), record('2026-09-01T00:01:00.000Z', THREAD_A, 'resp-secret', usage(100, 10, 40, 3), usage(100, 10, 40, 3)), tokenCount('2026-09-01T00:02:00.000Z', usage(100, 10, 40, 3), usage(100, 10, 40, 3))]) + `${large}\n`
    write(join(sessions, rolloutName(THREAD_A)), rootThread)
    write(join(home, 'archived_sessions', rolloutName(THREAD_A)), jsonl([meta(THREAD_A)]))
    const forkUsage = { ...usage(500, 50), image_tokens: 7 }
    write(join(sessions, rolloutName(THREAD_B)), jsonl([meta(THREAD_B, { forkedFrom: THREAD_GONE, historyStart: 2 }), tokenCount('2026-09-02T00:00:00.000Z', forkUsage, forkUsage)]))
    write(join(sessions, rolloutName(THREAD_C)), '{"type":"event_msg","payload":{"type":"token_count" must-not-persist\n')
    write(join(sessions, 'notes-acme-secret.jsonl'), '{}\n')
    if (process.platform !== 'win32') symlinkSync(join(sessions, rolloutName(THREAD_B)), join(sessions, 'rollout-link.jsonl'))

    const [source] = codexProvider.discover({ home, env: { CODEX_HOME: home } })
    const details = asMap(source.details!(source.root))

    expect(details).toEqual({
      'rollout files': '3 threads · 3 in sessions · 1 in archived_sessions · 1 in both · 0 MB',
      'skipped entries': `${process.platform === 'win32' ? 0 : 1} symlinks · 1 other files · unreadable none`,
      'thread headers': '1 without session_meta in the first 64 KB · 0 file names without a thread ID',
      'Codex versions (cli_version)': '0.0.0-test ×2',
      originators: 'unknown ×2',
      'fork lineage': '2 without parent · 1 forks (1 subagent) · 1 parent files missing',
      'usage records near file end (up to 1 MB)': 'no usage ×1, token_count only ×1, token_usage_record + token_count ×1',
      'last_token_usage fields': '+image_tokens ×1, known fields ×1',
      'malformed usage lines near file end': 1,
      'latest model per thread': 'gpt-test ×1',
      'final cumulative tokens, threads without parent': 'input 100 (cache read 40, cache write 0) · output 10 (reasoning 3)',
      'final cumulative tokens, forks (incl. inherited)': 'input 500 (cache read 0, cache write 0) · output 50 (reasoning 0)',
      'newest usage in files': '2026-09-02T00:00:00.000Z'
    })
    expectNoLeaks(details, [home, THREAD_A, THREAD_B, THREAD_C, THREAD_GONE, 'resp-secret', 'must-not-persist', 'acme-secret'])
  })
})

const OPUS = 'claude-opus-5-5'
const HAIKU = 'claude-haiku-5-5'
type ClaudeUsage = { input?: number; output?: number; read?: number; write?: number; thinking?: number; extra?: Record<string, unknown> }
const assistant = (id: string, time: string | undefined, tokens: ClaudeUsage, model = OPUS): string => JSON.stringify({
  type: 'assistant', sessionId: 'claude-session-secret', timestamp: time, version: '2.1.300', entrypoint: 'cli',
  message: {
    id, role: 'assistant', model, content: [{ type: 'text', text: 'CLAUDE-CONTENT-SENTINEL' }],
    usage: { input_tokens: tokens.input ?? 0, output_tokens: tokens.output ?? 0, cache_read_input_tokens: tokens.read ?? 0, cache_creation_input_tokens: tokens.write ?? 0, service_tier: 'standard', ...(tokens.thinking === undefined ? {} : { output_tokens_details: { thinking_tokens: tokens.thinking } }), ...tokens.extra }
  }
})
const costState = (tokens: ClaudeUsage): string => JSON.stringify({ type: 'cost-state', sessionId: 'claude-session-secret', modelUsage: { [OPUS]: { inputTokens: tokens.input ?? 0, outputTokens: tokens.output ?? 0, cacheReadInputTokens: tokens.read ?? 0, cacheCreationInputTokens: tokens.write ?? 0 } } })

describe('Claude problem-report details', () => {
  it('reports versions, usage lines imported or skipped and why, fields, models, and transcript and session totals', () => {
    const projects = join(directory('claude'), 'projects')
    write(join(projects, '-home-acme-secret-project', 'claude-session-secret.jsonl'), [
      JSON.stringify({ type: 'user', sessionId: 'claude-session-secret', timestamp: '2026-09-01T00:00:00Z', message: { role: 'user', content: 'CLAUDE-PROMPT-SENTINEL' } }),
      assistant('msg_secret_1', '2026-09-01T00:00:01Z', { input: 10, output: 5, read: 100, write: 20, thinking: 2 }),
      // A streamed message repeats with a larger output; it is counted once.
      assistant('msg_secret_1', '2026-09-01T00:00:02Z', { input: 10, output: 7, read: 100, write: 20, thinking: 2 }),
      assistant('msg_secret_2', '2026-09-01T00:00:03Z', { input: 5, output: 1, extra: { audio_tokens: 3 } }, HAIKU),
      assistant('msg_secret_3', undefined, { input: 1 }),
      assistant('msg_secret_4', '2026-09-01T00:00:04Z', { input: -1 }),
      '{"type":"assistant","message":{"usage": CLAUDE-PROMPT-SENTINEL',
      costState({ input: 50, output: 10, read: 100, write: 20 }),
      costState({ input: 60, output: 12, read: 150, write: 20 })
    ].map((line) => `${line}\n`).join(''))

    const details = asMap(claudeDetails([{ key: '', path: projects, layout: 'projects' }]))

    expect(details).toEqual({
      'transcripts read': '1 · 0 MB · unreadable files none · unreadable folders 0',
      'Claude Code versions (latest per transcript)': '2.1.300 ×1',
      'entry points (latest per transcript)': 'cli ×1',
      'assistant usage lines': '5 · 2 unique messages · 1 malformed usage lines',
      'skipped usage lines': 'invalid token numbers ×1, no timestamp ×1',
      'usage fields': 'known fields ×4, +audio_tokens ×1',
      'models (unique messages)': 'claude-haiku-5-5 ×1, claude-opus-5-5 ×1',
      'tokens in transcripts': 'input 135 (cache read 100, cache write 20) · output 8 (reasoning 2)',
      'session totals (cost-state)': '2 records · 1 sessions · 0 invalid',
      'tokens in session totals': 'input 230 (cache read 150, cache write 20) · output 12 (reasoning 0)'
    })
    expectNoLeaks(details, [projects, 'claude-session-secret', 'msg_secret', 'CLAUDE-CONTENT-SENTINEL', 'CLAUDE-PROMPT-SENTINEL', 'acme-secret'])
  })
})

type CopilotTokens = { input: number; output: number; read?: number; write?: number; reasoning?: number }
const copilotUsage = ({ input, output, read = 0, write = 0, reasoning = 0 }: CopilotTokens) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write, reasoningTokens: reasoning })
const copilotLines = (...records: object[]): string => records.map((item) => JSON.stringify(item)).join('\n') + '\n'
const start = (version: string) => ({ type: 'session.start', id: 'start', timestamp: '2026-09-01T00:00:00Z', data: { version: 1, producer: 'copilot-agent', copilotVersion: version } })
const usageRecord = (id: string, tokens: CopilotTokens, extra: object = {}) => ({
  type: 'session.usage_record', id: `event-${id}`, timestamp: '2026-09-01T00:01:00Z',
  data: { usage: { model: 'claude-opus-5.5', ...copilotUsage(tokens), interTokenLatencyMs: 4, toolTokenCount: 9, reasoningSummary: 'COPILOT-REASONING-SENTINEL', accounting: { sourceSessionId: 'session-a', usageId: `msg-${id}` }, ...extra } }
})

function createStore(file: string): void {
  const store = new Database(file)
  store.exec("CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn_index INTEGER, model TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER, token_details_json TEXT, created_at TEXT DEFAULT (datetime('now')))")
  store.prepare("INSERT INTO assistant_usage_events(session_id,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,token_details_json,created_at) VALUES('session-c','gpt-test',50,5,10,0,0,'COPILOT-STORE-SENTINEL','2026-09-01 00:02:00')").run()
  store.close()
}

describe('Copilot problem-report details', () => {
  it('reports versions, usage records, the chosen view per session, fields, models, tokens, store, and OTel file', () => {
    const copilotHome = directory('copilot')
    const root = join(copilotHome, 'session-state')
    write(join(root, 'session-a', 'events.jsonl'), copilotLines(start('1.0.101'), usageRecord('1', { input: 100, output: 10, read: 40 }), usageRecord('2', { input: 200, output: 20, write: 30, reasoning: 5 }, { imageTokens: 5 }), { type: 'session.shutdown', id: 'shutdown', timestamp: '2026-09-01T00:03:00Z', data: { modelMetrics: { 'claude-opus-5.5': { usage: copilotUsage({ input: 1, output: 1 }) } } } }))
    write(join(root, 'session-b', 'events.jsonl'), copilotLines(start('1.0.69'), { type: 'assistant.message', id: 'm1', timestamp: '2026-09-01T00:00:01Z', data: { model: 'claude-sonnet-5', content: 'COPILOT-CONTENT-SENTINEL', outputTokens: 7 } }))
    write(join(root, 'session-c', 'events.jsonl'), copilotLines({ type: 'user.message', id: 'u1', timestamp: '2026-09-01T00:00:01Z', data: { content: 'COPILOT-CONTENT-SENTINEL' } }))
    write(join(root, 'bad name acme-secret', 'events.jsonl'), copilotLines(start('9.9.9')))
    const storeFile = join(copilotHome, 'session-store.db')
    createStore(storeFile)
    const otelFile = join(copilotHome, 'otel', 'tokenstats.jsonl')
    write(otelFile, '{"type":"span","name":"chat" COPILOT-OTEL-SENTINEL\n{"type":"span","name":"tool"}\n')

    const details = asMap(copilotDetails(root, storeFile, otelFile))

    expect(details).toEqual({
      'events.jsonl files': '4 · 0 MB · 1 with an unusable folder name · unreadable none',
      'Copilot CLI versions (session.start)': '1.0.101 ×1, 1.0.69 ×1, unknown ×1',
      'usage records': 'session.usage_record ×2, assistant.message outputTokens ×1, session.shutdown ×1',
      'chosen view per session': 'output-only fallback ×1, per-request records ×1, session store ×1',
      'usage_record fields': '+imageTokens ×1, known fields ×1',
      'models (chosen views)': 'claude-opus-5.5 ×2, claude-sonnet-5 ×1, gpt-test ×1',
      'tokens in chosen views': 'input 350 (cache read 50, cache write 30) · output 42 (reasoning 5)',
      'session store': '1 rows in 1 sessions',
      'OTel file': '2 lines · 1 chat lines · 0 complete spans · 1 invalid'
    })
    expectNoLeaks(details, [copilotHome, 'session-a', 'session-b', 'acme-secret', 'msg-1', 'COPILOT-CONTENT-SENTINEL', 'COPILOT-REASONING-SENTINEL', 'COPILOT-STORE-SENTINEL', 'COPILOT-OTEL-SENTINEL'])
  })

  it('reports a missing store, store schema drift, and a missing OTel file', () => {
    const copilotHome = directory('copilot-store')
    const root = join(copilotHome, 'session-state')
    const storeFile = join(copilotHome, 'session-store.db')
    const otelFile = join(copilotHome, 'otel', 'tokenstats.jsonl')
    expect(asMap(copilotDetails(root, storeFile, otelFile))).toMatchObject({ 'events.jsonl files': '0 · 0 MB · 0 with an unusable folder name · unreadable none', 'session store': 'missing', 'OTel file': 'missing' })
    new Database(storeFile).exec('CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY, session_id TEXT, model TEXT)').close()
    expect(asMap(copilotDetails(root, storeFile, otelFile))['session store']).toBe('missing columns input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, created_at')
  })
})
