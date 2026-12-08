// Builders for anonymized Codex rollout lines. Only the record types, key names, and token numbers match real rollouts.
export type Usage = { input_tokens: number; cached_input_tokens: number; cache_write_input_tokens: number; output_tokens: number; reasoning_output_tokens: number; total_tokens: number }

export const THREAD_A = '019a0000-0000-7000-8000-00000000000a'
export const THREAD_B = '019a0000-0000-7000-8000-00000000000b'
export const THREAD_C = '019a0000-0000-7000-8000-00000000000c'
export const THREAD_GONE = '019a0000-0000-7000-8000-0000000000ff'

export const usage = (input: number, output: number, cached = 0, reasoning = 0): Usage => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output })
export const add = (a: Usage, b: Usage): Usage => ({ input_tokens: a.input_tokens + b.input_tokens, cached_input_tokens: a.cached_input_tokens + b.cached_input_tokens, cache_write_input_tokens: a.cache_write_input_tokens + b.cache_write_input_tokens, output_tokens: a.output_tokens + b.output_tokens, reasoning_output_tokens: a.reasoning_output_tokens + b.reasoning_output_tokens, total_tokens: a.total_tokens + b.total_tokens })
export const zero = usage(0, 0)

type Line = Record<string, unknown>
const at = (timestamp: string, ordinal: number | undefined, rest: Line): Line => ordinal === undefined ? { timestamp, ...rest } : { timestamp, ordinal, ...rest }

export const meta = (id: string, options: { forkedFrom?: string; parent?: string; historyStart?: number; ordinal?: number } = {}): Line => at('2026-09-01T00:00:00.000Z', options.ordinal, { type: 'session_meta', payload: { id, session_id: id, cli_version: '0.0.0-test', base_instructions: { text: 'must-not-persist' }, ...(options.forkedFrom ? { forked_from_id: options.forkedFrom } : {}), ...(options.parent ? { parent_thread_id: options.parent } : {}), ...(options.historyStart === undefined ? {} : { subagent_history_start_ordinal: options.historyStart }) } })
export const turnContext = (model: string, ordinal?: number): Line => at('2026-09-01T00:00:00.000Z', ordinal, { type: 'turn_context', payload: { model, cwd: '/must-not-persist' } })
export const tokenCount = (timestamp: string, total: Usage, last: Usage, ordinal?: number): Line => at(timestamp, ordinal, { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last, last_usage_includes_reasoning: true, model_context_window: 1000 }, rate_limits: { plan_type: 'test' } } })
export const nullInfo = (timestamp: string, ordinal?: number): Line => at(timestamp, ordinal, { type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: { plan_type: 'test' } } })
export const record = (timestamp: string, threadId: string, responseId: string, value: Usage, thread: Usage, ordinal?: number, model?: string): Line => at(timestamp, ordinal, { type: 'token_usage_record', payload: { thread_id: threadId, turn_id: 'turn', session_id: 'session-differs-from-thread', root_turn_id: 'turn', response_id: responseId, usage: value, turn_token_usage: value, thread_token_usage: thread, ...(model ? { model } : {}) } })
export const compacted = (timestamp: string, ordinal?: number): Line => at(timestamp, ordinal, { type: 'compacted', payload: { message: 'must-not-persist' } })
export const message = (timestamp: string, ordinal?: number): Line => at(timestamp, ordinal, { type: 'response_item', payload: { type: 'message', content: 'must-not-persist' } })

export const jsonl = (lines: Line[]): string => lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
// The paginated rewrite numbers every line with an ordinal and keeps the rest of the record.
export const paginated = (lines: Line[]): Line[] => lines.map((line, index) => { const { timestamp, ...rest } = line; return { timestamp, ordinal: index, ...rest } })
export const rolloutName = (threadId: string, stamp = '2026-09-01T00-00-00'): string => `rollout-${stamp}-${threadId}.jsonl`
