import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { SourceStatus, Warning } from '../shared/contracts'
import type { IngestionStore, SourceDefinition, UsageEvent } from './ingestion/contracts'
import type { ProviderModule } from './providers/contracts'

const SOURCE_ID = 'antigravity-current-user'
const PARSER_VERSION = 'antigravity-sqlite-v1'
const SOURCE_DEFINITION: SourceDefinition = { sourceId: SOURCE_ID, providerId: 'antigravity', label: 'Antigravity CLI (experimental)', kind: 'antigravity' }
const MAX_WARNINGS = 20
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/
const CONVERSATION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.db$/i

/**
 * Field numbers of the protobuf messages that Antigravity stores in `gen_metadata.data`,
 * taken from the descriptors embedded in the Antigravity harness binary:
 * CortexStepGeneratorMetadata.chat_model (1) -> ChatModelMetadata,
 * ChatModelMetadata.usage (4) -> ModelUsageStats, .chat_start_metadata (9) -> ChatStartMetadata,
 * .response_model (19), ChatStartMetadata.created_at (4) -> google.protobuf.Timestamp.
 */
const FIELD = {
  chatModel: 1,
  usage: 4,
  chatStart: 9,
  responseModel: 19,
  createdAt: 4,
  seconds: 1,
  nanos: 2,
  inputTokens: 2,
  outputTokens: 3,
  cacheWriteTokens: 4,
  cacheReadTokens: 5,
  thinkingOutputTokens: 9,
  responseOutputTokens: 10,
  responseId: 11
} as const

type Field = { number: number; varint?: bigint; bytes?: Uint8Array }

function readVarint(buffer: Uint8Array, start: number): [bigint, number] {
  let result = 0n
  let shift = 0n
  for (let index = start; index < buffer.length && shift < 70n; index += 1) {
    const byte = buffer[index]
    result |= BigInt(byte & 0x7f) << shift
    if (byte < 0x80) return [result, index + 1]
    shift += 7n
  }
  throw new Error('invalid varint')
}

/** Decodes one protobuf message level. Values of unknown fields are skipped without being interpreted. */
function decode(buffer: Uint8Array): Field[] {
  const fields: Field[] = []
  let position = 0
  while (position < buffer.length) {
    const [key, next] = readVarint(buffer, position)
    const number = Number(key >> 3n)
    const wireType = Number(key & 7n)
    if (number === 0) throw new Error('invalid field number')
    position = next
    if (wireType === 0) { const [value, after] = readVarint(buffer, position); fields.push({ number, varint: value }); position = after }
    else if (wireType === 1) position += 8
    else if (wireType === 5) position += 4
    else if (wireType === 2) {
      const [length, after] = readVarint(buffer, position)
      const end = after + Number(length)
      if (end > buffer.length) throw new Error('truncated field')
      fields.push({ number, bytes: buffer.subarray(after, end) })
      position = end
    } else throw new Error('unsupported wire type')
  }
  if (position !== buffer.length) throw new Error('truncated message')
  return fields
}

const last = (fields: Field[], number: number): Field | undefined => fields.findLast((field) => field.number === number)
const message = (fields: Field[], number: number): Field[] | null => { const bytes = last(fields, number)?.bytes; return bytes ? decode(bytes) : null }
const count = (fields: Field[], number: number): number => {
  const value = last(fields, number)?.varint ?? 0n
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('invalid token number')
  return Number(value)
}
const shortText = (fields: Field[], number: number, pattern: RegExp): string | null => {
  const bytes = last(fields, number)?.bytes
  if (!bytes || bytes.length > 200) return null
  const value = Buffer.from(bytes).toString('utf8').trim()
  return pattern.test(value) ? value : null
}
const hash = (...parts: string[]): string => createHash('sha256').update(parts.join('\0')).digest('hex')
const warn = (warnings: Warning[], message: string): void => { if (warnings.length < MAX_WARNINGS) warnings.push({ message, count: 1 }) }

type Skip = 'no usage' | 'no request time' | 'zero tokens'
/** The result of reading one `gen_metadata` row; `usageFields` lists the ModelUsageStats field numbers present. */
export type ParsedRow = { event: UsageEvent; skipped: null; usageFields: number[]; hasResponseId: boolean } | { event: null; skipped: Skip; usageFields: number[]; hasResponseId: boolean }

/**
 * Reads one `gen_metadata` row (one model request). Antigravity reports `input_tokens` without
 * cache reads and writes, and `output_tokens` including thinking tokens. Only token counts, the
 * model ID, the response ID, and the request time are read. Throws on a malformed protobuf.
 */
