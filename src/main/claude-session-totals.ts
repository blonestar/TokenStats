import { createHash } from 'node:crypto'
import type { IngestionStore, UsageEvent } from './ingestion/contracts'

// Claude Code writes `cost-state` records with cumulative per-model session totals. They also count requests that
// never appear as assistant messages (context compaction and small background calls), so TokenStats adds only the
// part of each total that the stored transcript events do not cover. See docs/claude-usage.md.

const COUNTERS = ['uncached', 'cacheRead', 'cacheWriteFiveMinute', 'cacheWriteOneHour', 'output', 'thinking', 'webSearch'] as const
type Counter = typeof COUNTERS[number]
export type UsageCounters = Record<Counter, number>

export type SessionTotals = {
  sessionId: string
  // The cumulative counters of each model, keyed by the model ID used in transcript events.
  models: Map<string, UsageCounters>
  // Time of the nearest preceding timestamped record (cost-state records have no timestamp of their own).
  occurredAt: string
  relativeFile: string
  byteOffset: number
  // Cursor of the file after the scan that read this record.
  fileCursor: number
}

type Json = Record<string, unknown>
const zero = (): UsageCounters => ({ uncached: 0, cacheRead: 0, cacheWriteFiveMinute: 0, cacheWriteOneHour: 0, output: 0, thinking: 0, webSearch: 0 })
const count = (value: unknown, field: string): number => {
  if (value === undefined) return 0
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  throw new Error(`invalid Claude session total ${field}`)
}

// The transcript uses the plain model ID, while session totals may add a context-window suffix such as `[1m]`.
export const transcriptModel = (model: string): string => model.replace(/\[[^\]]*\]$/, '')

export function parseCostState(record: Json): { sessionId: string; models: Map<string, UsageCounters> } | null {
  const sessionId = typeof record.sessionId === 'string' && record.sessionId.trim().length > 0 && record.sessionId.length <= 200 ? record.sessionId.trim() : null
  const usage = record.modelUsage
  if (!sessionId || typeof usage !== 'object' || usage === null || Array.isArray(usage)) return null
  const models = new Map<string, UsageCounters>()
  for (const [key, value] of Object.entries(usage as Json)) {
    const model = transcriptModel(key.trim())
    if (model.length === 0 || model.length > 100 || typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('invalid Claude session total model')
    const fields = value as Json
    const cacheWrite = count(fields.cacheCreationInputTokens, 'cache write')
    const hasBreakdown = fields.cacheCreationEphemeral5mInputTokens !== undefined || fields.cacheCreationEphemeral1hInputTokens !== undefined
    const oneHour = count(fields.cacheCreationEphemeral1hInputTokens, 'one-hour cache write')
    const fiveMinute = hasBreakdown ? count(fields.cacheCreationEphemeral5mInputTokens, 'five-minute cache write') : cacheWrite
    if (fiveMinute + oneHour !== cacheWrite) throw new Error('inconsistent Claude session total cache write')
    const counters: UsageCounters = {
      uncached: count(fields.inputTokens, 'input'),
      cacheRead: count(fields.cacheReadInputTokens, 'cache read'),
      cacheWriteFiveMinute: fiveMinute,
      cacheWriteOneHour: oneHour,
      output: count(fields.outputTokens, 'output'),
      thinking: count(fields.thinkingTokens, 'thinking'),
      webSearch: count(fields.webSearchRequests, 'web search')
    }
    const previous = models.get(model)
    models.set(model, previous ? add(previous, counters) : counters)
  }
  return { sessionId, models }
}

function add(left: UsageCounters, right: UsageCounters): UsageCounters {
  const result = zero()
  for (const counter of COUNTERS) result[counter] = left[counter] + right[counter]
  return result
}

function countersOf(event: UsageEvent): UsageCounters {
  const cacheRead = event.cachedInputTokens ?? 0
  const cacheWrite = event.cacheWriteInputTokens ?? 0
  const oneHour = Math.min(event.cacheWriteOneHourInputTokens ?? 0, cacheWrite)
  return {
    uncached: Math.max(0, (event.inputTokens ?? 0) - cacheRead - cacheWrite),
    cacheRead,
    cacheWriteFiveMinute: cacheWrite - oneHour,
    cacheWriteOneHour: oneHour,
    output: event.outputTokens ?? 0,
    thinking: event.reasoningOutputTokens ?? 0,
    webSearch: event.webSearchRequests ?? 0
  }
}

function supplementalEvent(totals: SessionTotals, model: string, delta: UsageCounters, sourceId: string, parserVersion: string): UsageEvent {
  const cumulative = totals.models.get(model)!
  const cacheWrite = delta.cacheWriteFiveMinute + delta.cacheWriteOneHour
  const inputTokens = delta.uncached + delta.cacheRead + cacheWrite
  return {
    eventId: createHash('sha256').update(`claude\0${totals.sessionId}\0cost-state\0${model}\0${COUNTERS.map((counter) => cumulative[counter]).join(',')}`).digest('hex'),
    sourceId,
    sessionId: totals.sessionId,
    occurredAt: totals.occurredAt,
    relativeFile: totals.relativeFile,
    byteOffset: totals.byteOffset,
    parserVersion,
    model,
    inputTokens,
    outputTokens: delta.output,
    cachedInputTokens: delta.cacheRead,
    cacheWriteInputTokens: cacheWrite,
    cacheWriteOneHourInputTokens: delta.cacheWriteOneHour,
    reasoningOutputTokens: delta.thinking,
    totalTokens: inputTokens + delta.output,
    webSearchRequests: delta.webSearch,
    supplemental: true
  }
}

// For each record and model: remainder = max(0, cumulative session total - stored transcript usage up to the record's
// time), kept as a running maximum per counter. Only the increase over the supplemental events already stored is
// written, so the result never subtracts and a rescan adds nothing. Run this after every file of the session is stored.
export function reconcileSessionTotals(store: IngestionStore, sourceId: string, parserVersion: string, records: readonly SessionTotals[]): number {
  const bySession = new Map<string, SessionTotals[]>()
  for (const record of records) bySession.set(record.sessionId, [...bySession.get(record.sessionId) ?? [], record])
  let inserted = 0
  for (const [sessionId, sessionRecords] of bySession) {
    const stored = store.sessionEvents(sourceId, sessionId)
    const transcript = stored.filter((event) => event.supplemental !== true).map((event) => ({ model: transcriptModel(event.model), occurredAt: event.occurredAt, counters: countersOf(event) }))
    const added = new Map<string, UsageCounters>()
    for (const event of stored) if (event.supplemental === true) added.set(event.model, add(added.get(event.model) ?? zero(), countersOf(event)))
    for (const record of sessionRecords) {
      const events: UsageEvent[] = []
      for (const [model, cumulative] of record.models) {
        const seen = transcript.filter((event) => event.model === model && event.occurredAt <= record.occurredAt).reduce((sum, event) => add(sum, event.counters), zero())
        const previous = added.get(model) ?? zero()
        const delta = zero()
        for (const counter of COUNTERS) delta[counter] = Math.max(0, cumulative[counter] - seen[counter] - previous[counter])
        // Thinking is part of output; the rest of a thinking remainder is added once the output remainder covers it.
        delta.thinking = Math.min(delta.thinking, delta.output)
        if (COUNTERS.every((counter) => delta[counter] === 0)) continue
        events.push(supplementalEvent(record, model, delta, sourceId, parserVersion))
        added.set(model, add(previous, delta))
      }
      if (events.length > 0) inserted += store.writeFile(sourceId, record.relativeFile, record.fileCursor, events)
    }
  }
  return inserted
}
