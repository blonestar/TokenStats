import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArcElement,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
  type ChartData,
  type ChartOptions
} from 'chart.js'
import { Bar, Line, Pie } from 'react-chartjs-2'
import { DEFAULT_REFRESH_SETTINGS, DEFAULT_SOURCE_SETTINGS, DEFAULT_UPDATE_SETTINGS, IDLE_SCAN_STATE, REFRESH_INTERVAL_MINUTES, UPDATE_INTERVAL_HOURS, type CostEstimate, type CustomDateRange, type Dashboard, type DashboardPreset, type DashboardPeriod, type DashboardQuery, type RefreshSettings, type ScanState, type SourceSettings, type UpdateSettings, type UpdateState } from '../../shared/contracts'
import tokenStatsIcon from '../../../assets/icons/64x64.png'
import { isCustomRange, loadDashboardPreferences, saveDashboardPreferences, type DashboardChartType } from './dashboard-preferences'
import './styles.css'

ChartJS.register(ArcElement, CategoryScale, LinearScale, PointElement, LineElement, BarElement, Tooltip, Legend)

const exactNumber = new Intl.NumberFormat('en-US')
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const usdNumber = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const rangeDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const monthDate = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' })
const scanDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })
const periods: Array<{ value: DashboardPreset; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'thisWeek', label: 'This week' },
  { value: 'lastWeek', label: 'Last week' },
  { value: 'thisMonth', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'last6Months', label: 'Last 6 months' }
]
const chartPalette = ['#67b7ff', '#f4b860', '#63d3a1', '#b79cff', '#f28686', '#58c9c4', '#e797c5', '#c7d36f', '#ff8f66', '#7ea6ff', '#e9c46a', '#90be6d', '#f06aa6', '#57c7e3', '#d8a7ff', '#f28e2b', '#4ecca3', '#ff6b6b', '#8dd3c7', '#c4a7e7']
const mutedChartColor = '#66717e'

const tokens = (value: number | null | undefined): number => value ?? 0
const exact = (value: number | null | undefined): string => exactNumber.format(tokens(value))
const compact = (value: number | null | undefined): string => compactNumber.format(tokens(value))
const pricingSnapshotIds = (estimate: CostEstimate): string[] => estimate.pricingSnapshotIds ?? []
const costText = (estimate: CostEstimate): string => estimate.amountUsd !== null ? usdNumber.format(estimate.amountUsd) : pricingSnapshotIds(estimate).length > 0 ? 'Incomplete token data' : 'No reliable estimate'
const costCoverageText = (estimate: CostEstimate): string => estimate.coverage === 'complete' ? `${exact(estimate.pricedEvents)} events priced` : estimate.coverage === 'partial' ? `${exact(estimate.pricedEvents)} of ${exact(estimate.totalEvents)} events priced` : pricingSnapshotIds(estimate).length > 0 ? 'Pricing found · token fields incomplete' : 'No priced events'
const pricingSourceText = (data: Dashboard, estimate: CostEstimate): string => {
  const snapshotIds = estimate.snapshotIds.length > 0 ? estimate.snapshotIds : pricingSnapshotIds(estimate)
  const snapshots = snapshotIds.length === 0 ? [] : data.pricingSnapshots.filter((snapshot) => snapshotIds.includes(snapshot.id))
  return snapshots.length === 0 ? 'No matching pricing snapshot' : snapshots.map((snapshot) => `${snapshot.provider} · checked ${snapshot.verifiedAt}`).join(' · ')
}
const costTitle = (estimate: CostEstimate, data: Dashboard): string => `${costText(estimate)} · ${costCoverageText(estimate)} · ${pricingSourceText(data, estimate)} · estimated API-equivalent cost, not a bill`
const dayKey = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const seriesKey = (sourceId: string, model: string): string => `${sourceId}\u0000${model}`
const seriesColor = (index: number): string => chartPalette[index] ?? `hsl(${Math.round((index * 137.508) % 360)} 76% 62%)`
const toggleId = (ids: string[], id: string): string[] => ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]
const sourceLabel = (data: Dashboard, sourceId: string): string => data.sources.find((source) => source.sourceId === sourceId)?.label ?? sourceId
const modelLabel = (model: string): string => model === 'Unknown' ? 'Model unavailable' : model
const unknownModelNote = 'The source log did not provide a model identifier for these records. Tokens are still counted, but no model price can be matched.'
const seriesLabel = (data: Dashboard, sourceId: string, model: string): string => `${sourceLabel(data, sourceId)} · ${modelLabel(model)}`
const sourceReady = (status: string): boolean => !['error', 'not found', 'not scanned'].includes(status)
const sourceStatusNote = (status: string): string => status === 'otel enabled' ? 'Complete OTel token data is currently selected; session-state remains retained as a fallback.' : status === 'otel file present' ? 'OTel file found, but no complete OTel data is currently selected; session-state fallback may be active.' : status === 'session-state fallback' ? 'Active Copilot records may have output tokens only. Enable the OTel file exporter for input and cache usage.' : status === 'healthy' ? 'Local source scan completed.' : status === 'not found' ? 'Source directory or file was not found.' : status === 'error' ? 'Scan failed. Check source availability and try again.' : 'Run a local scan to check this source.'
const dateInput = (date: Date): string => dayKey(date)
const normaliseCustomRange = (range: CustomDateRange): CustomDateRange => {
  const today = dateInput(new Date())
  if (isCustomRange(range)) return { ...range }
  return { startDate: today, endDate: today }
}

