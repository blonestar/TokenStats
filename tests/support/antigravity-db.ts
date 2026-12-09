import Database from 'better-sqlite3'

/** Builds Antigravity CLI conversation databases with the table layout and protobuf field numbers of real files. */

type Value = number | string | Uint8Array | Value[] | { [field: number]: Value }

function varint(value: number | bigint): number[] {
  let rest = BigInt(value)
  const bytes: number[] = []
  do {
    const byte = Number(rest & 0x7fn)
    rest >>= 7n
    bytes.push(rest > 0n ? byte | 0x80 : byte)
  } while (rest > 0n)
  return bytes
}

export function encode(message: { [field: number]: Value }): Uint8Array {
  const out: number[] = []
  const write = (field: number, value: Value): void => {
    if (Array.isArray(value)) { for (const item of value) write(field, item); return }
    if (typeof value === 'number') { out.push(...varint((field << 3) | 0), ...varint(value)); return }
    const bytes = typeof value === 'string' ? Buffer.from(value) : value instanceof Uint8Array ? value : encode(value)
    out.push(...varint((field << 3) | 2), ...varint(bytes.length), ...bytes)
  }
  for (const [field, value] of Object.entries(message)) write(Number(field), value)
  return Uint8Array.from(out)
}

export type Request = {
  at: string
  model?: string
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
  thinking?: number
  responseId?: string
}

/** One `gen_metadata.data` value: CortexStepGeneratorMetadata with ChatModelMetadata and ModelUsageStats. */
export function generatorMetadata(request: Request): Uint8Array {
  const millis = Date.parse(request.at)
  const thinking = request.thinking ?? 0
  const usage: { [field: number]: Value } = { 1: 1071, 2: request.input, 3: request.output, 6: 24, 8: { 1: 'sessionID', 2: 'session-key' }, 9: thinking, 10: request.output - thinking }
  if (request.cacheWrite) usage[4] = request.cacheWrite
  if (request.cacheRead) usage[5] = request.cacheRead
  if (request.responseId) usage[11] = request.responseId
  const chatModel: { [field: number]: Value } = {
    1: 'SYSTEM PROMPT CONTENT',
    3: 1071,
    4: usage,
    9: { 1: 0, 4: { 1: Math.floor(millis / 1000), 2: (millis % 1000) * 1e6 } },
    17: { 2: usage, 4: 'trace' },
    20: [{ 1: 'request_id', 2: 'request' }],
    21: 'Display Name (High)'
  }
  if (request.model) chatModel[19] = request.model
  return encode({ 1: chatModel, 2: Uint8Array.from([2]), 4: 'execution-id', 9: 'PROMPT DEBUG CONTENT' })
}

export function writeConversation(file: string, requests: readonly (Request | Uint8Array)[]): void {
  const db = new Database(file)
  db.exec(`CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, step_payload blob);
    CREATE TABLE IF NOT EXISTS gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0);
    DELETE FROM gen_metadata;`)
  db.prepare('INSERT OR REPLACE INTO steps VALUES (0, 14, ?)').run(Buffer.from('USER PROMPT CONTENT'))
  const insert = db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)')
  requests.forEach((request, index) => {
    const data = request instanceof Uint8Array ? request : generatorMetadata(request)
    insert.run(index, Buffer.from(data), data.length)
  })
  db.close()
}