export function parseAntigravityRow(data: Uint8Array, conversationId: string, relativeFile: string, index: number): ParsedRow {
  const chatModel = message(decode(data), FIELD.chatModel)
  const usage = chatModel && message(chatModel, FIELD.usage)
  if (!chatModel || !usage) return { event: null, skipped: 'no usage', usageFields: [], hasResponseId: false }
  const usageFields = [...new Set(usage.map((field) => field.number))].sort((left, right) => left - right)
  const responseId = shortText(usage, FIELD.responseId, /^[A-Za-z0-9_-]{1,100}$/)
  const skip = (skipped: Skip): ParsedRow => ({ event: null, skipped, usageFields, hasResponseId: responseId !== null })
  const createdAt = message(message(chatModel, FIELD.chatStart) ?? [], FIELD.createdAt)
  const seconds = createdAt ? count(createdAt, FIELD.seconds) : 0
  if (!createdAt || seconds === 0) return skip('no request time')
  const occurredAt = new Date(seconds * 1000 + Math.floor(count(createdAt, FIELD.nanos) / 1e6)).toISOString()
  const uncachedInput = count(usage, FIELD.inputTokens)
  const cacheRead = count(usage, FIELD.cacheReadTokens)
  const cacheWrite = count(usage, FIELD.cacheWriteTokens)
  const thinking = count(usage, FIELD.thinkingOutputTokens)
  const output = Math.max(count(usage, FIELD.outputTokens), thinking + count(usage, FIELD.responseOutputTokens))
  const inputTokens = uncachedInput + cacheRead + cacheWrite
  if (inputTokens + output === 0) return skip('zero tokens')
  const model = shortText(chatModel, FIELD.responseModel, MODEL_ID) ?? 'Unknown'
  const event: UsageEvent = {
    eventId: hash('antigravity', conversationId, responseId ?? `index:${index}`),
    sourceId: SOURCE_ID,
    sessionId: conversationId,
    occurredAt,
    relativeFile,
    byteOffset: index,
    parserVersion: PARSER_VERSION,
    model,
    inputTokens,
    outputTokens: output,
    cachedInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
    reasoningOutputTokens: thinking,
    totalTokens: inputTokens + output
  }
  return { event, skipped: null, usageFields, hasResponseId: responseId !== null }
}