function updateStatusText(state: UpdateState): string {
  if (state.status === 'unsupported') return 'Automatic updates are currently available only when TokenStats is running from a packaged Linux AppImage.'
  if (state.status === 'checking') return 'Checking for a compatible update…'
  if (state.status === 'available') return `Version ${state.version ?? 'new'} is available. Download it when you are ready.`
  if (state.status === 'downloading') return `Downloading ${state.version ? `version ${state.version}` : 'the update'}… ${state.progress ?? 0}%`
  if (state.status === 'downloaded') return state.message ?? `Version ${state.version ?? 'the update'} is downloaded and ready to install.`
  if (state.status === 'installing') return state.message ?? 'Installing the update and restarting TokenStats…'
  if (state.status === 'error') return state.message ?? 'Update check unavailable. Try again.'
  if (!state.settings.enabled) return 'Automatic update checks are disabled. You can still check manually.'
  return 'No compatible update is available.'
}

function refreshIntervalLabel(minutes: RefreshSettings['intervalMinutes']): string {
  return minutes === 1 ? 'Every 1 minute' : `Every ${minutes} minutes`
}

const REFRESHED_BUBBLE_MS = 3000

function UpdateIcon({ status }: { status: UpdateState['status'] }): React.JSX.Element {
  if (status === 'downloaded' || status === 'installing') return <svg className="update-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8.1 8.1 0 0 0-14.8-4.3L3 9" /><path d="M3 4v5h5" /><path d="M4 13a8.1 8.1 0 0 0 14.8 4.3L21 15" /><path d="M21 20v-5h-5" /></svg>
  return <svg className="update-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
}

function UpdateAction({ state, onAction }: { state: UpdateState; onAction: () => Promise<void> }): React.JSX.Element | null {
  if (!['available', 'downloading', 'downloaded', 'installing'].includes(state.status)) return null
  const label = state.status === 'available' ? `New update available${state.version ? ` · v${state.version}` : ''}` : state.status === 'downloading' ? `Downloading update · ${state.progress ?? 0}%` : state.status === 'downloaded' ? state.canInstall ? 'Restart to install new version' : 'Waiting to install…' : 'Installing update…'
  const disabled = state.status === 'downloading' || state.status === 'installing' || (state.status === 'downloaded' && !state.canInstall)
  return <button type="button" className={`update-button is-${state.status}`} onClick={() => void onAction()} disabled={disabled} aria-busy={state.status === 'downloading' || state.status === 'installing'} aria-label={label} title={label}><UpdateIcon status={state.status} /><span>{label}</span></button>
}

function bucketLabels(data: Dashboard): Array<{ bucket: string; label: string }> {
  const start = new Date(data.range.start)
  const end = new Date(data.range.end)
  if (data.range.bucket === 'hour') {
    return Array.from({ length: 24 }, (_, hour) => {
      const date = new Date(start)
      date.setHours(hour, 0, 0, 0)
      return { bucket: `${dayKey(date)} ${String(hour).padStart(2, '0')}:00`, label: `${String(hour).padStart(2, '0')}:00` }
    })
  }
  if (data.range.bucket === 'month') {
    const labels: Array<{ bucket: string; label: string }> = []
    const cursor = new Date(start)
    cursor.setDate(1)
    while (cursor < end) {
      labels.push({ bucket: `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`, label: monthDate.format(cursor) })
      cursor.setMonth(cursor.getMonth() + 1)
    }
    return labels
  }
  const labels: Array<{ bucket: string; label: string }> = []
  const cursor = new Date(start)
  while (cursor < end) {
    labels.push({ bucket: dayKey(cursor), label: String(cursor.getDate()) })
    cursor.setDate(cursor.getDate() + 1)
  }
  return labels
}

function humanRange(data: Dashboard): string {
  const start = new Date(data.range.start)
  const end = new Date(data.range.end)
  end.setMilliseconds(end.getMilliseconds() - 1)
  if (data.period === 'today') return `Today · ${rangeDate.format(start)}`
  if (data.period === 'yesterday') return `Yesterday · ${rangeDate.format(start)}`
  if (data.period === 'thisWeek') return `This week · ${rangeDate.format(start)} – ${rangeDate.format(end)}`
  if (data.period === 'lastWeek') return `Last week · ${rangeDate.format(start)} – ${rangeDate.format(end)}`
  if (data.period === 'custom') return data.range.startLabel === data.range.endLabel ? `Custom dates · ${rangeDate.format(start)}` : `Custom dates · ${rangeDate.format(start)} – ${rangeDate.format(end)}`
  return `${rangeDate.format(start)} – ${rangeDate.format(end)}`
}

