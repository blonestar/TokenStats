import catalog from '../../pricing/api-pricing.json'
import type { UsageEvent } from './ingestion/contracts'
import type { CostComponents, CostEstimate, PricingSnapshotInfo } from '../shared/contracts'

type PricingRates = {
  inputTokens?: number
  cachedInputTokens?: number
  cacheWriteInputTokens?: number
  cacheWriteOneHourInputTokens?: number
  outputTokens?: number
  reasoningOutputTokens?: number
}
type PricingTier = { id: string; minimumInputTokens?: number; maximumInputTokens?: number; rates: PricingRates }
type PricingModel = { modelId: string; matchIds: string[]; tiers: PricingTier[] }
type PricingSnapshot = {
  id: string
  provider: string
  product: string
  sourceIds: string[]
  verifiedAt: string
  effectiveFrom: string | null
  currency: string
  billingMode: string
  unit: { metric: string; quantity: number }
  models: PricingModel[]
}
type PricingCatalog = { format: string; formatVersion: number; snapshots: PricingSnapshot[] }
type PricingEvent = Pick<UsageEvent, 'sourceId' | 'model' | 'occurredAt' | 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'cacheWriteOneHourInputTokens' | 'reasoningOutputTokens'> & { supplemental?: boolean | number }
type MutableCost = { amountUsd: number; components: CostComponents; pricedEvents: number; totalEvents: number; snapshotIds: Set<string>; pricingSnapshotIds: Set<string> }

const pricingCatalog = catalog as PricingCatalog

type SnapshotSelection = Pick<PricingSnapshot, 'id' | 'sourceIds' | 'verifiedAt' | 'effectiveFrom'> & { models?: readonly Pick<PricingModel, 'matchIds'>[] }

// `occurredAt` is an ISO-8601 UTC timestamp; a snapshot applies from its `effectiveFrom` UTC date onwards.
export function selectLatestSnapshotForSource<T extends SnapshotSelection>(snapshots: readonly T[], sourceId: string, modelId?: string, occurredAt?: string): T | undefined {
  const eventDate = occurredAt?.slice(0, 10)
  return snapshots.filter((snapshot) => snapshot.sourceIds.includes(sourceId) && (modelId === undefined || snapshot.models?.some((model) => model.matchIds.includes(modelId)) === true) && (eventDate === undefined || snapshot.effectiveFrom === null || snapshot.effectiveFrom <= eventDate)).sort((left, right) => right.verifiedAt.localeCompare(left.verifiedAt) || (right.effectiveFrom ?? '').localeCompare(left.effectiveFrom ?? '') || right.id.localeCompare(left.id))[0]
}

function snapshotInfo(snapshot: PricingSnapshot): PricingSnapshotInfo {
  return { id: snapshot.id, provider: snapshot.provider, product: snapshot.product, verifiedAt: snapshot.verifiedAt, currency: snapshot.currency, billingMode: snapshot.billingMode }
}

