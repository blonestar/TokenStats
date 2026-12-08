import type { RefreshSettings, SourceStatus, UpdateSettings } from '../../shared/contracts'

const exactNumber = new Intl.NumberFormat('en-US')
export const scanDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })

export const exact = (value: number | null | undefined): string => exactNumber.format(value ?? 0)
export const sourceReady = (status: SourceStatus): boolean => !['error', 'not found', 'not scanned'].includes(status)
export const sourceIndicatorClass = (status: SourceStatus): string => `source-indicator is-${status.replaceAll(' ', '-')}`
export const sourceStatusNote = (status: SourceStatus): string => status === 'otel enabled' ? 'Complete OTel token data is currently selected; session-state remains retained as a fallback.' : status === 'otel file present' ? 'OTel file found, but no complete OTel data is currently selected; session-state fallback may be active.' : status === 'session-state fallback' ? 'Some sessions from Copilot CLI versions before 1.0.101 report output tokens only until they end. Complete totals appear when those sessions shut down.' : status === 'healthy' ? 'Local source scan completed.' : status === 'not found' ? 'Source directory or file was not found.' : status === 'error' ? 'Scan failed. Check source availability and try again.' : 'Run a local scan to check this source.'

export const refreshIntervalLabel = (minutes: RefreshSettings['intervalMinutes']): string => minutes === 1 ? 'Every minute' : `Every ${minutes} minutes`
export const updateIntervalLabel = (hours: UpdateSettings['intervalHours']): string => hours === 1 ? 'Every hour' : `Every ${hours} hours`

export function dateTimeLabel(value: string | null, fallback: string): string {
  if (!value) return fallback
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? fallback : scanDate.format(date)
}