function conversationFiles(root: string): string[] {
  try {
    return readdirSync(root).filter((name) => CONVERSATION_FILE.test(name) && lstatSync(join(root, name)).isFile()).sort()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Size and modification time of the database and its write-ahead log; any change rereads the file. */
function fileSignature(file: string): string {
  const part = (path: string): string => { try { const stat = lstatSync(path); return `${stat.size}:${stat.mtimeMs}` } catch { return '-' } }
  return `${PARSER_VERSION}|${part(file)}|${part(`${file}-wal`)}`
}

/** Reads the `gen_metadata` rows of one conversation; the `steps` table holds the conversation content and is never read. */
function readRows(file: string): Array<{ idx: number; data: Uint8Array }> {
  const database = new Database(file, { readonly: true, fileMustExist: true, timeout: 2000 })
  try {
    return database.prepare('SELECT idx, data FROM gen_metadata WHERE data IS NOT NULL ORDER BY idx').all() as Array<{ idx: number; data: Uint8Array }>
  } finally {
    database.close()
  }
}

function readConversation(file: string, conversationId: string, relativeFile: string, warnings: Warning[]): UsageEvent[] {
  const events = new Map<string, UsageEvent>()
  for (const row of readRows(file)) {
    try {
      const { event } = parseAntigravityRow(row.data, conversationId, relativeFile, row.idx)
      if (event) events.set(event.eventId, event)
    } catch {
      warn(warnings, 'Skipped malformed Antigravity usage record.')
    }
  }
  return [...events.values()]
}

const UNREADABLE_CODES = new Set(['EACCES', 'EPERM', 'SQLITE_CANTOPEN', 'SQLITE_BUSY', 'SQLITE_NOTADB', 'SQLITE_CORRUPT', 'SQLITE_ERROR'])
const unreadableCode = (error: unknown): string | null => { const code = (error as NodeJS.ErrnoException).code; return typeof code === 'string' && UNREADABLE_CODES.has(code) ? code : null }

export function scanAntigravity(db: IngestionStore, root: string): { files: number; events: number; warnings: Warning[]; status: SourceStatus } {
  const warnings: Warning[] = []
  const names = conversationFiles(root)
  let events = 0
  let unreadable = 0
  for (const name of names) {
    const conversationId = CONVERSATION_FILE.exec(name)![1].toLowerCase()
    const file = join(root, name)
    const signature = fileSignature(file)
    if (db.getFileSignature(SOURCE_ID, name) === signature) continue
    try {
      const parsed = readConversation(file, conversationId, name, warnings)
      events += db.reconcileSnapshot(SOURCE_ID, name, 0, parsed)
      db.setFileSignature(SOURCE_ID, name, signature)
    } catch (error) {
      if (!unreadableCode(error)) throw error
      unreadable += 1
    }
  }
  if (unreadable > 0) warnings.push({ message: `Skipped ${unreadable} unreadable Antigravity conversation database${unreadable === 1 ? '' : 's'}.`, count: unreadable })
  return { files: names.length, events, warnings, status: names.length === 0 ? 'not found' : 'healthy' }
}

const tally = (counts: Map<string, number>, key: string, amount = 1): void => { counts.set(key, (counts.get(key) ?? 0) + amount) }
const listCounts = (counts: Map<string, number>): string => counts.size === 0 ? 'none' : [...counts].sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key} ×${value}`).join(', ')

/** The language server version from the newest `agy` log, read from its first lines only. */
function agyVersion(root: string): string {
  const logs = join(root, '..', 'log')
  try {
    const newest = readdirSync(logs).filter((name) => /^cli-\d{8}_\d{6}\.log$/.test(name)).sort().at(-1)
    if (!newest) return 'unknown'
    const handle = openSync(join(logs, newest), 'r')
    try {
      const buffer = Buffer.alloc(8192)
      const head = buffer.subarray(0, readSync(handle, buffer, 0, buffer.length, 0)).toString('utf8')
      return /Language server version: (\d+(?:\.\d+){1,3})\b/.exec(head)?.[1] ?? 'unknown'
    } finally {
      closeSync(handle)
    }
  } catch {
    return 'unknown'
  }
}

/**
 * Facts for problem reports: how many databases and requests were read or skipped and why, which
 * usage fields appear (a format change shows up here), models, and token totals to compare with
 * the stored events. No conversation IDs, content, or paths.
 */
export function antigravityDetails(root: string): Array<{ label: string; value: string | number }> {
  const names = conversationFiles(root)
  const unreadable = new Map<string, number>()
  const skipped = new Map<string, number>()
  const usageFields = new Map<string, number>()
  const models = new Map<string, number>()
  let read = 0
  let rows = 0
  let requests = 0
  let withoutResponseId = 0
  let malformed = 0
  let withWal = 0
  let input = 0
  let cached = 0
  let output = 0
  let reasoning = 0
  let newest: string | null = null
  for (const name of names) {
    const file = join(root, name)
    try { if (lstatSync(`${file}-wal`).size > 0) withWal += 1 } catch { /* no write-ahead log */ }
    let fileRows: Array<{ idx: number; data: Uint8Array }>
    try {
      fileRows = readRows(file)
    } catch (error) {
      tally(unreadable, unreadableCode(error) ?? 'OTHER')
      continue
    }
    read += 1
    rows += fileRows.length
    for (const row of fileRows) {
      let parsed: ParsedRow
      try { parsed = parseAntigravityRow(row.data, 'diagnostics', name, row.idx) } catch { malformed += 1; continue }
      if (parsed.usageFields.length > 0) tally(usageFields, parsed.usageFields.join(','))
      if (!parsed.event) { tally(skipped, parsed.skipped); continue }
      requests += 1
      if (!parsed.hasResponseId) withoutResponseId += 1
      tally(models, parsed.event.model)
      input += parsed.event.inputTokens ?? 0
      cached += parsed.event.cachedInputTokens ?? 0
      output += parsed.event.outputTokens ?? 0
      reasoning += parsed.event.reasoningOutputTokens ?? 0
      if (!newest || parsed.event.occurredAt > newest) newest = parsed.event.occurredAt
    }
  }
  if (malformed > 0) tally(skipped, 'malformed', malformed)
  return [
    { label: 'agy version (from log)', value: agyVersion(root) },
    { label: 'conversation databases', value: `${names.length} found · ${read} read · ${withWal} with pending WAL` },
    { label: 'unreadable databases', value: listCounts(unreadable) },
    { label: 'gen_metadata rows', value: `${rows} · ${requests} requests with usage · ${withoutResponseId} without response ID` },
    { label: 'skipped rows', value: listCounts(skipped) },
    { label: 'usage field sets', value: listCounts(usageFields) },
    { label: 'models', value: listCounts(models) },
    { label: 'tokens in files', value: `input ${input} (cache read ${cached}) · output ${output} (reasoning ${reasoning})` },
    { label: 'newest request', value: newest ?? 'none' }
  ]
}

export const antigravityProvider: ProviderModule = {
  id: 'antigravity',
  definition: SOURCE_DEFINITION,
  discover: ({ home }) => [{
    ...SOURCE_DEFINITION,
    parserVersion: PARSER_VERSION,
    root: join(home, '.gemini', 'antigravity-cli', 'conversations'),
    scan: scanAntigravity,
    countFiles: (root) => conversationFiles(root).length,
    details: antigravityDetails
  }]
}
export { PARSER_VERSION, SOURCE_ID }