function App(): React.JSX.Element {
  const [preferences] = useState(() => loadDashboardPreferences())
  const initialCustomRange = normaliseCustomRange(preferences.customRange)
  const [period, setPeriod] = useState<DashboardPeriod>(preferences.period)
  const [customPickerOpen, setCustomPickerOpen] = useState(preferences.period === 'custom')
  const [customRange, setCustomRange] = useState<CustomDateRange>(initialCustomRange)
  const [draftCustomRange, setDraftCustomRange] = useState<CustomDateRange>(initialCustomRange)
  const [view, setView] = useState<'dashboard' | 'settings'>('dashboard')
  const [data, setData] = useState<Dashboard | null>(null)
  const [scanState, setScanState] = useState<ScanState>({ status: 'scanning', reason: 'startup' })
  const [refreshSettings, setRefreshSettings] = useState<RefreshSettings>(DEFAULT_REFRESH_SETTINGS)
  const [sourceSettings, setSourceSettings] = useState<SourceSettings>(DEFAULT_SOURCE_SETTINGS)
  const [resetting, setResetting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [chartType, setChartType] = useState<DashboardChartType>(preferences.chartType)
  const [version, setVersion] = useState<string | null>(null)
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle', version: null, progress: null, message: null, canInstall: false, settings: DEFAULT_UPDATE_SETTINGS, lastCheckedAt: null, nextCheckAt: null })
  const requestSequence = useRef(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null)
  const scanReason = useRef<ScanState['reason']>('startup')
  const scanning = scanState.status === 'scanning'

  useEffect(() => { saveDashboardPreferences({ period, chartType, customRange }) }, [period, chartType, customRange])
  useEffect(() => { void window.tokenStats.getVersion().then(setVersion).catch(() => setVersion(null)) }, [])
  useEffect(() => {
    const unsubscribe = window.tokenStats.onUpdateState(setUpdateState)
    void window.tokenStats.getUpdateState().then(setUpdateState).catch(() => undefined)
    return unsubscribe
  }, [])
  useEffect(() => {
    void window.tokenStats.getRefreshSettings().then(setRefreshSettings).catch(() => undefined)
    void window.tokenStats.getSourceSettings().then(setSourceSettings).catch(() => undefined)
  }, [])

  const queryFor = (nextPeriod = period, nextRange = customRange): DashboardQuery => nextPeriod === 'custom' ? { period: 'custom', ...nextRange } : nextPeriod
  const load = async (query = queryFor()): Promise<void> => {
    const requestId = ++requestSequence.current
    setLoading(true)
    try {
      const nextData = await window.tokenStats.getDashboard(query)
      if (requestId === requestSequence.current) setData(nextData)
      if (requestId === requestSequence.current) setError(null)
    } catch {
      if (requestId === requestSequence.current) setError('Dashboard data is unavailable.')
    } finally {
      if (requestId === requestSequence.current) setLoading(false)
    }
  }

  useEffect(() => { void load(queryFor()) }, [period, customRange.startDate, customRange.endDate])
  useEffect(() => {
    if (refreshedAt === null) return
    const timer = setTimeout(() => setRefreshedAt(null), REFRESHED_BUBBLE_MS)
    return () => clearTimeout(timer)
  }, [refreshedAt])
  useEffect(() => {
    const unsubscribe = window.tokenStats.onScanComplete((result) => {
      const reason = scanReason.current
      if (result.ok && reason !== 'reset' && (reason !== 'automatic' || result.eventsImported > 0)) setRefreshedAt(Date.now())
      void load(queryFor()).then(() => {
        if (!result.ok) setError(result.error ?? 'Scan failed.')
      })
    })
    return unsubscribe
  }, [period, customRange.startDate, customRange.endDate])
  useEffect(() => {
    const unsubscribe = window.tokenStats.onScanState((nextState) => {
      if (nextState.reason) scanReason.current = nextState.reason
      setScanState(nextState)
    })
    void window.tokenStats.getScanState().then((nextState) => {
      if (nextState.reason) scanReason.current = nextState.reason
      setScanState(nextState)
    }).catch(() => undefined)
    void window.tokenStats.notifyRendererReady().catch(() => undefined)
    return unsubscribe
  }, [])

  const choosePeriod = (nextPeriod: DashboardPreset): void => {
    setError(null)
    setCustomPickerOpen(false)
    setPeriod(nextPeriod)
  }

  const openCustomPicker = (): void => {
    setError(null)
    setDraftCustomRange(customRange)
    setCustomPickerOpen(true)
  }

  const applyCustomRange = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!isCustomRange(draftCustomRange)) {
      setError('Choose a valid custom date range. The end date must be on or after the start date.')
      return
    }
    setError(null)
    setCustomRange({ ...draftCustomRange })
    setPeriod('custom')
    setCustomPickerOpen(true)
  }

  const scan = async (): Promise<void> => {
    scanReason.current = 'manual'
    setScanState({ status: 'scanning', reason: 'manual' })
    setError(null)
    setNotice(null)
    try {
      const result = await window.tokenStats.scanAll()
      await load(queryFor())
      if (!result.ok) setError(result.error ?? 'Scan failed.')
    } catch {
      setError('Scan failed. Check source availability and try again.')
    } finally {
      void window.tokenStats.getScanState().then(setScanState).catch(() => setScanState(IDLE_SCAN_STATE))
    }
  }

  const resetAndReimport = async (): Promise<void> => {
    setResetting(true)
    setError(null)
    setNotice(null)
    try {
      const reset = await window.tokenStats.resetDatabase()
      if (reset.cancelled) {
        setNotice('Database reset cancelled. No data was changed.')
        return
      }
      if (!reset.ok) {
        await load(queryFor())
        setError(reset.error ?? 'The database reset or re-import reported an error.')
        return
      }
      await load(queryFor())
      setNotice(`Database reset and re-imported ${exact(reset.reimport?.eventsImported)} events. Verified backup retained as ${reset.backupName ?? 'a local backup'}.`)
    } catch {
      setError('The database reset or re-import failed. Existing source files were not changed.')
    } finally {
      void window.tokenStats.getScanState().then(setScanState).catch(() => setScanState(IDLE_SCAN_STATE))
      setResetting(false)
    }
  }

  const checkForUpdates = async (): Promise<void> => {
    try {
      setUpdateState(await window.tokenStats.checkForUpdates())
    } catch {
      setUpdateState((current) => ({ ...current, status: 'error', message: 'Update check unavailable. Try again.' }))
    }
  }

  const updateAction = async (): Promise<void> => {
    try {
      if (updateState.status === 'available') setUpdateState(await window.tokenStats.downloadUpdate())
      else if (updateState.status === 'downloaded') setUpdateState(await window.tokenStats.installUpdate())
      else if (updateState.status === 'error') await checkForUpdates()
    } catch {
      setUpdateState((current) => ({ ...current, status: 'error', message: 'Update action failed. Try again.' }))
    }
  }

  const updateSettingsAction = async (changes: Partial<UpdateSettings>): Promise<void> => {
    try {
      setUpdateState(await window.tokenStats.setUpdateSettings({ ...updateState.settings, ...changes }))
    } catch {
      setUpdateState((current) => ({ ...current, message: 'Update settings could not be saved.' }))
    }
  }

  const refreshSettingsAction = async (changes: Partial<RefreshSettings>): Promise<void> => {
    try {
      setRefreshSettings(await window.tokenStats.setRefreshSettings({ ...refreshSettings, ...changes }))
    } catch {
      setError('Refresh settings could not be saved.')
    }
  }

  const sourceSettingsAction = async (nextSettings: SourceSettings): Promise<void> => {
    setSourceSettings(nextSettings)
    try {
      setSourceSettings(await window.tokenStats.setSourceSettings(nextSettings))
    } catch {
      setError('Source settings could not be saved.')
    }
    await load(queryFor())
  }
  const toggleSourceIncluded = (sourceId: string): Promise<void> => sourceSettingsAction({ ...sourceSettings, excludedSourceIds: toggleId(sourceSettings.excludedSourceIds, sourceId) })
  const toggleSourceVisible = (sourceId: string): Promise<void> => sourceSettingsAction({ ...sourceSettings, hiddenSourceIds: toggleId(sourceSettings.hiddenSourceIds, sourceId) })

  if (!data && loading) return <main className="initial-loading" aria-busy="true" />
  if (!data) return <main className="loading" role="alert">Dashboard data is unavailable.</main>

  const busy = scanning || resetting
  const visibleSources = data.sources.filter((source) => !sourceSettings.hiddenSourceIds.includes(source.sourceId))
  const noIncludedSources = visibleSources.every((source) => sourceSettings.excludedSourceIds.includes(source.sourceId))
  return <main className="app-shell" aria-busy={busy}>
    <header className="topbar">
      <div className="brand">
        <img src={tokenStatsIcon} alt="" width="40" height="40" />
        <div><div className="brand-title"><h1>TokenStats</h1><span className="app-version" aria-label={version ? `Version ${version}` : 'Application version'}>v{version ?? '…'}</span><span className="app-by">by Bojan</span><UpdateAction state={updateState} onAction={updateAction} /></div><p>Local usage metadata only — no prompt or response content stored.</p></div>
      </div>
      <div className="header-actions">
        <span className="source-summary">{visibleSources.filter((source) => sourceReady(source.status)).length} of {visibleSources.length} sources ready</span>
        <nav className="segmented-control view-nav" aria-label="Application view"><button onClick={() => setView('dashboard')} aria-current={view === 'dashboard' ? 'page' : undefined}>Dashboard</button><button onClick={() => setView('settings')} aria-current={view === 'settings' ? 'page' : undefined}>Settings</button></nav>
        <button className="scan-button" onClick={() => void scan()} disabled={busy} aria-busy={busy}>{busy ? 'Refreshing local data…' : 'Refresh local sources'}</button>
      </div>
    </header>

    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {view === 'settings' ? <SettingsView sources={data.sources} sourceSettings={sourceSettings} onToggleSourceVisible={toggleSourceVisible} resetting={resetting} scanning={scanning} onScan={scan} refreshSettings={refreshSettings} onRefreshSettings={refreshSettingsAction} onReset={resetAndReimport} updateState={updateState} onUpdateAction={updateAction} onCheckForUpdates={checkForUpdates} onUpdateSettings={updateSettingsAction} /> : <>
    <section className="period-row" aria-label="Usage period">
      <div className="period-controls">
        <div className="segmented-control">
          {periods.map((option) => <button key={option.value} onClick={() => choosePeriod(option.value)} aria-pressed={period === option.value}>{option.label}</button>)}
          <button onClick={openCustomPicker} aria-pressed={period === 'custom'} aria-expanded={customPickerOpen}>Custom dates</button>
        </div>
        {customPickerOpen && <form className="custom-date-picker" onSubmit={applyCustomRange}>
          <label>From <input type="date" value={draftCustomRange.startDate} onChange={(event) => setDraftCustomRange((current) => ({ ...current, startDate: event.target.value }))} aria-label="Start date" /></label>
          <span aria-hidden="true">to</span>
          <label>To <input type="date" value={draftCustomRange.endDate} min={draftCustomRange.startDate} onChange={(event) => setDraftCustomRange((current) => ({ ...current, endDate: event.target.value }))} aria-label="End date" /></label>
          <button className="apply-date-button" type="submit" disabled={!isCustomRange(draftCustomRange)}>Apply</button>
        </form>}
      </div>
      {loading && <span className="refreshing" aria-live="polite">Refreshing data…</span>}
    </section>

    {noIncludedSources ? <NoSourcesState hasVisibleSources={visibleSources.length > 0} onOpenSettings={() => setView('settings')} /> : data.eventCount === 0 ? <EmptyState data={data} scanning={busy} onScan={scan} /> : <DashboardView data={data} chartType={chartType} setChartType={setChartType} />}
    </>}
    <SourceFooter sources={visibleSources} excludedSourceIds={sourceSettings.excludedSourceIds} onToggle={toggleSourceIncluded} />
    {resetting && <ScanOverlay />}
    <RefreshBubble refreshing={scanning && !resetting && scanState.reason !== 'automatic'} refreshed={refreshedAt !== null} />
  </main>
}

