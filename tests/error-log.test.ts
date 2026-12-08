import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ErrorLog, summarizeError } from '../src/main/error-log'
import { TokenDatabase } from '../src/main/database'
import { scanAllSources } from '../src/main/scan'
import type { ErrorSummary } from '../src/shared/contracts'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })
const temporary = (): string => { const directory = mkdtempSync(join(tmpdir(), 'tokenstats-errors-')); directories.push(directory); return directory }

function fsError(): Error {
  const error = Object.assign(new Error("EPERM: operation not permitted, scandir 'C:\\Users\\Alice\\.claude\\projects\\acme-secret'"), { code: 'EPERM', syscall: 'scandir', errno: -4048, path: 'C:\\Users\\Alice\\.claude\\projects\\acme-secret' })
  error.stack = [
    `Error: ${error.message}`,
    '    at Object.readdirSync (node:fs:1507:26)',
    '    at visit (C:\\Users\\Alice\\AppData\\Local\\Programs\\TokenStats\\resources\\app.asar\\out\\main\\scan-CahF5nGh.js:54:118)',
    '    at /home/alice/acme-secret/out/main/index.js:12:5',
    '    at weird frame without location'
  ].join('\n')
  return error
}

describe('error summaries', () => {
  it('keeps the type, code, system call, and bundle locations but no message, path, or user name', () => {
    const summary = summarizeError(fsError())
    expect(summary).toEqual({ name: 'Error', code: 'EPERM', syscall: 'scandir', exitCode: null, frames: ['Object.readdirSync (node:fs:1507:26)', 'visit (scan-CahF5nGh.js:54:118)', '(index.js:12:5)'] })
    const text = JSON.stringify(summary)
    for (const secret of ['Alice', 'alice', 'acme-secret', 'operation not permitted', 'AppData']) expect(text).not.toContain(secret)
  })

  it('drops the message of a parse error, which quotes the source text', () => {
    let parseError: unknown
    try { JSON.parse('{"prompt":"CLAUDE-PROMPT-SENTINEL"') } catch (error) { parseError = error }
    const summary = summarizeError(parseError)
    expect(summary.name).toBe('SyntaxError')
    expect(JSON.stringify(summary)).not.toContain('SENTINEL')
  })

  it('accepts unusual thrown values without failing', () => {
    expect(summarizeError('plain string')).toEqual({ name: 'Error', code: null, syscall: null, exitCode: null, frames: [] })
    expect(summarizeError({ name: 'bad name with spaces', code: 'not a code!' }).name).toBe('Error')
    expect(summarizeError({ name: 'RenderProcessGone', code: 'crashed' }, 133)).toMatchObject({ name: 'RenderProcessGone', code: 'crashed', exitCode: 133 })
  })
})

describe('error log', () => {
  it('merges a recurring failure into one entry and keeps the newest first', () => {
    const file = join(temporary(), 'error-log.json')
    let now = new Date('2026-12-01T10:00:00Z')
    const log = new ErrorLog(file, () => now)
    const failure = summarizeError(fsError())
    log.record('scan', failure, 'claude-current-user')
    now = new Date('2026-12-01T10:05:00Z')
    log.record('main', summarizeError(new TypeError('x')))
    now = new Date('2026-12-08T10:00:00Z')
    for (let index = 0; index < 1000; index += 1) log.record('scan', failure, 'claude-current-user')
    const entries = new ErrorLog(file).entries()
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ area: 'scan', sourceId: 'claude-current-user', code: 'EPERM', count: 1001, firstAt: '2026-12-01T10:00:00.000Z', lastAt: '2026-12-08T10:00:00.000Z' })
    expect(entries[1]).toMatchObject({ area: 'main', name: 'TypeError', count: 1 })
  })

  it('keeps at most 30 distinct entries, so the file stays small', () => {
    const file = join(temporary(), 'error-log.json')
    const log = new ErrorLog(file)
    const long = 'f'.repeat(60)
    for (let index = 0; index < 500; index += 1) {
      const summary: ErrorSummary = { name: 'Error', code: `CODE_${index}`, syscall: 'scandir', exitCode: null, frames: Array.from({ length: 5 }, () => `${long} (${'b'.repeat(57)}.js:9999:9999)`) }
      log.record('scan', summary, 'codex-current-user')
    }
    expect(log.entries()).toHaveLength(30)
    expect(log.entries()[0].code).toBe('CODE_499')
    expect(statSync(file).size).toBeLessThan(32 * 1024)
  })

  it('ignores a corrupt or tampered file', () => {
    const directory = temporary()
    const corrupt = join(directory, 'corrupt.json')
    writeFileSync(corrupt, '{not json')
    expect(new ErrorLog(corrupt).entries()).toEqual([])
    const tampered = join(directory, 'tampered.json')
    writeFileSync(tampered, JSON.stringify([{ area: 'scan', firstAt: '2026-12-01T00:00:00Z', lastAt: '2026-12-01T00:00:00Z', count: 1, name: 'Error', code: 'EPERM', frames: ['C:\\Users\\Alice\\secret.txt', 'visit (scan.js:1:2)'], message: 'C:\\Users\\Alice' }, { area: 'unknown', firstAt: 'x' }]))
    expect(new ErrorLog(tampered).entries()).toEqual([{ name: 'Error', code: 'EPERM', syscall: null, exitCode: null, frames: ['visit (scan.js:1:2)'], area: 'scan', sourceId: null, firstAt: '2026-12-01T00:00:00Z', lastAt: '2026-12-01T00:00:00Z', count: 1 }])
  })

  it('does not throw when the log file cannot be written', () => {
    const log = new ErrorLog(join(temporary(), 'missing-folder', 'error-log.json'))
    expect(() => log.record('main', summarizeError(new Error('x')))).not.toThrow()
    expect(log.entries()).toHaveLength(1)
  })

  it('carries a sanitized failure from a failed source scan', () => {
    const directory = temporary()
    const database = new TokenDatabase(join(directory, 'usage.sqlite'))
    try {
      const result = scanAllSources(database, [{ sourceId: 'claude-current-user', providerId: 'claude', label: 'Claude Code', kind: 'claude', parserVersion: 'v', root: '/unused', countFiles: () => 0, scan: () => { throw fsError() } }])
      expect(result.sources[0]).toMatchObject({ status: 'error', failure: { name: 'Error', code: 'EPERM', syscall: 'scandir' } })
      expect(JSON.stringify(result)).not.toContain('Alice')
    } finally {
      database.close()
    }
    expect(readFileSync(join(directory, 'usage.sqlite')).length).toBeGreaterThan(0)
  })
})
