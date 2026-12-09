import { closeSync, openSync, readSync } from 'node:fs'

/** A provider fact for problem reports: counts, versions, field names, or error codes only. */
export type Detail = { label: string; value: string | number }

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.:/[\]-]{0,59}$/

/** A version, model, or field name as reported; anything else becomes `other` so no free text reaches a report. */
export const safeName = (value: unknown): string => typeof value === 'string' && SAFE_NAME.test(value) ? value : 'other'

export const errorCode = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(code) ? code : 'OTHER'
}

export const tally = (counts: Map<string, number>, key: string, amount = 1): void => { counts.set(key, (counts.get(key) ?? 0) + amount) }

/** `name ×count` pairs, most frequent first; the rest are summarized so a value stays short. */
export function listCounts(counts: Map<string, number>, limit = 6): string {
  if (counts.size === 0) return 'none'
  const sorted = [...counts].sort(([leftName, left], [rightName, right]) => right - left || leftName.localeCompare(rightName))
  const shown = sorted.slice(0, limit).map(([key, value]) => `${key} ×${value}`)
  return sorted.length > limit ? `${shown.join(', ')}, +${sorted.length - limit} more` : shown.join(', ')
}

/**
 * How a usage object differs from what the parser reads: unknown token fields (`+name`, which may hold usage the
 * parser misses) and missing required fields (`-name`). `known fields` means no drift.
 */
export function usageFieldSet(usage: Record<string, unknown>, known: ReadonlySet<string>, required: readonly string[]): string {
  const added = Object.keys(usage).filter((key) => !known.has(key) && /tokens?(_?count)?$/i.test(key)).map((key) => `+${safeName(key)}`)
  const missing = required.filter((key) => usage[key] === undefined).map((key) => `-${key}`)
  return added.length + missing.length === 0 ? 'known fields' : [...added, ...missing].sort().join(' ')
}

/** Token sums in the stored-event shape, so a report can set them next to the stored totals. */
export type TokenSums = { input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number }
export const emptySums = (): TokenSums => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 })
export const formatSums = (sums: TokenSums): string => `input ${sums.input} (cache read ${sums.cacheRead}, cache write ${sums.cacheWrite}) · output ${sums.output} (reasoning ${sums.reasoning})`

/** Bytes `[start, start + length)` of a file, clamped to its size. */
export function readRange(file: string, start: number, length: number): Buffer {
  const buffer = Buffer.allocUnsafe(Math.max(0, length))
  const descriptor = openSync(file, 'r')
  try { return buffer.subarray(0, readSync(descriptor, buffer, 0, buffer.length, Math.max(0, start))) } finally { closeSync(descriptor) }
}

/** Complete lines of a buffer; a partial first line (a tail read) and a partial last line are dropped. */
export function completeLines(buffer: Buffer, startsMidLine: boolean): string[] {
  const end = buffer.lastIndexOf(10)
  if (end < 0) return []
  const start = startsMidLine ? buffer.indexOf(10) + 1 : 0
  return start > end ? [] : buffer.subarray(start, end).toString('utf8').split('\n')
}