function RefreshBubble({ refreshing, refreshed }: { refreshing: boolean; refreshed: boolean }): React.JSX.Element | null {
  if (!refreshing && !refreshed) return null
  return <div className={`refresh-bubble${refreshing ? ' is-refreshing' : ''}`} role="status" aria-live="polite">
    {refreshing ? <span className="refresh-bubble-spinner" aria-hidden="true" /> : <span className="refresh-bubble-check" aria-hidden="true">✓</span>}
    {refreshing ? 'Refreshing local data…' : 'Data refreshed'}
  </div>
}

function ScanOverlay(): React.JSX.Element {
  const copy = { title: 'Rebuilding your local dashboard', detail: 'Re-importing token metadata from the local source logs…' }
  return <div className="scan-overlay" role="status" aria-live="polite">
    <div className="scan-overlay-card">
      <div className="scan-loader" aria-hidden="true"><img src={tokenStatsIcon} alt="" width="46" height="46" /><span /></div>
      <p className="section-kicker">TokenStats is working</p>
      <h2>{copy.title}</h2>
      <p>{copy.detail}</p>
      <div className="scan-progress" aria-hidden="true"><span /></div>
    </div>
  </div>
}

function NoSourcesState({ hasVisibleSources, onOpenSettings }: { hasVisibleSources: boolean; onOpenSettings: () => void }): React.JSX.Element {
  const description = hasVisibleSources ? 'Every visible harness is excluded from statistics. Click a source card below to include it again.' : 'Every harness is hidden. Choose which harnesses to show in Settings.'
  return <section className="empty-state"><p className="section-kicker">No sources selected</p><h2>No harnesses are included in statistics</h2><p>{description}</p>{!hasVisibleSources && <button className="scan-button" onClick={onOpenSettings}>Open settings</button>}</section>
}

