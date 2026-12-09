import { completeLines, emptySums, errorCode, formatSums, listCounts, readRange, safeName, tally, usageFieldSet, type Detail, type TokenSums } from './diagnostics/details'
import type { RolloutFile, RolloutWalk } from './codex'

// Only the first line (session_meta) and the last part of each rollout are read, so a report stays fast for
// thousands of multi-megabyte files. See docs/codex-usage.md.
const HEAD_BYTES = 64 * 1024
// The tail window grows only until it holds a token_count, so most files cost one small read.
const TAIL_WINDOWS = [64 * 1024, 256 * 1024, 1024 * 1024]
const KNOWN_USAGE_FIELDS = new Set(['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'])
const REQUIRED_USAGE_FIELDS = ['input_tokens', 'output_tokens', 'total_tokens']

type Json = Record<string, unknown>
const object = (value: unknown): Json | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : null
const count = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
const text = (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null

function addTotals(sums: TokenSums, usage: Json): void {
  sums.input += count(usage.input_tokens)
  sums.cacheRead += count(usage.cached_input_tokens)
  sums.cacheWrite += count(usage.cache_write_input_tokens)
  sums.output += count(usage.output_tokens)
  sums.reasoning += count(usage.reasoning_output_tokens)
}

const nameOrUnknown = (value: unknown): string => value === undefined ? 'unknown' : safeName(value)

type Head = { threadId: string | null; parentId: string | null; subagent: boolean; version: string; originator: string } | null

function readHead(file: string): Head {
  const [line] = completeLines(readRange(file, 0, HEAD_BYTES), false)
  if (line === undefined) return null
  try {
    const record = JSON.parse(line) as Json
    const payload = object(record.payload)
    if (record.type !== 'session_meta' || !payload) return null
    return { threadId: text(payload.id), parentId: text(payload.forked_from_id) ?? text(payload.parent_thread_id), subagent: payload.subagent_history_start_ordinal !== undefined, version: nameOrUnknown(payload.cli_version), originator: nameOrUnknown(payload.originator) }
  } catch {
    return null
  }
}

type Tail = { formats: string; fieldSet: string | null; total: Json | null; model: string | null; newest: string | null; malformed: number }

function readTail(file: string, size: number): Tail {
  for (const window of TAIL_WINDOWS) {
    const tail = readTailWindow(file, size, window)
    if (tail.total || window >= size) return tail
  }
  return readTailWindow(file, size, TAIL_WINDOWS.at(-1)!)
}

function readTailWindow(file: string, size: number, window: number): Tail {
  const tail: Tail = { formats: '', fieldSet: null, total: null, model: null, newest: null, malformed: 0 }
  let records = false
  let counts = false
  for (const line of completeLines(readRange(file, size - window, window), size > window)) {
    if (!line.includes('token_usage_record') && !line.includes('token_count') && !line.includes('turn_context')) continue
    let record: Json
    try { record = JSON.parse(line) as Json } catch { tail.malformed += 1; continue }
    const payload = object(record.payload)
    if (record.type === 'turn_context') { tail.model = text(payload?.model) ?? tail.model; continue }
    if (record.type === 'token_usage_record') { records = true; tail.model = text(payload?.model) ?? tail.model; tail.newest = text(record.timestamp) ?? tail.newest; continue }
    const info = object(payload?.info)
    if (record.type !== 'event_msg' || payload?.type !== 'token_count' || !info) continue
    counts = true
    tail.newest = text(record.timestamp) ?? tail.newest
    const last = object(info.last_token_usage)
    if (last) tail.fieldSet = usageFieldSet(last, KNOWN_USAGE_FIELDS, REQUIRED_USAGE_FIELDS)
    tail.total = object(info.total_token_usage) ?? tail.total
  }
  tail.formats = records && counts ? 'token_usage_record + token_count' : records ? 'token_usage_record only' : counts ? 'token_count only' : 'no usage'
  return tail
}

/**
 * Facts for problem reports: which rollouts were found and skipped, Codex versions, fork lineage, the usage format
 * and fields near the end of each file, and the final cumulative totals to set beside the stored events.
 */
export function codexDetails(rollouts: readonly RolloutFile[], walk: RolloutWalk): Detail[] {
  const versions = new Map<string, number>()
  const originators = new Map<string, number>()
  const unreadable = new Map<string, number>()
  const formats = new Map<string, number>()
  const fieldSets = new Map<string, number>()
  const models = new Map<string, number>()
  const rootTotals = emptySums()
  const forkTotals = emptySums()
  const threadIds = new Set<string>()
  const parents: string[] = []
  let bytes = 0
  let withoutThreadId = 0
  let withoutMeta = 0
  let subagents = 0
  let malformed = 0
  let newest: string | null = null
  for (const rollout of rollouts) {
    bytes += rollout.size
    if (rollout.threadKey.startsWith('file-')) withoutThreadId += 1
    let head: Head
    let tail: Tail
    try {
      head = readHead(rollout.file)
      tail = readTail(rollout.file, rollout.size)
    } catch (error) {
      tally(unreadable, errorCode(error))
      continue
    }
    if (!head) withoutMeta += 1
    else {
      tally(versions, head.version)
      tally(originators, head.originator)
      if (head.threadId) threadIds.add(head.threadId)
      if (head.parentId) parents.push(head.parentId)
      if (head.subagent) subagents += 1
    }
    tally(formats, tail.formats)
    if (tail.fieldSet) tally(fieldSets, tail.fieldSet)
    if (tail.model) tally(models, safeName(tail.model))
    if (tail.total) addTotals(head?.parentId ? forkTotals : rootTotals, tail.total)
    malformed += tail.malformed
    if (tail.newest && (!newest || tail.newest > newest)) newest = tail.newest
  }
  const missingParents = parents.filter((parent) => !threadIds.has(parent)).length
  return [
    { label: 'rollout files', value: `${rollouts.length} threads · ${walk.perDirectory.sessions} in sessions · ${walk.perDirectory.archived_sessions} in archived_sessions · ${walk.inBoth} in both · ${Math.round(bytes / 1024 / 1024)} MB` },
    { label: 'skipped entries', value: `${walk.symlinks} symlinks · ${walk.otherFiles} other files · unreadable ${listCounts(unreadable)}` },
    { label: 'thread headers', value: `${withoutMeta} without session_meta in the first 64 KB · ${withoutThreadId} file names without a thread ID` },
    { label: 'Codex versions (cli_version)', value: listCounts(versions) },
    { label: 'originators', value: listCounts(originators) },
    { label: 'fork lineage', value: `${rollouts.length - parents.length} without parent · ${parents.length} forks (${subagents} subagent) · ${missingParents} parent files missing` },
    { label: 'usage records near file end (up to 1 MB)', value: listCounts(formats) },
    { label: 'last_token_usage fields', value: listCounts(fieldSets) },
    { label: 'malformed usage lines near file end', value: malformed },
    { label: 'latest model per thread', value: listCounts(models) },
    { label: 'final cumulative tokens, threads without parent', value: formatSums(rootTotals) },
    { label: 'final cumulative tokens, forks (incl. inherited)', value: formatSums(forkTotals) },
    { label: 'newest usage in files', value: newest ? safeName(newest) : 'none' }
  ]
}
