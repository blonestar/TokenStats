import { describe, expect, it } from 'vitest'
import Ajv from 'ajv/dist/2020.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SOURCE_ID as CLAUDE_SOURCE_ID } from '../src/main/claude'
import { SOURCE_ID as CODEX_SOURCE_ID } from '../src/main/codex'
import { estimateEventCost, selectLatestSnapshotForSource, summarizeCosts } from '../src/main/pricing'

const catalog = JSON.parse(readFileSync(join(__dirname, '..', 'pricing', 'api-pricing.json'), 'utf8'))
const schema = JSON.parse(readFileSync(join(__dirname, '..', 'pricing', 'api-pricing.schema.json'), 'utf8'))

const event = (overrides: Partial<Parameters<typeof estimateEventCost>[0]> = {}): Parameters<typeof estimateEventCost>[0] => ({
  sourceId: CODEX_SOURCE_ID,
  model: 'gpt-5.6-sol',
  occurredAt: '2026-08-12T10:00:00.000Z',
  inputTokens: 100,
  outputTokens: 25,
  cachedInputTokens: 5,
  cacheWriteInputTokens: null,
  reasoningOutputTokens: 7,
  ...overrides
})

describe('pricing estimates', () => {
  it('selects the latest reviewed snapshot when multiple snapshots map one source', () => {
    const snapshots = [
      { id: 'codex-2026-01', sourceIds: ['codex-current-user'], verifiedAt: '2026-01-01', effectiveFrom: null },
      { id: 'codex-2026-08', sourceIds: ['codex-current-user'], verifiedAt: '2026-08-11', effectiveFrom: '2026-08-01' }
    ] as const
    expect(selectLatestSnapshotForSource(snapshots, 'codex-current-user')?.id).toBe('codex-2026-08')
    expect(selectLatestSnapshotForSource(snapshots, 'unknown-source')).toBeUndefined()
  })

  it('applies a snapshot only to usage on or after its effective UTC date', () => {
    const snapshots = [
      { id: 'promo', sourceIds: ['codex-current-user'], verifiedAt: '2026-09-23', effectiveFrom: null },
      { id: 'standard', sourceIds: ['codex-current-user'], verifiedAt: '2026-12-08', effectiveFrom: '2026-12-01' }
    ] as const
    expect(selectLatestSnapshotForSource(snapshots, 'codex-current-user', undefined, '2026-11-30T23:59:59.999Z')?.id).toBe('promo')
    expect(selectLatestSnapshotForSource(snapshots, 'codex-current-user', undefined, '2026-12-01T00:00:00.000Z')?.id).toBe('standard')
  })

  it('validates the complete pricing catalog against its JSON Schema', () => {
    const ajv = new Ajv({ allErrors: true, strict: false }).addFormat('uri', (value: string) => {
      try { return Boolean(new URL(value).protocol) } catch { return false }
    })
    const validator = ajv.compile(schema)
    expect(validator(catalog), validator.errors ? ajv.errorsText(validator.errors) : '').toBe(true)
    const invalidCatalog = JSON.parse(JSON.stringify(catalog))
    invalidCatalog.snapshots[0].sources[0].url = 'not-a-uri'
    expect(validator(invalidCatalog)).toBe(false)
  })

  it('includes the current and legacy Claude model prices, especially Opus 5.5', () => {
    const snapshot = catalog.snapshots.find((item: { id: string }) => item.id === 'anthropic-claude-code-2026-09-23')
    expect(snapshot.models).toHaveLength(18)
    expect(snapshot.models.find((model: { modelId: string }) => model.modelId === 'claude-opus-5-5')?.tiers[0].rates).toEqual({ inputTokens: 4, cachedInputTokens: 0.2, cacheWriteInputTokens: 5, cacheWriteOneHourInputTokens: 8, outputTokens: 20 })
    expect(snapshot.models.every((model: { tiers: Array<{ rates: { inputTokens?: number; cacheWriteOneHourInputTokens?: number } }> }) => model.tiers.every((tier) => tier.rates.cacheWriteOneHourInputTokens === tier.rates.inputTokens! * 2))).toBe(true)
  })

  it('prices a Codex event without double-counting cached or reasoning tokens', () => {
    expect(estimateEventCost(event())).toMatchObject({ amountUsd: 0.000882, snapshotId: 'openai-codex-2026-09-23' })
  })

  it('prices a complete Copilot provider-model event from the GitHub reference catalog', () => {
    expect(estimateEventCost(event({ sourceId: 'copilot-current-user', model: 'claude-sonnet-5', inputTokens: 100, cachedInputTokens: 5, outputTokens: 25, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.000441, snapshotId: 'github-copilot-2026-09-08' })
  })

  it('prices Claude Code Sonnet 5 with the Anthropic API-equivalent snapshot', () => {
    expect(estimateEventCost(event({ sourceId: CLAUDE_SOURCE_ID, model: 'claude-sonnet-5', inputTokens: 100, cachedInputTokens: 5, cacheWriteInputTokens: 10, outputTokens: 25, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.000446, snapshotId: 'anthropic-claude-code-2026-09-23' })
  })

  it('prices the new Claude Code Opus 5.5 model at current Anthropic rates', () => {
    expect(estimateEventCost(event({ sourceId: CLAUDE_SOURCE_ID, model: 'claude-opus-5-5', inputTokens: 100, cachedInputTokens: 10, cacheWriteInputTokens: 20, cacheWriteOneHourInputTokens: 20, outputTokens: 50, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.001442, snapshotId: 'anthropic-claude-code-2026-09-23' })
    expect(estimateEventCost(event({ sourceId: CLAUDE_SOURCE_ID, model: 'claude-opus-5-5', inputTokens: 100, cachedInputTokens: 10, cacheWriteInputTokens: 20, cacheWriteOneHourInputTokens: 21, outputTokens: 50, reasoningOutputTokens: null }))).toBeNull()
  })

  it('prices the new Claude Code Sonnet 5.5 model without hiding older Claude prices', () => {
    expect(estimateEventCost(event({ sourceId: CLAUDE_SOURCE_ID, model: 'claude-sonnet-5-5', inputTokens: 100, cachedInputTokens: 10, cacheWriteInputTokens: 20, cacheWriteOneHourInputTokens: 20, outputTokens: 50, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.000721, snapshotId: 'anthropic-claude-code-2026-11-12' })
    expect(estimateEventCost(event({ sourceId: CLAUDE_SOURCE_ID, model: 'claude-opus-5-5', inputTokens: 100, cachedInputTokens: 10, cacheWriteInputTokens: 20, cacheWriteOneHourInputTokens: 20, outputTokens: 50, reasoningOutputTokens: null }))?.snapshotId).toBe('anthropic-claude-code-2026-09-23')
  })

  it('prices the current Astra model and refreshed Sol rate', () => {
    expect(estimateEventCost(event({ model: 'gpt-6-astra', inputTokens: 100, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.00191, snapshotId: 'openai-codex-2026-09-23' })
    expect(estimateEventCost(event({ model: 'gpt-6-luna', inputTokens: 100, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.0000191, snapshotId: 'openai-codex-2026-09-23' })
    expect(estimateEventCost(event({ model: 'gpt-6-sol', inputTokens: 100, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.000382, snapshotId: 'openai-codex-2026-09-23' })
    expect(estimateEventCost(event({ inputTokens: 100, cachedInputTokens: 5, outputTokens: 25, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.000882, snapshotId: 'openai-codex-2026-09-23' })
  })

  it('prices GPT-6.1 Sol for Codex and Copilot models added in the 2026-09-30 snapshots', () => {
    expect(estimateEventCost(event({ model: 'gpt-6.1-sol', inputTokens: 100, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.000381, snapshotId: 'openai-codex-2026-11-12' })
    expect(estimateEventCost(event({ model: 'gpt-6-sol', inputTokens: 100, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null }))?.snapshotId).toBe('openai-codex-2026-09-23')
    const copilot = (model: string, output: number) => estimateEventCost(event({ sourceId: 'copilot-current-user', model, inputTokens: 100, cachedInputTokens: 10, outputTokens: output, reasoningOutputTokens: null }))
    expect(copilot('gpt-6.1-sol', 20)).toMatchObject({ amountUsd: 0.000381, snapshotId: 'github-copilot-2026-09-30' })
    expect(copilot('gpt-6-sol', 20)).toMatchObject({ amountUsd: 0.000382, snapshotId: 'github-copilot-2026-09-30' })
    expect(copilot('claude-sonnet-5.5', 25)).toMatchObject({ amountUsd: 0.000431, snapshotId: 'github-copilot-2026-11-12' })
    expect(copilot('claude-opus-5.5', 50)).toMatchObject({ amountUsd: 0.001362, snapshotId: 'github-copilot-2026-09-30' })
    expect(copilot('claude-sonnet-5', 25)?.snapshotId).toBe('github-copilot-2026-09-08')
  })

  it('prices models added in the 2026-11-12 snapshots and the corrected Sonnet 5.5 cache-hit rate', () => {
    const claude = (model: string, overrides: Partial<Parameters<typeof estimateEventCost>[0]> = {}) => estimateEventCost(event({ sourceId: CLAUDE_SOURCE_ID, model, inputTokens: 100, cachedInputTokens: 10, cacheWriteInputTokens: 20, cacheWriteOneHourInputTokens: 20, outputTokens: 50, reasoningOutputTokens: null, ...overrides }))
    expect(claude('claude-fable-5-2')).toMatchObject({ amountUsd: 0.002882, snapshotId: 'anthropic-claude-code-2026-11-12' })
    expect(claude('claude-mythos-5-2')).toMatchObject({ amountUsd: 0.002882, snapshotId: 'anthropic-claude-code-2026-11-12' })
    expect(claude('claude-fable-5-1')?.snapshotId).toBe('anthropic-claude-code-2026-09-23')
    const haiku = (inputTokens: number) => claude('claude-haiku-5-5', { inputTokens, cachedInputTokens: 0, cacheWriteInputTokens: 0, cacheWriteOneHourInputTokens: 0, outputTokens: 0 })?.amountUsd
    expect(haiku(100000)).toBeCloseTo(0.01, 12)
    expect(haiku(100001)).toBeCloseTo(0.0500005, 12)
    const terra = estimateEventCost(event({ model: 'gpt-6.1-terra', inputTokens: 100, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null }))
    expect(terra?.snapshotId).toBe('openai-codex-2026-11-12')
    expect(terra?.amountUsd).toBeCloseTo(0.0001905, 12)
    const copilot = (model: string, output: number) => estimateEventCost(event({ sourceId: 'copilot-current-user', model, inputTokens: 100, cachedInputTokens: 10, outputTokens: output, reasoningOutputTokens: null }))
    expect(copilot('claude-fable-5.2', 25)).toMatchObject({ amountUsd: 0.001722, snapshotId: 'github-copilot-2026-11-12' })
    expect(copilot('gpt-6.1-terra', 20)?.amountUsd).toBeCloseTo(0.0001905, 12)
    expect(copilot('claude-haiku-5.5', 0)?.snapshotId).toBe('github-copilot-2026-11-12')
    expect(copilot('gemini-4-carbon', 10)?.amountUsd).toBeCloseTo(0.000281, 12)
    expect(copilot('claude-opus-5.5', 50)?.snapshotId).toBe('github-copilot-2026-09-30')
  })

  it('prices models added in the 2026-11-25 snapshots without hiding older prices', () => {
    const codex = (model: string, inputTokens = 100, cachedInputTokens = 10, outputTokens = 20) => estimateEventCost(event({ model, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens: null }))
    expect(codex('gpt-6.2-astra')).toMatchObject({ amountUsd: 0.001524, snapshotId: 'openai-codex-2026-11-25' })
    expect(codex('gpt-6.2-astra', 272001, 0, 0)?.amountUsd).toBeCloseTo(4.352016, 9)
    expect(codex('gpt-6.2-sol')).toMatchObject({ amountUsd: 0.000381, snapshotId: 'openai-codex-2026-11-25' })
    expect(codex('gpt-6.1-sol')?.snapshotId).toBe('openai-codex-2026-11-12')
    const copilot = (model: string, output: number) => estimateEventCost(event({ sourceId: 'copilot-current-user', model, inputTokens: 100, cachedInputTokens: 10, outputTokens: output, reasoningOutputTokens: null }))
    expect(copilot('gpt-6.2-astra', 20)).toMatchObject({ amountUsd: 0.001524, snapshotId: 'github-copilot-2026-11-25' })
    expect(copilot('gpt-6.2-sol', 20)?.snapshotId).toBe('github-copilot-2026-11-25')
    expect(copilot('gemini-4-hydrogen', 10)?.amountUsd).toBeCloseTo(0.00021075, 12)
    expect(copilot('gemini-4-neon', 10)?.amountUsd).toBeCloseTo(0.0004215, 12)
    expect(copilot('mai-code-2', 20)?.amountUsd).toBeCloseTo(0.00009525, 12)
    expect(copilot('mai-code-2-flash', 20)?.amountUsd).toBeCloseTo(0.00000955, 12)
    expect(copilot('gemini-4-carbon', 10)?.snapshotId).toBe('github-copilot-2026-11-12')
  })

  it('prices GPT-6.3 Astra from the 2026-12-14 snapshots', () => {
    const codex = (inputTokens: number, cachedInputTokens: number, outputTokens: number) => estimateEventCost(event({ model: 'gpt-6.3-astra', inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens: null }))
    expect(codex(100, 10, 20)).toMatchObject({ amountUsd: 0.001524, snapshotId: 'openai-codex-2026-12-14' })
    expect(codex(272001, 0, 0)?.amountUsd).toBeCloseTo(4.352016, 9)
    expect(estimateEventCost(event({ model: 'gpt-6.2-astra', inputTokens: 100, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null }))?.snapshotId).toBe('openai-codex-2026-11-25')
    expect(estimateEventCost(event({ sourceId: 'copilot-current-user', model: 'gpt-6.3-astra', inputTokens: 100, cachedInputTokens: 10, outputTokens: 20, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.001524, snapshotId: 'github-copilot-2026-12-14' })
  })

  it('keeps promotional prices for earlier usage and applies the 2026-12-01 standard prices afterwards', () => {
    const codex = (occurredAt: string) => estimateEventCost(event({ occurredAt }))
    expect(codex('2026-11-30T23:59:59.000Z')).toMatchObject({ amountUsd: 0.000882, snapshotId: 'openai-codex-2026-09-23' })
    expect(codex('2026-12-01T00:00:00.000Z')?.snapshotId).toBe('openai-codex-2026-12-08')
    expect(codex('2026-12-01T00:00:00.000Z')?.amountUsd).toBeCloseTo(0.0012275, 12)
    expect(estimateEventCost(event({ occurredAt: '2026-12-01T00:00:00.000Z', inputTokens: 272001, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }))?.amountUsd).toBeCloseTo(2.72001, 9)
    const copilot = (model: string, occurredAt: string) => estimateEventCost(event({ sourceId: 'copilot-current-user', model, occurredAt, inputTokens: 100, cachedInputTokens: 10, outputTokens: 10, reasoningOutputTokens: null }))
    for (const model of ['gemini-4-argon', 'gemini-4-carbon']) {
      expect(copilot(model, '2026-11-30T12:00:00.000Z')).toMatchObject({ snapshotId: 'github-copilot-2026-11-12' })
      expect(copilot(model, '2026-11-30T12:00:00.000Z')?.amountUsd).toBeCloseTo(0.000281, 12)
      expect(copilot(model, '2026-12-01T12:00:00.000Z')).toMatchObject({ snapshotId: 'github-copilot-2026-12-08' })
      expect(copilot(model, '2026-12-01T12:00:00.000Z')?.amountUsd).toBeCloseTo(0.000562, 12)
    }
    expect(copilot('gpt-5.6-sol', '2026-12-01T12:00:00.000Z')?.snapshotId).toBe('github-copilot-2026-09-08')
  })

  it('prices the current Copilot Gemini promotional rate', () => {
    expect(estimateEventCost(event({ sourceId: 'copilot-current-user', model: 'gemini-3.6-flash', inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: null }))).toMatchObject({ amountUsd: 0.0001125, snapshotId: 'github-copilot-2026-09-08' })
  })

  it('selects the long-context tier at 272001 input tokens', () => {
    expect(estimateEventCost(event({ inputTokens: 272000, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }))?.amountUsd).toBe(1.088)
    expect(estimateEventCost(event({ inputTokens: 272001, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }))?.amountUsd).toBe(2.176008)
  })

  it('fails closed for ambiguous token relationships and non-Codex sources', () => {
    expect(estimateEventCost(event({ inputTokens: 5, cachedInputTokens: 6 }))).toBeNull()
    expect(estimateEventCost(event({ outputTokens: 5, reasoningOutputTokens: 6 }))).toBeNull()
    expect(estimateEventCost(event({ sourceId: 'copilot-current-user', model: 'gpt-5.6' }))).toBeNull()
    expect(estimateEventCost(event({ inputTokens: null }))).toBeNull()
  })

  it('exposes a matching Copilot price when the active snapshot is incomplete', () => {
    const summary = summarizeCosts([event({ sourceId: 'copilot-current-user', model: 'claude-sonnet-5', inputTokens: null, cachedInputTokens: null, outputTokens: 25, reasoningOutputTokens: null })])
    expect(summary.total).toMatchObject({ amountUsd: null, kind: 'unknown', coverage: 'none', pricedEvents: 0, totalEvents: 1, snapshotIds: [], pricingSnapshotIds: ['github-copilot-2026-09-08'] })
    expect(summary.snapshots).toEqual([{ id: 'github-copilot-2026-09-08', provider: 'github', product: 'copilot', verifiedAt: '2026-09-08', currency: 'USD', billingMode: 'standard' }])
  })

  it('reports partial coverage when a period includes unpriced events', () => {
    const summary = summarizeCosts([
      event(),
      event({ model: 'gpt-5.6-luna', inputTokens: 30, outputTokens: 10, cachedInputTokens: null, reasoningOutputTokens: null }),
      event({ sourceId: 'copilot-current-user', model: 'gpt-5.6' })
    ])
    expect(summary.total).toMatchObject({ amountUsd: 0.0009, kind: 'estimated', coverage: 'partial', pricedEvents: 2, totalEvents: 3, snapshotIds: ['openai-codex-2026-09-23'] })
    expect(summary.bySeries.get(`${CODEX_SOURCE_ID}\u0000gpt-5.6-sol`)).toMatchObject({ coverage: 'complete', pricedEvents: 1, totalEvents: 1 })
    expect(summary.bySeries.get('copilot-current-user\u0000gpt-5.6')?.kind).toBe('unknown')
  })

  it('splits the estimate by token type and reports savings against the plain input rate', () => {
    const cached = event({ sourceId: CLAUDE_SOURCE_ID, model: 'claude-sonnet-5-5', occurredAt: '2026-12-02T10:00:00.000Z', inputTokens: 1_000_000, cachedInputTokens: 800_000, cacheWriteInputTokens: 100_000, cacheWriteOneHourInputTokens: 40_000, outputTokens: 10_000, reasoningOutputTokens: null })
    const estimate = estimateEventCost(cached)
    expect(estimate?.amountUsd).toBeCloseTo(0.69, 10)
    const components = estimate!.components
    expect(components.uncachedInputUsd).toBeCloseTo(0.2, 10)
    expect(components.cacheReadUsd).toBeCloseTo(0.08, 10)
    expect(components.cacheWriteUsd).toBeCloseTo(0.15, 10)
    expect(components.cacheWriteOneHourUsd).toBeCloseTo(0.16, 10)
    expect(components.outputUsd).toBeCloseTo(0.1, 10)
    expect(components.cacheSavingsUsd).toBeCloseTo(1.41, 10)

    const summary = summarizeCosts([cached, cached, event({ sourceId: 'copilot-current-user', model: 'gpt-5.6' })])
    expect(summary.total.components?.cacheReadUsd).toBeCloseTo(0.16, 10)
    expect(summary.total.components?.cacheSavingsUsd).toBeCloseTo(2.82, 10)
    expect(summary.bySeries.get('copilot-current-user\u0000gpt-5.6')?.components).toBeNull()
  })
})