function EmptyState({ data, scanning, onScan }: { data: Dashboard; scanning: boolean; onScan: () => Promise<void> }): React.JSX.Element {
  const hasScanned = data.sources.some((source) => source.status !== 'not scanned' || source.lastSuccessfulScan !== null)
  const title = hasScanned ? 'No usage in this date range' : 'Ready for a first private scan'
  const description = hasScanned ? `No recorded token usage was found for ${humanRange(data)}. Try another period or refresh local sources for newly available history. TokenStats never stores prompt or response content.` : 'Refresh local Codex, Claude Code, and GitHub Copilot/local assistant histories to import token metadata. TokenStats never stores prompt or response content.'
  return <section className="empty-state"><p className="section-kicker">{hasScanned ? 'No usage recorded for this period' : 'No usage data yet'}</p><h2>{title}</h2><p>{description}</p><button className="scan-button" onClick={() => void onScan()} disabled={scanning} aria-busy={scanning}>{scanning ? 'Refreshing local data…' : 'Refresh local sources'}</button></section>
}
function updateIntervalLabel(hours: UpdateSettings['intervalHours']): string {
  return hours === 1 ? 'Every hour' : `Every ${hours} hours`
}

function updateDateLabel(value: string | null): string {
  if (!value) return 'Not checked yet'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not checked yet' : scanDate.format(date)
}

