import { describe, expect, it } from 'vitest'
import type { DashboardModelTotal } from '../src/shared/contracts'
import { sortModelTotals } from '../src/renderer/src/model-sort'

const model = (name: string, totalTokens: number, amountUsd: number | null): DashboardModelTotal => ({
  model: name, sourceId: 'codex-current-user', eventCount: 1, supplementalTokens: 0,
  inputTokens: totalTokens, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, cacheWriteOneHourInputTokens: null, reasoningOutputTokens: 0, totalTokens,
  estimatedCost: { amountUsd, currency: 'USD', kind: amountUsd === null ? 'unknown' : 'estimated', coverage: amountUsd === null ? 'none' : 'complete', pricedEvents: amountUsd === null ? 0 : 1, totalEvents: 1, snapshotIds: [], pricingSnapshotIds: [], components: null }
})

const models = [model('cheap-big', 1_000_000, 0.5), model('unpriced', 5_000_000, null), model('pricey-small', 10_000, 12), model('pricey-tie', 20_000, 12)]

describe('model breakdown sorting', () => {
  it('sorts by reported tokens', () => {
    expect(sortModelTotals(models, 'tokens').map((item) => item.model)).toEqual(['unpriced', 'cheap-big', 'pricey-tie', 'pricey-small'])
  })

  it('sorts by estimated cost, breaks ties by tokens, and puts unpriced models last', () => {
    expect(sortModelTotals(models, 'cost').map((item) => item.model)).toEqual(['pricey-tie', 'pricey-small', 'cheap-big', 'unpriced'])
  })

  it('does not reorder the input array', () => {
    sortModelTotals(models, 'cost')
    expect(models[0].model).toBe('cheap-big')
  })
})
