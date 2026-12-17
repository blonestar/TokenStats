import type { DashboardModelTotal } from '../../shared/contracts'
import type { ModelSort } from './dashboard-preferences'

const tokenCount = (model: DashboardModelTotal): number => model.totalTokens ?? 0
// Models without a cost estimate sort below every priced model.
const costAmount = (model: DashboardModelTotal): number => model.estimatedCost.amountUsd ?? -1

export function sortModelTotals(models: readonly DashboardModelTotal[], sort: ModelSort): DashboardModelTotal[] {
  return [...models].sort((a, b) =>
    (sort === 'cost' ? costAmount(b) - costAmount(a) : 0) ||
    tokenCount(b) - tokenCount(a) ||
    a.sourceId.localeCompare(b.sourceId) ||
    a.model.localeCompare(b.model))
}