function SettingsView({ sources, sourceSettings, onToggleSourceVisible, resetting, scanning, onScan, refreshSettings, onRefreshSettings, onReset, updateState, onUpdateAction, onCheckForUpdates, onUpdateSettings }: { sources: Dashboard['sources']; sourceSettings: SourceSettings; onToggleSourceVisible: (sourceId: string) => Promise<void>; resetting: boolean; scanning: boolean; onScan: () => Promise<void>; refreshSettings: RefreshSettings; onRefreshSettings: (changes: Partial<RefreshSettings>) => Promise<void>; onReset: () => Promise<void>; updateState: UpdateState; onUpdateAction: () => Promise<void>; onCheckForUpdates: () => Promise<void>; onUpdateSettings: (changes: Partial<UpdateSettings>) => Promise<void> }): React.JSX.Element {
  const checkDisabled = ['unsupported', 'checking', 'available', 'downloading', 'downloaded', 'installing'].includes(updateState.status)
  const supported = updateState.status !== 'unsupported'
  const settings = updateState.settings
  return <section className="settings-page" aria-labelledby="settings-title">
    <p className="section-kicker">Settings</p>
    <h2 id="settings-title">Application settings</h2>
    <article className="settings-card source-settings-card">
      <div className="settings-card-content">
        <h3>Harnesses</h3>
        <p>Choose which harnesses appear on the dashboard. Hidden harnesses are left out of statistics and the tray summary, but their local history keeps being imported, so showing one again restores its full history.</p>
        <div className="source-preferences">{sources.map((source) => <label className="settings-option" key={source.sourceId}><span><strong>{source.label}</strong><small>{source.status}</small></span><input type="checkbox" checked={!sourceSettings.hiddenSourceIds.includes(source.sourceId)} onChange={() => void onToggleSourceVisible(source.sourceId)} aria-label={`Show ${source.label}`} /></label>)}</div>
      </div>
    </article>
    <article className="settings-card refresh-settings-card">
      <div className="settings-card-content">
        <h3>Local data refresh</h3>
        <p>TokenStats collects usage metadata from supported local source logs when it starts and keeps the dashboard current in the background. Source content is never stored.</p>
        <div className="update-preferences">
          <label className="settings-option"><span><strong>Automatic refresh</strong><small>Refresh local sources while TokenStats is running.</small></span><input type="checkbox" checked={refreshSettings.enabled} onChange={(event) => void onRefreshSettings({ enabled: event.target.checked })} /></label>
          {refreshSettings.enabled && <label className="settings-option"><span><strong>Refresh interval</strong><small>{`${refreshIntervalLabel(refreshSettings.intervalMinutes)} after the previous refresh.`}</small></span><select value={refreshSettings.intervalMinutes} onChange={(event) => void onRefreshSettings({ intervalMinutes: Number(event.target.value) as RefreshSettings['intervalMinutes'] })} aria-label="Automatic local data refresh interval">{REFRESH_INTERVAL_MINUTES.map((minutes) => <option key={minutes} value={minutes}>{refreshIntervalLabel(minutes)}</option>)}</select></label>}
        </div>
        <p className="settings-meta">Automatic refresh: <strong>{refreshSettings.enabled ? 'On' : 'Off'}</strong> · Interval: <strong>{refreshSettings.enabled ? refreshIntervalLabel(refreshSettings.intervalMinutes) : 'Disabled'}</strong></p>
      </div>
      <div className="settings-actions"><button className="secondary-button" type="button" onClick={() => void onScan()} disabled={resetting || scanning} aria-busy={scanning}>{scanning ? 'Refreshing local data…' : 'Refresh local sources'}</button></div>
    </article>
    <article className="settings-card update-settings-card">
      <div className="settings-card-content"><h3>Application updates</h3><p className={`update-status${updateState.status === 'error' ? ' is-error' : ''}`} role="status">{updateStatusText(updateState)}</p><div className="update-preferences"><label className="settings-option"><span><strong>Check on startup</strong><small>Run an update check when TokenStats opens.</small></span><input type="checkbox" checked={settings.checkOnStartup} disabled={!supported || !settings.enabled} onChange={(event) => void onUpdateSettings({ checkOnStartup: event.target.checked })} /></label><label className="settings-option"><span><strong>Automatic update checks</strong><small>Check GitHub for a new version without downloading it.</small></span><input type="checkbox" checked={settings.enabled} disabled={!supported} onChange={(event) => void onUpdateSettings({ enabled: event.target.checked })} /></label>{supported && settings.enabled ? <label className="settings-option"><span><strong>Check interval</strong><small>{`${updateIntervalLabel(settings.intervalHours)} after the previous scheduled check.`}</small></span><select value={settings.intervalHours} onChange={(event) => void onUpdateSettings({ intervalHours: Number(event.target.value) as UpdateSettings['intervalHours'] })} aria-label="Automatic update check interval">{UPDATE_INTERVAL_HOURS.map((hours) => <option key={hours} value={hours}>{updateIntervalLabel(hours)}</option>)}</select></label> : null}</div><p className="settings-meta">On startup: <strong>{supported ? settings.enabled && settings.checkOnStartup ? 'Yes' : 'No' : 'Unavailable in this build'}</strong> · Interval: <strong>{supported ? settings.enabled ? updateIntervalLabel(settings.intervalHours) : 'Disabled' : 'Unavailable in this build'}</strong> · Last checked: <strong>{updateDateLabel(updateState.lastCheckedAt)}</strong>{supported && settings.enabled && updateState.nextCheckAt ? <> · Next check: <strong>{updateDateLabel(updateState.nextCheckAt)}</strong></> : null}</p></div><div className="settings-actions"><UpdateAction state={updateState} onAction={onUpdateAction} /><button className="secondary-button" type="button" onClick={() => void onCheckForUpdates()} disabled={checkDisabled} aria-busy={updateState.status === 'checking'}>{updateState.status === 'checking' ? 'Checking…' : updateState.status === 'error' ? 'Try again' : 'Check for updates'}</button></div>
    </article>
    <article className="settings-card"><div><h3>Reset imported data</h3><p>Creates and verifies a local SQLite backup, then clears imported events, cursors, scan history, and source status. Codex, Claude Code, and GitHub Copilot source files are never changed.</p><p className="settings-note">After the reset, TokenStats scans the local sources again so the dashboard can be rebuilt from the source logs.</p></div><button className="danger-button" onClick={() => void onReset()} disabled={resetting || scanning} aria-busy={resetting}>{resetting ? 'Resetting and re-importing…' : 'Reset database & re-import'}</button></article>
  </section>
}

