import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { ErrorLogArea, ErrorLogEntry, ErrorSummary } from '../shared/contracts'

// A recurring failure updates its existing entry; 30 entries of at most five short frames keep the file under 32 KB.
const MAX_ENTRIES = 30
const MAX_FRAMES = 5
const AREAS: readonly ErrorLogArea[] = ['scan', 'scan-worker', 'reset', 'main', 'renderer', 'gpu']
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/
const CODE = /^[A-Za-z][A-Za-z0-9_-]{1,40}$/
const SYSCALL = /^[a-z_]{1,24}$/
const FUNCTION = /^[\w.$<> [\]]{1,60}$/
const FILE = /^[\w.:-]{1,60}$/
const STORED_FRAME = /^(?:[\w.$<> [\]]{1,60} )?\([\w.:-]{1,60}:\d+:\d+\)$/
const STACK_FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/

const pick = (value: unknown, pattern: RegExp): string | null => typeof value === 'string' && pattern.test(value) ? value : null

// Keeps only the function name and the bundle file name of each frame; folders, and with them the user name, are dropped.
function frames(stack: unknown): string[] {
  if (typeof stack !== 'string') return []
  return stack.split('\n').flatMap((line) => {
    const match = STACK_FRAME.exec(line)
    if (!match) return []
    const file = match[2].split(/[\\/]/).at(-1) ?? ''
    if (!FILE.test(file)) return []
    const name = match[1] && FUNCTION.test(match[1]) ? `${match[1]} ` : ''
    return [`${name}(${file}:${match[3]}:${match[4]})`]
  }).slice(0, MAX_FRAMES)
}

/**
 * Reduces an error to its type, code, system call, and code locations. The message is dropped because Node and
 * V8 messages can quote file paths or the text that failed to parse.
 */
export function summarizeError(error: unknown, exitCode: number | null = null): ErrorSummary {
  const value = (typeof error === 'object' && error !== null ? error : {}) as { name?: unknown; code?: unknown; syscall?: unknown; stack?: unknown }
  return { name: pick(value.name, NAME) ?? 'Error', code: pick(value.code, CODE), syscall: pick(value.syscall, SYSCALL), exitCode: Number.isSafeInteger(exitCode) ? exitCode : null, frames: frames(value.stack) }
}

/** A short, path-free label for messages shown to the user: the error code (`EACCES`, `SQLITE_CANTOPEN`) or else its type. */
export function errorLabel(error: unknown): string {
  const summary = summarizeError(error)
  return summary.code ?? summary.name
}

/** Rebuilds a throwable from a summary sent across the worker boundary, so `summarizeError` reads the same fields back. */
export function errorFromSummary(summary: ErrorSummary): Error {
  const error = Object.assign(new Error('Scan worker failed.'), { code: summary.code ?? undefined, syscall: summary.syscall ?? undefined })
  error.name = summary.name
  error.stack = [`${summary.name}: Scan worker failed.`, ...summary.frames.map((frame) => `    at ${frame.startsWith('(') ? frame.slice(1, -1) : frame}`)].join('\n')
  return error
}

function parseEntry(value: unknown): ErrorLogEntry | null {
  if (typeof value !== 'object' || value === null) return null
  const entry = value as Record<string, unknown>
  const area = AREAS.find((candidate) => candidate === entry.area)
  const time = (field: unknown): string | null => typeof field === 'string' && !Number.isNaN(Date.parse(field)) ? field : null
  const firstAt = time(entry.firstAt)
  const lastAt = time(entry.lastAt)
  if (!area || !firstAt || !lastAt || !Number.isSafeInteger(entry.count) || (entry.count as number) < 1) return null
  const summary = summarizeError({ name: entry.name, code: entry.code, syscall: entry.syscall }, typeof entry.exitCode === 'number' ? entry.exitCode : null)
  const storedFrames = Array.isArray(entry.frames) ? entry.frames.filter((frame): frame is string => typeof frame === 'string' && STORED_FRAME.test(frame)).slice(0, MAX_FRAMES) : []
  return { ...summary, frames: storedFrames, area, sourceId: pick(entry.sourceId, /^[a-z0-9-]{1,64}$/), firstAt, lastAt, count: entry.count as number }
}

const signature = (entry: Pick<ErrorLogEntry, 'area' | 'sourceId' | 'name' | 'code' | 'syscall' | 'frames'>): string => JSON.stringify([entry.area, entry.sourceId, entry.name, entry.code, entry.syscall, entry.frames[0] ?? null])

/** Persists critical failures (scan, worker, reset, main-process, and renderer crashes) for problem reports. */
export class ErrorLog {
  private items: ErrorLogEntry[]

  constructor(private readonly file: string, private readonly now: () => Date = () => new Date()) {
    this.items = this.load()
  }

  private load(): ErrorLogEntry[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      return Array.isArray(parsed) ? parsed.map(parseEntry).filter((entry): entry is ErrorLogEntry => entry !== null).slice(0, MAX_ENTRIES) : []
    } catch {
      return []
    }
  }

  record(area: ErrorLogArea, summary: ErrorSummary, sourceId: string | null = null): void {
    const at = this.now().toISOString()
    const candidate = { ...summary, area, sourceId }
    const existing = this.items.find((entry) => signature(entry) === signature(candidate))
    const entry: ErrorLogEntry = existing ? { ...existing, ...candidate, lastAt: at, count: existing.count + 1 } : { ...candidate, firstAt: at, lastAt: at, count: 1 }
    this.items = [entry, ...this.items.filter((item) => item !== existing)].slice(0, MAX_ENTRIES)
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.items))
      renameSync(`${this.file}.tmp`, this.file)
    } catch {
      // Logging must never break the action that failed; the entry stays in memory for this session.
    }
  }

  entries(): ErrorLogEntry[] {
    return this.items.map((entry) => ({ ...entry, frames: [...entry.frames] }))
  }
}