function validCount(value: number | null, required: boolean): number | null {
  if (value === null) return required ? null : 0
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function rateValue(value: number | undefined, tokens: number): number | null {
  if (tokens === 0) return 0
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function modelFor(snapshot: PricingSnapshot, modelId: string): PricingModel | undefined {
  return snapshot.models.find((model) => model.matchIds.includes(modelId))
}

// The catalog is fixed at build time, so a source/model/date selection never changes; a dashboard prices every event in the period.
const snapshotSelections = new Map<string, PricingSnapshot | undefined>()

function snapshotForEvent(event: PricingEvent): PricingSnapshot | undefined {
  if (pricingCatalog.format !== 'tokenstats-api-pricing' || pricingCatalog.formatVersion !== 1) return undefined
  const key = `${event.sourceId}\u0000${event.model}\u0000${event.occurredAt.slice(0, 10)}`
  if (snapshotSelections.has(key)) return snapshotSelections.get(key)
  const selected = selectLatestSnapshotForSource(pricingCatalog.snapshots, event.sourceId, event.model, event.occurredAt)
  const snapshot = selected && modelFor(selected, event.model) ? selected : undefined
  snapshotSelections.set(key, snapshot)
  return snapshot
}

// A supplemental event sums several requests of unknown size, so a tier is known only when the sum stays within the lowest tier.
function tierFor(model: PricingModel, inputTokens: number, aggregate: boolean): PricingTier | undefined {
  if (aggregate && model.tiers.length > 1) {
    const lowest = model.tiers.find((tier) => tier.minimumInputTokens === undefined || tier.minimumInputTokens === 0)
    return lowest && (lowest.maximumInputTokens === undefined || inputTokens <= lowest.maximumInputTokens) ? lowest : undefined
  }
  return model.tiers.find((tier) => (tier.minimumInputTokens === undefined || inputTokens >= tier.minimumInputTokens) && (tier.maximumInputTokens === undefined || inputTokens <= tier.maximumInputTokens))
}

export type EventCost = { amountUsd: number; snapshotId: string; components: CostComponents }

const zeroComponents = (): CostComponents => ({ uncachedInputUsd: 0, cacheReadUsd: 0, cacheWriteUsd: 0, cacheWriteOneHourUsd: 0, outputUsd: 0, cacheSavingsUsd: 0 })

export function estimateEventCost(event: PricingEvent): EventCost | null {
  const snapshot = snapshotForEvent(event)
  if (!snapshot || snapshot.currency !== 'USD') return null
  const model = modelFor(snapshot, event.model)
  const inputTokens = validCount(event.inputTokens, true)
  const outputTokens = validCount(event.outputTokens, true)
  const cachedInputTokens = validCount(event.cachedInputTokens, false)
  const cacheWriteInputTokens = validCount(event.cacheWriteInputTokens, false)
  const detailedOneHourInputTokens = event.cacheWriteOneHourInputTokens == null ? null : validCount(event.cacheWriteOneHourInputTokens, true)
  const reasoningOutputTokens = validCount(event.reasoningOutputTokens, false)
  if (!model || inputTokens === null || outputTokens === null || cachedInputTokens === null || cacheWriteInputTokens === null || reasoningOutputTokens === null) return null
  if ((event.cacheWriteOneHourInputTokens != null && detailedOneHourInputTokens === null) || (detailedOneHourInputTokens !== null && detailedOneHourInputTokens > cacheWriteInputTokens) || cachedInputTokens + cacheWriteInputTokens > inputTokens || reasoningOutputTokens > outputTokens) return null
  const tier = tierFor(model, inputTokens, Boolean(event.supplemental))
  if (!tier || snapshot.unit.metric !== 'tokens' || snapshot.unit.quantity <= 0) return null
  const uncachedInputTokens = inputTokens - cachedInputTokens - cacheWriteInputTokens
  const cacheWriteOneHourTokens = detailedOneHourInputTokens ?? 0
  const cacheWriteStandardTokens = cacheWriteInputTokens - cacheWriteOneHourTokens
  const inputRate = rateValue(tier.rates.inputTokens, uncachedInputTokens)
  const cachedRate = rateValue(tier.rates.cachedInputTokens, cachedInputTokens)
  const cacheWriteRate = rateValue(tier.rates.cacheWriteInputTokens, cacheWriteStandardTokens)
  const cacheWriteOneHourRate = rateValue(tier.rates.cacheWriteOneHourInputTokens, cacheWriteOneHourTokens)
  const outputRate = rateValue(tier.rates.outputTokens, outputTokens)
  if (inputRate === null || cachedRate === null || cacheWriteRate === null || cacheWriteOneHourRate === null || outputRate === null) return null
  const perUnit = (value: number): number => value / snapshot.unit.quantity
  const baseInputRate = tier.rates.inputTokens
  const cacheSavingsUsd = typeof baseInputRate === 'number' ? perUnit(cachedInputTokens * (baseInputRate - cachedRate) - cacheWriteStandardTokens * (cacheWriteRate - baseInputRate) - cacheWriteOneHourTokens * (cacheWriteOneHourRate - baseInputRate)) : 0
  const components: CostComponents = { uncachedInputUsd: perUnit(uncachedInputTokens * inputRate), cacheReadUsd: perUnit(cachedInputTokens * cachedRate), cacheWriteUsd: perUnit(cacheWriteStandardTokens * cacheWriteRate), cacheWriteOneHourUsd: perUnit(cacheWriteOneHourTokens * cacheWriteOneHourRate), outputUsd: perUnit(outputTokens * outputRate), cacheSavingsUsd }
  const amountUsd = perUnit(uncachedInputTokens * inputRate + cachedInputTokens * cachedRate + cacheWriteStandardTokens * cacheWriteRate + cacheWriteOneHourTokens * cacheWriteOneHourRate + outputTokens * outputRate)
  return Number.isFinite(amountUsd) && Number.isFinite(cacheSavingsUsd) ? { amountUsd, snapshotId: snapshot.id, components } : null
}

function emptyAggregate(totalEvents = 0): MutableCost {
  return { amountUsd: 0, components: zeroComponents(), pricedEvents: 0, totalEvents, snapshotIds: new Set<string>(), pricingSnapshotIds: new Set<string>() }
}

export function costKey(sourceId: string, model: string): string { return `${sourceId}\u0000${model}` }

function publicEstimate(aggregate: MutableCost): CostEstimate {
  return {
    amountUsd: aggregate.pricedEvents > 0 ? aggregate.amountUsd : null,
    currency: 'USD',
    kind: aggregate.pricedEvents > 0 ? 'estimated' : 'unknown',
    coverage: aggregate.pricedEvents === 0 ? 'none' : aggregate.pricedEvents === aggregate.totalEvents ? 'complete' : 'partial',
    pricedEvents: aggregate.pricedEvents,
    totalEvents: aggregate.totalEvents,
    snapshotIds: [...aggregate.snapshotIds].sort(),
    pricingSnapshotIds: [...aggregate.pricingSnapshotIds].sort(),
    components: aggregate.pricedEvents > 0 ? { ...aggregate.components } : null
  }
}

export type CostSummary = { total: CostEstimate; bySeries: Map<string, CostEstimate>; snapshots: PricingSnapshotInfo[] }

export function summarizeCosts(events: readonly PricingEvent[]): CostSummary {
  const total = emptyAggregate()
  const bySeries = new Map<string, MutableCost>()
  const snapshots = new Map<string, PricingSnapshotInfo>()
  for (const event of events) {
    total.totalEvents += 1
    const key = costKey(event.sourceId, event.model)
    const series = bySeries.get(key) ?? emptyAggregate()
    series.totalEvents += 1
    const pricingSnapshot = snapshotForEvent(event)
    if (pricingSnapshot) {
      total.pricingSnapshotIds.add(pricingSnapshot.id)
      series.pricingSnapshotIds.add(pricingSnapshot.id)
      snapshots.set(pricingSnapshot.id, snapshotInfo(pricingSnapshot))
    }
    const estimate = estimateEventCost(event)
    if (estimate) {
      for (const aggregate of [total, series]) {
        aggregate.amountUsd += estimate.amountUsd
        aggregate.pricedEvents += 1
        aggregate.snapshotIds.add(estimate.snapshotId)
        for (const key of Object.keys(aggregate.components) as Array<keyof CostComponents>) aggregate.components[key] += estimate.components[key]
      }
    }
    bySeries.set(key, series)
  }
  return { total: publicEstimate(total), bySeries: new Map([...bySeries].map(([key, value]) => [key, publicEstimate(value)])), snapshots: [...snapshots.values()] }
}

export function unknownCost(totalEvents = 0): CostEstimate { return publicEstimate(emptyAggregate(totalEvents)) }