function DashboardView({ data, chartType, setChartType }: { data: Dashboard; chartType: DashboardChartType; setChartType: (type: DashboardChartType) => void }): React.JSX.Element {
  const labels = useMemo(() => bucketLabels(data), [data])
  const modelTotals = useMemo(() => [...data.modelTotals].sort((a, b) => tokens(b.totalTokens) - tokens(a.totalTokens) || a.sourceId.localeCompare(b.sourceId) || a.model.localeCompare(b.model)), [data])
  const series = useMemo(() => {
    const seen = new Map<string, { sourceId: string; model: string }>()
    for (const item of [...modelTotals, ...data.trend]) seen.set(seriesKey(item.sourceId, item.model), { sourceId: item.sourceId, model: item.model })
    return [...seen.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, value]) => value)
  }, [modelTotals, data.trend])
  const seriesColors = useMemo(() => new Map(series.map((item, index) => [seriesKey(item.sourceId, item.model), seriesColor(index)])), [series])
  const [activeModel, setActiveModel] = useState<string | null>(null)
  useEffect(() => { setActiveModel(null) }, [data])
  const colorFor = (key: string): string => activeModel === null || activeModel === key ? seriesColors.get(key) ?? mutedChartColor : mutedChartColor
  const lineChartData = useMemo<ChartData<'line'>>(() => ({
    labels: labels.map((item) => item.label),
    datasets: series.map(({ sourceId, model }) => {
      const color = colorFor(seriesKey(sourceId, model))
      return {
      label: seriesLabel(data, sourceId, model),
      data: labels.map(({ bucket }) => tokens(data.trend.find((item) => item.sourceId === sourceId && item.model === model && item.bucket === bucket)?.totalTokens)),
      borderColor: color, backgroundColor: color, pointBackgroundColor: color, pointBorderColor: color, borderWidth: 2, pointRadius: 3, pointHoverRadius: 5, tension: 0.3
      }
    })
  }), [data, labels, series, seriesColors, activeModel])
  const barChartData = useMemo<ChartData<'bar'>>(() => ({
    labels: labels.map((item) => item.label),
    datasets: series.map(({ sourceId, model }) => {
      const color = colorFor(seriesKey(sourceId, model))
      return {
      label: seriesLabel(data, sourceId, model),
      data: labels.map(({ bucket }) => tokens(data.trend.find((item) => item.sourceId === sourceId && item.model === model && item.bucket === bucket)?.totalTokens)),
      borderColor: color, backgroundColor: color, borderWidth: 1, borderRadius: 3, maxBarThickness: 28
      }
    })
  }), [data, labels, series, seriesColors, activeModel])
  const pieChartData = useMemo<ChartData<'pie'>>(() => ({
    labels: modelTotals.map((model) => seriesLabel(data, model.sourceId, model.model)),
    datasets: [{
      data: modelTotals.map((model) => tokens(model.totalTokens)),
      backgroundColor: modelTotals.map((model) => colorFor(seriesKey(model.sourceId, model.model))),
      borderColor: '#101a27',
      borderWidth: 2,
      hoverOffset: 8
    }]
  }), [data, modelTotals, seriesColors, activeModel])
  const chartOptions = useMemo(() => ({
    responsive: true, maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: { legend: { display: false }, tooltip: { callbacks: { label: (context) => `${context.dataset.label}: ${exact(context.parsed.y)} tokens` } } },
    scales: {
      x: { grid: { color: 'rgba(171, 194, 222, 0.09)' }, ticks: { color: '#9dacc0', maxRotation: 0, autoSkip: true, maxTicksLimit: data.range.bucket === 'hour' ? 8 : data.range.bucket === 'month' ? 6 : 10 } },
      y: { beginAtZero: true, grid: { color: 'rgba(171, 194, 222, 0.12)' }, border: { display: false }, ticks: { color: '#9dacc0', callback: (value) => compact(Number(value)) } }
    }
  }), [data.range.bucket])
  const pieOptions = useMemo<ChartOptions<'pie'>>(() => ({
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: { callbacks: { label: (context) => `${context.label}: ${exact(context.parsed)} tokens` } }
    }
  }), [])
  const lineOptions = chartOptions as ChartOptions<'line'>
  const barOptions = chartOptions as ChartOptions<'bar'>

  return <>
    <section className="summary" aria-labelledby="period-summary"><div><p className="section-kicker" id="period-summary">Reported total</p><strong>{exact(data.totals.totalTokens)}</strong><span>tokens</span><p className="range-label">{humanRange(data)} <span aria-label="Reported tokens; cached input may be included">· reported tokens · cached input may be included</span></p></div><dl><div><dt>Events</dt><dd>{exact(data.eventCount)}</dd></div><div><dt>Sessions</dt><dd>{exact(data.sessionCount)}</dd></div><div><dt>Active days</dt><dd>{exact(data.activeDayCount)}</dd></div><div className={`summary-cost is-${data.estimatedCost.coverage}`}><dt>Est. API-equivalent cost</dt><dd title={costTitle(data.estimatedCost, data)}>{costText(data.estimatedCost)}</dd><span>{costCoverageText(data.estimatedCost)} · {pricingSourceText(data, data.estimatedCost)}</span></div></dl></section>
    <section className="analytics-grid">
      <article className="chart-panel"><div className="panel-heading"><div><p className="section-kicker">Usage by model</p><h2>Token activity</h2></div><div className="segmented-control chart-toggle" aria-label="Chart type"><button onClick={() => setChartType('line')} aria-pressed={chartType === 'line'}>Line</button><button onClick={() => setChartType('bar')} aria-pressed={chartType === 'bar'}>Bars</button><button onClick={() => setChartType('pie')} aria-pressed={chartType === 'pie'}>Pie</button></div></div><div className={`chart-frame${chartType === 'pie' ? ' pie-chart-frame' : ''}`} role="img" aria-label={`Token activity by model for ${humanRange(data)}. The model breakdown below provides the exact values.`}>{chartType === 'line' ? <Line data={lineChartData} options={lineOptions} /> : chartType === 'bar' ? <Bar data={barChartData} options={barOptions} /> : <Pie data={pieChartData} options={pieOptions} />}</div></article>
      <ModelBreakdown data={data} models={modelTotals} total={tokens(data.totals.totalTokens)} colors={seriesColors} activeModel={activeModel} onModelHover={setActiveModel} />
    </section>
    <section className="token-breakdown" aria-labelledby="token-breakdown"><div><p className="section-kicker">Reported fields</p><h2 id="token-breakdown">Token breakdown</h2></div><div className="category-list">{data.categories.map((category) => <div key={category.category}><span>{category.category}</span><strong title={`${exact(category.tokens)} tokens`}>{exact(category.tokens)}</strong></div>)}</div><p>Categories may overlap. The period total uses the reported total.</p></section>
  </>
}

