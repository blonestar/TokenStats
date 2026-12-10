import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TokenDatabase } from '../src/main/database'
import { providerMigrations, sourceDefinitions } from '../src/main/providers/registry'
import { loadSourceSettings, parseSourceSettings, saveSourceSettings, SOURCE_SETTINGS_FILE_NAME } from '../src/main/source-settings'
import type { UsageEvent } from '../src/main/ingestion/contracts'

const directories: string[] = []
const databases: TokenDatabase[] = []
const tempDirectory = (): string => { const directory = mkdtempSync(join(tmpdir(), 'tokenstats-source-settings-')); directories.push(directory); return directory }
afterEach(() => {
  while (databases.length) databases.pop()!.close()
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true })
})

const [codex, claude, copilot, antigravity] = sourceDefinitions.map((source) => source.sourceId)
const now = new Date('2026-09-23T12:00:00Z')
const event = (sourceId: string, eventId: string, totalTokens: number, model: string): UsageEvent => ({ eventId, sourceId, sessionId: `${sourceId}-session`, occurredAt: '2026-09-23T10:00:00.000Z', relativeFile: 'file-a', byteOffset: 0, parserVersion: 'test', model, inputTokens: totalTokens - 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0, totalTokens })

function seededDatabase(): TokenDatabase {
  const db = new TokenDatabase(join(tempDirectory(), 'usage.sqlite'), sourceDefinitions, providerMigrations)
  databases.push(db)
  db.writeFile(codex, 'file-a', 1, [event(codex, 'codex-1', 100, 'gpt-5.6-sol')])
  db.writeFile(claude, 'file-a', 1, [event(claude, 'claude-1', 20, 'claude-opus-5-5')])
  db.writeFile(copilot, 'file-a', 1, [event(copilot, 'copilot-1', 3, 'Unknown')])
  return db
}

describe('source settings', () => {
  it('shows and includes every source by default', () => {
    expect(loadSourceSettings(tempDirectory())).toEqual({ hiddenSourceIds: [], excludedSourceIds: [] })
  })

  it('persists validated settings atomically under userData', () => {
    const directory = tempDirectory()
    saveSourceSettings(directory, { hiddenSourceIds: [copilot], excludedSourceIds: [claude] })
    expect(existsSync(join(directory, SOURCE_SETTINGS_FILE_NAME))).toBe(true)
    expect(loadSourceSettings(directory, [codex, claude, copilot])).toEqual({ hiddenSourceIds: [copilot], excludedSourceIds: [claude] })
  })

  it('falls back to defaults for a corrupt settings file', () => {
    const directory = tempDirectory()
    writeFileSync(join(directory, SOURCE_SETTINGS_FILE_NAME), '{not json')
    expect(loadSourceSettings(directory)).toEqual({ hiddenSourceIds: [], excludedSourceIds: [] })
  })

  it('starts an off-by-default source hidden and excluded until the user saves a choice for it', () => {
    const directory = tempDirectory()
    const known = [codex, claude, copilot, antigravity]
    const off = { hiddenSourceIds: [antigravity], excludedSourceIds: [antigravity] }
    expect(loadSourceSettings(directory, known, [antigravity])).toEqual(off)
    // A file written before the source existed has no record of it, so the source still starts off.
    writeFileSync(join(directory, SOURCE_SETTINGS_FILE_NAME), JSON.stringify({ hiddenSourceIds: [copilot], excludedSourceIds: [] }))
    expect(loadSourceSettings(directory, known, [antigravity])).toEqual({ hiddenSourceIds: [copilot, antigravity], excludedSourceIds: [antigravity] })
    // Turning it on is kept across restarts.
    saveSourceSettings(directory, { hiddenSourceIds: [], excludedSourceIds: [] }, known)
    expect(loadSourceSettings(directory, known, [antigravity])).toEqual({ hiddenSourceIds: [], excludedSourceIds: [] })
    saveSourceSettings(directory, off, known)
    expect(loadSourceSettings(directory, known, [antigravity])).toEqual(off)
  })

  it('marks only the experimental Antigravity CLI source as off by default', () => {
    expect(sourceDefinitions.filter((source) => source.offByDefault).map((source) => source.sourceId)).toEqual([antigravity])
  })

  it('rejects malformed input, deduplicates IDs, and drops unknown sources', () => {
    expect(parseSourceSettings(null)).toBeNull()
    expect(parseSourceSettings({ hiddenSourceIds: 'codex', excludedSourceIds: [] })).toBeNull()
    expect(parseSourceSettings({ hiddenSourceIds: [1], excludedSourceIds: [] })).toBeNull()
    expect(parseSourceSettings({ hiddenSourceIds: [] })).toBeNull()
    expect(parseSourceSettings({ hiddenSourceIds: [codex, codex, 'gone'], excludedSourceIds: [claude] }, [codex, claude])).toEqual({ hiddenSourceIds: [codex], excludedSourceIds: [claude] })
  })
})

describe('dashboard source filtering', () => {
  it('counts every source when nothing is hidden or excluded', () => {
    const dashboard = seededDatabase().dashboard('thisMonth', now)
    expect(dashboard.totals.totalTokens).toBe(123)
    expect(dashboard.eventCount).toBe(3)
    expect(dashboard.sources.map(({ sourceId, visible, included }) => ({ sourceId, visible, included }))).toEqual([codex, claude, copilot, 'antigravity-current-user'].map((sourceId) => ({ sourceId, visible: true, included: true })))
  })

  it('leaves excluded and hidden sources out of totals, cost, trends, and models', () => {
    const db = seededDatabase()
    const all = db.dashboard('thisMonth', now)
    const dashboard = db.dashboard('thisMonth', now, { hiddenSourceIds: [copilot], excludedSourceIds: [claude] })
    expect(dashboard.totals.totalTokens).toBe(100)
    expect(dashboard.eventCount).toBe(1)
    expect(dashboard.sessionCount).toBe(1)
    expect(dashboard.modelTotals.map((model) => model.sourceId)).toEqual([codex])
    expect(new Set(dashboard.trend.map((row) => row.sourceId))).toEqual(new Set([codex]))
    expect(dashboard.categories.find((category) => category.category === 'Input')?.tokens).toBe(99)
    expect(dashboard.estimatedCost.totalEvents).toBe(1)
    expect(dashboard.estimatedCost.amountUsd).not.toBe(all.estimatedCost.amountUsd)
    expect(dashboard.sources.find((source) => source.sourceId === copilot)).toMatchObject({ visible: false, included: true })
    expect(dashboard.sources.find((source) => source.sourceId === claude)).toMatchObject({ visible: true, included: false })
  })

  it('returns an empty dashboard when every source is excluded', () => {
    const dashboard = seededDatabase().dashboard('thisMonth', now, { hiddenSourceIds: [], excludedSourceIds: [codex, claude, copilot] })
    expect(dashboard.eventCount).toBe(0)
    expect(dashboard.totals.totalTokens).toBe(0)
    expect(dashboard.modelTotals).toEqual([])
  })

  it('applies the same filter to the tray summary', () => {
    const db = seededDatabase()
    expect(db.traySummary(now)).toMatchObject({ todayTokens: 123, monthTokens: 123, eventCount: 3 })
    expect(db.traySummary(now, { hiddenSourceIds: [codex], excludedSourceIds: [copilot] })).toMatchObject({ todayTokens: 20, monthTokens: 20, eventCount: 1 })
  })
})