function ModelBreakdown({ data, models, total, colors, activeModel, onModelHover }: { data: Dashboard; models: Dashboard['modelTotals']; total: number; colors: Map<string, string>; activeModel: string | null; onModelHover: (key: string | null) => void }): React.JSX.Element {
  return <article className="model-panel"><div className="panel-heading"><div><p className="section-kicker">Model breakdown</p><h2>Where tokens went</h2></div></div><div className="model-list">{models.map((model) => { const key = seriesKey(model.sourceId, model.model); const value = tokens(model.totalTokens); const share = total > 0 ? (value / total) * 100 : 0; const unknown = model.model === 'Unknown'; return <div className={`model-row${activeModel === key ? ' is-active' : ''}`} key={`${model.model}-${model.sourceId}`} role="button" tabIndex={0} aria-pressed={activeModel === key} onMouseEnter={() => onModelHover(key)} onMouseLeave={() => onModelHover(null)} onFocus={() => onModelHover(key)} onBlur={() => onModelHover(null)} onKeyDown={(event) => { if (event.key === 'Escape') onModelHover(null) }}><span className="model-dot" style={{ backgroundColor: colors.get(key) }} aria-hidden="true" /><div className="model-name"><strong title={unknown ? unknownModelNote : undefined}>{seriesLabel(data, model.sourceId, model.model)}</strong><span>{exact(model.eventCount)} {model.eventCount === 1 ? 'event' : 'events'} · {share.toFixed(1)}%</span>{unknown && <small>Model identifier missing in source log</small>}</div><div className="model-value"><strong title={`${exact(value)} tokens`}>{exact(value)}</strong><span>{compact(value)} tokens</span><span className={`model-cost is-${model.estimatedCost.coverage}`} title={unknown ? unknownModelNote : costTitle(model.estimatedCost, data)}>{costText(model.estimatedCost)}</span></div></div> })}</div></article>
}

function SourceFooter({ sources, excludedSourceIds, onToggle }: { sources: Dashboard['sources']; excludedSourceIds: string[]; onToggle: (sourceId: string) => Promise<void> }): React.JSX.Element | null {
  if (sources.length === 0) return null
  return <footer className="source-footer" aria-label="Local source status"><p className="section-kicker">Local source status · click a source to include or exclude it from statistics</p><div className="source-status-list">{sources.map((source) => { const included = !excludedSourceIds.includes(source.sourceId); return <section className={`source-status${included ? '' : ' is-excluded'}`} key={source.sourceId} role="button" tabIndex={0} aria-pressed={included} aria-label={`${source.label}: ${included ? 'included in' : 'excluded from'} statistics`} title={included ? 'Click to exclude from statistics' : 'Click to include in statistics'} onClick={() => void onToggle(source.sourceId)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void onToggle(source.sourceId) } }}><div><strong>{source.label}</strong>{included ? <span className={`source-indicator is-${source.status.replaceAll(' ', '-')}`}>{source.status}</span> : <span className="source-indicator is-excluded">excluded</span>}</div><span>{source.lastSuccessfulScan ? `Last successful scan ${scanDate.format(new Date(source.lastSuccessfulScan))}` : 'Not scanned yet'}</span><span>{exact(source.filesScanned)} files · {exact(source.eventsImported)} new events</span><small>{sourceStatusNote(source.status)}</small>{source.warnings.length > 0 && <div className="warnings" role="status">{source.warnings.map((warning, index) => <span key={`${warning.message}-${index}`}>{warning.message}{warning.count > 1 ? ` (${warning.count})` : ''}</span>)}</div>}</section> })}</div></footer>
}

createRoot(document.getElementById('root')!).render(<App />)
