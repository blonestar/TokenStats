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
import { DEFAULT_REFRESH_SETTINGS, DEFAULT_SOURCE_SETTINGS, DEFAULT_UPDATE_SETTINGS, IDLE_SCAN_STATE, type CostEstimate, type CustomDateRange, type Dashboard, type DashboardUsage, type DashboardPreset, type DashboardPeriod, type DashboardQuery, type RefreshSettings, type ScanState, type SourceSettings, type UpdateSettings, type UpdateState } from '../../shared/contracts'
import tokenStatsIcon from '../../../assets/icons/64x64.png'
import { sortModelTotals } from './model-sort'
import { isCustomRange, loadDashboardPreferences, saveDashboardPreferences, type DashboardChartType, type ModelSort } from './dashboard-preferences'
import { exact, scanDate, sourceIndicatorClass, sourceReady, sourceStatusNote } from './format'
import { ReportProblemDialog } from './ReportProblemDialog'
import { SettingsPage } from './settings/SettingsPage'
import { UpdateAction } from './update-action'
import './styles.css'

ChartJS.register(ArcElement, CategoryScale, LinearScale, PointElement, LineElement, BarElement, Tooltip, Legend)

const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const usdNumber = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const rangeDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const monthDate = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' })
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
const compact = (value: number | null | undefined): string => compactNumber.format(tokens(value))
const pricingSnapshotIds = (estimate: CostEstimate): string[] => estimate.pricingSnapshotIds ?? []
const costText = (estimate: CostEstimate): string => estimate.amountUsd !== null ? usdNumber.format(estimate.amountUsd) : pricingSnapshotIds(estimate).length > 0 ? 'Incomplete token data' : 'No reliable estimate'
const coveragePercent = (estimate: CostEstimate): string => {
  const share = estimate.totalEvents > 0 ? Math.floor((estimate.pricedEvents / estimate.totalEvents) * 100) : 0
  return `${Math.max(share, 1)}%`
}
const costCoverageText = (estimate: CostEstimate): string => estimate.coverage === 'complete' ? 'All usage priced' : estimate.coverage === 'partial' ? `${coveragePercent(estimate)} of usage priced` : pricingSnapshotIds(estimate).length > 0 ? 'Pricing found · token fields incomplete' : 'No priced usage'
const costCoverageDetail = (estimate: CostEstimate): string => `${exact(estimate.pricedEvents)} of ${exact(estimate.totalEvents)} events priced`
const providerLabels: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic', github: 'GitHub' }
const pricingSourceText = (data: Dashboard, estimate: CostEstimate): string => {
  const snapshotIds = estimate.snapshotIds.length > 0 ? estimate.snapshotIds : pricingSnapshotIds(estimate)
  const latestByProvider = new Map<string, string>()
  for (const snapshot of data.pricingSnapshots) {
    if (!snapshotIds.includes(snapshot.id)) continue
    const current = latestByProvider.get(snapshot.provider)
    if (current === undefined || snapshot.verifiedAt > current) latestByProvider.set(snapshot.provider, snapshot.verifiedAt)
  }
  if (latestByProvider.size === 0) return 'No matching pricing snapshot'
  const providers = [...latestByProvider].map(([provider, verifiedAt]) => `${providerLabels[provider] ?? provider} (${verifiedAt})`).sort()
  return `Pricing checked: ${providers.join(', ')}`
}
const costTitle = (estimate: CostEstimate, data: Dashboard): string => [costText(estimate), costCoverageDetail(estimate), pricingSourceText(data, estimate), 'Estimated API-equivalent cost, not a bill'].join('\n')
const dayKey = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const seriesKey = (sourceId: string, model: string): string => `${sourceId}\u0000${model}`
const seriesColor = (index: number): string => chartPalette[index] ?? `hsl(${Math.round((index * 137.508) % 360)} 76% 62%)`
const toggleId = (ids: string[], id: string): string[] => ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]
const sourceLabel = (data: Dashboard, sourceId: string): string => data.sources.find((source) => source.sourceId === sourceId)?.label ?? sourceId
const modelLabel = (model: string): string => model === 'Unknown' ? 'Model unavailable' : model
const unknownModelNote = 'The source log did not provide a model identifier for these records. Tokens are still counted, but no model price can be matched.'
const seriesLabel = (data: Dashboard, sourceId: string, model: string): string => `${sourceLabel(data, sourceId)} · ${modelLabel(model)}`
const dateInput = (date: Date): string => dayKey(date)
const normaliseCustomRange = (range: CustomDateRange): CustomDateRange => {
  const today = dateInput(new Date())
  if (isCustomRange(range)) return { ...range }
  return { startDate: today, endDate: today }
}

const REFRESHED_BUBBLE_MS = 3000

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
  const [reportOpen, setReportOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [chartType, setChartType] = useState<DashboardChartType>(preferences.chartType)
  const [modelSort, setModelSort] = useState<ModelSort>(preferences.modelSort)
  const [version, setVersion] = useState<string | null>(null)
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle', version: null, progress: null, message: null, canInstall: false, settings: DEFAULT_UPDATE_SETTINGS, lastCheckedAt: null, nextCheckAt: null })
  const requestSequence = useRef(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null)
  const scanReason = useRef<ScanState['reason']>('startup')
  const scanning = scanState.status === 'scanning'

  useEffect(() => { saveDashboardPreferences({ period, chartType, customRange, modelSort }) }, [period, chartType, customRange, modelSort])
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
  const loadsInFlight = useRef(0)
  // A quiet load refreshes the visible numbers without the "Refreshing data…" indicator.
  const load = async (query = queryFor(), { quiet = false } = {}): Promise<void> => {
    if (quiet && loadsInFlight.current > 0) return
    const requestId = ++requestSequence.current
    loadsInFlight.current += 1
    if (!quiet) setLoading(true)
    try {
      const nextData = await window.tokenStats.getDashboard(query)
      if (requestId === requestSequence.current) setData(nextData)
      if (requestId === requestSequence.current) setError(null)
    } catch {
      if (requestId === requestSequence.current) setError('Dashboard data is unavailable.')
    } finally {
      loadsInFlight.current -= 1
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
  useEffect(() => window.tokenStats.onDataChanged(() => { void load(queryFor(), { quiet: true }) }), [period, customRange.startDate, customRange.endDate])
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
    setUpdateState(await window.tokenStats.setUpdateSettings({ ...updateState.settings, ...changes }))
  }

  const refreshSettingsAction = async (changes: Partial<RefreshSettings>): Promise<void> => {
    setRefreshSettings(await window.tokenStats.setRefreshSettings({ ...refreshSettings, ...changes }))
  }

  const sourceSettingsAction = async (nextSettings: SourceSettings): Promise<void> => {
    const previous = sourceSettings
    setSourceSettings(nextSettings)
    try {
      setSourceSettings(await window.tokenStats.setSourceSettings(nextSettings))
    } catch (cause) {
      setSourceSettings(previous)
      throw cause
    } finally {
      await load(queryFor())
    }
  }
  const toggleSourceIncluded = (sourceId: string): Promise<void> => sourceSettingsAction({ ...sourceSettings, excludedSourceIds: toggleId(sourceSettings.excludedSourceIds, sourceId) })
  const toggleSourceVisible = (sourceId: string): Promise<void> => sourceSettingsAction({ ...sourceSettings, hiddenSourceIds: toggleId(sourceSettings.hiddenSourceIds, sourceId) })

  // The report dialog hides itself while capturing; from Settings the dashboard is shown until its charts finish animating.
  const captureDashboard = async (): Promise<string | null> => {
    const previous = view
    if (previous !== 'dashboard') setView('dashboard')
    await new Promise((resolve) => setTimeout(resolve, previous === 'dashboard' ? 200 : 1300))
    try {
      return await window.tokenStats.captureWindow()
    } finally {
      if (previous !== 'dashboard') setView(previous)
    }
  }

  const brand = <div className="brand">
        <img src={tokenStatsIcon} alt="" width="40" height="40" />
        <div><div className="brand-title"><h1>TokenStats</h1><span className="app-version" aria-label={version ? `Version ${version}` : 'Application version'}>v{version ?? '…'}</span><span className="app-by">by Bojan</span><UpdateAction state={updateState} onAction={updateAction} /></div><p>Local usage metadata only — no prompt or response content stored.</p></div>
      </div>
  if (!data && loading) return <main className="app-shell" aria-busy="true"><header className="topbar">{brand}</header><DashboardPlaceholder note="Loading local usage…" /></main>
  if (!data) return <main className="loading" role="alert">Dashboard data is unavailable.</main>

  const busy = scanning || resetting
  const importing = scanning && !resetting && scanState.reason !== 'automatic'
  const visibleSources = data.sources.filter((source) => !sourceSettings.hiddenSourceIds.includes(source.sourceId))
  const noIncludedSources = visibleSources.every((source) => sourceSettings.excludedSourceIds.includes(source.sourceId))
  return <main className="app-shell" aria-busy={busy}>
    <header className="topbar">
      {brand}
      <div className="header-actions">
        <span className="source-summary">{visibleSources.filter((source) => sourceReady(source.status)).length} of {visibleSources.length} sources ready</span>
        <nav className="segmented-control view-nav" aria-label="Application view"><button onClick={() => setView('dashboard')} aria-current={view === 'dashboard' ? 'page' : undefined}>Dashboard</button><button onClick={() => setView('settings')} aria-current={view === 'settings' ? 'page' : undefined}>Settings</button></nav>
        <button className="scan-button" onClick={() => void scan()} disabled={busy} aria-busy={busy}>{busy ? 'Refreshing local data…' : 'Refresh local sources'}</button>
      </div>
    </header>

    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {view === 'settings' ? <SettingsPage version={version} sources={data.sources} sourceSettings={sourceSettings} onToggleSourceVisible={toggleSourceVisible} onToggleSourceIncluded={toggleSourceIncluded} refreshSettings={refreshSettings} onRefreshSettings={refreshSettingsAction} scanning={scanning} resetting={resetting} onScan={scan} onReset={resetAndReimport} updateState={updateState} onUpdateAction={updateAction} onCheckForUpdates={checkForUpdates} onUpdateSettings={updateSettingsAction} onReportProblem={() => setReportOpen(true)} /> : <>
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

    {noIncludedSources ? <NoSourcesState hasVisibleSources={visibleSources.length > 0} onOpenSettings={() => setView('settings')} /> : data.eventCount === 0 && importing ? <DashboardPlaceholder note="Reading local usage. Numbers appear here as each harness is imported." /> : data.eventCount === 0 ? <EmptyState data={data} scanning={busy} onScan={scan} onReportProblem={() => setReportOpen(true)} /> : <DashboardView data={data} chartType={chartType} setChartType={setChartType} modelSort={modelSort} setModelSort={setModelSort} />}
    </>}
    {view === 'dashboard' && <SourceFooter sources={visibleSources} excludedSourceIds={sourceSettings.excludedSourceIds} onToggle={(sourceId) => toggleSourceIncluded(sourceId).catch(() => setError('Source settings could not be saved.'))} />}
    {resetting && <ScanOverlay />}
    <ReportProblemDialog open={reportOpen} onClose={() => setReportOpen(false)} onCaptureScreenshot={captureDashboard} />
    <RefreshBubble refreshing={importing} refreshed={refreshedAt !== null} />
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

// Shown before the first numbers arrive: the dashboard layout with neutral blocks in place of values.
function DashboardPlaceholder({ note }: { note: string }): React.JSX.Element {
  const block = (className: string): React.JSX.Element => <span className={`placeholder-block ${className}`} aria-hidden="true" />
  return <div className="dashboard-placeholder" aria-busy="true">
    <section className="summary"><div><p className="section-kicker">Reported total</p>{block('placeholder-total')}<p className="range-label" role="status">{note}</p></div><dl>{['Events', 'Sessions', 'Active days', 'Est. API-equivalent cost'].map((label) => <div key={label}><dt>{label}</dt><dd>{block('placeholder-value')}</dd></div>)}</dl></section>
    <section className="analytics-grid">
      <div className="analytics-main">
        <article className="chart-panel"><div className="panel-heading"><div><p className="section-kicker">Usage by model</p><h2>Token activity</h2></div></div><div className="chart-frame">{block('placeholder-chart')}</div></article>
        <section className="token-breakdown"><div><p className="section-kicker">Reported fields</p><h2>Token breakdown</h2></div><div className="category-list">{['Input', 'Uncached input', 'Cache read', 'Cache write', 'Output', 'Reasoning'].map((label) => <div key={label}><span>{label}</span>{block('placeholder-value')}</div>)}</div></section>
      </div>
      <article className="model-panel"><div className="panel-heading"><div><p className="section-kicker">Model breakdown</p><h2>Where tokens went</h2></div></div><div className="model-list">{[0, 1, 2, 3, 4].map((row) => <div key={row} className="placeholder-row">{block('placeholder-dot')}{block('placeholder-label')}{block('placeholder-value')}</div>)}</div></article>
    </section>
  </div>
}

function EmptyState({ data, scanning, onScan, onReportProblem }: { data: Dashboard; scanning: boolean; onScan: () => Promise<void>; onReportProblem: () => void }): React.JSX.Element {
  const hasScanned = data.sources.some((source) => source.status !== 'not scanned' || source.lastSuccessfulScan !== null)
  const title = hasScanned ? 'No usage in this date range' : 'Ready for a first private scan'
  const description = hasScanned ? `No recorded token usage was found for ${humanRange(data)}. Try another period or refresh local sources for newly available history. TokenStats never stores prompt or response content.` : 'Refresh local Codex, Claude Code & Desktop, GitHub Copilot, and Antigravity CLI histories to import token metadata. TokenStats never stores prompt or response content.'
  return <section className="empty-state"><p className="section-kicker">{hasScanned ? 'No usage recorded for this period' : 'No usage data yet'}</p><h2>{title}</h2><p>{description}</p><button className="scan-button" onClick={() => void onScan()} disabled={scanning} aria-busy={scanning}>{scanning ? 'Refreshing local data…' : 'Refresh local sources'}</button><p className="empty-state-help">Expected usage here? <button type="button" className="link-button" onClick={onReportProblem}>Report a problem</button></p></section>
}
function DashboardView({ data, chartType, setChartType, modelSort, setModelSort }: { data: Dashboard; chartType: DashboardChartType; setChartType: (type: DashboardChartType) => void; modelSort: ModelSort; setModelSort: (sort: ModelSort) => void }): React.JSX.Element {
  const labels = useMemo(() => bucketLabels(data), [data])
  const modelTotals = useMemo(() => sortModelTotals(data.modelTotals, 'tokens'), [data])
  const breakdownModels = useMemo(() => sortModelTotals(data.modelTotals, modelSort), [data, modelSort])
  const series = useMemo(() => {
    const seen = new Map<string, { sourceId: string; model: string }>()
    for (const item of [...modelTotals, ...data.trend]) seen.set(seriesKey(item.sourceId, item.model), { sourceId: item.sourceId, model: item.model })
    return [...seen.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, value]) => value)
  }, [modelTotals, data.trend])
  const seriesColors = useMemo(() => new Map(series.map((item, index) => [seriesKey(item.sourceId, item.model), seriesColor(index)])), [series])
  const [hoveredModel, setHoveredModel] = useState<string | null>(null)
  const [selectedModel, setSelectedModel] = useState<string | null>(null)
  useEffect(() => {
    setHoveredModel(null)
    setSelectedModel((current) => current !== null && modelTotals.some((model) => seriesKey(model.sourceId, model.model) === current) ? current : null)
  }, [data])
  const activeModel = selectedModel ?? hoveredModel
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
    <section className="summary" aria-labelledby="period-summary"><div><p className="section-kicker" id="period-summary">Reported total</p><strong>{exact(data.totals.totalTokens)}</strong><span>tokens</span><p className="range-label">{humanRange(data)} <span aria-label="Reported tokens; cached input may be included">· reported tokens · cached input may be included</span></p></div><dl><div><dt>Events</dt><dd>{exact(data.eventCount)}</dd></div><div><dt>Sessions</dt><dd>{exact(data.sessionCount)}</dd></div><div><dt>Active days</dt><dd>{exact(data.activeDayCount)}</dd></div><div className={`summary-cost is-${data.estimatedCost.coverage}`}><dt>Est. API-equivalent cost</dt><dd title={costTitle(data.estimatedCost, data)}>{costText(data.estimatedCost)}</dd><span title={costTitle(data.estimatedCost, data)}>{costCoverageText(data.estimatedCost)}</span></div></dl></section>
    <section className="analytics-grid">
      <div className="analytics-main">
        <article className="chart-panel"><div className="panel-heading"><div><p className="section-kicker">Usage by model</p><h2>Token activity</h2></div><div className="segmented-control chart-toggle" aria-label="Chart type"><button onClick={() => setChartType('line')} aria-pressed={chartType === 'line'}>Line</button><button onClick={() => setChartType('bar')} aria-pressed={chartType === 'bar'}>Bars</button><button onClick={() => setChartType('pie')} aria-pressed={chartType === 'pie'}>Pie</button></div></div><div className={`chart-frame${chartType === 'pie' ? ' pie-chart-frame' : ''}`} role="img" aria-label={`Token activity by model for ${humanRange(data)}. The model breakdown below provides the exact values.`}>{chartType === 'line' ? <Line data={lineChartData} options={lineOptions} /> : chartType === 'bar' ? <Bar data={barChartData} options={barOptions} /> : <Pie data={pieChartData} options={pieOptions} />}</div></article>
        <CacheInsights data={data} />
        <section className="token-breakdown" aria-labelledby="token-breakdown"><div><p className="section-kicker">Reported fields</p><h2 id="token-breakdown">Token breakdown</h2></div><div className="category-list">{data.categories.map((category) => <div key={category.category}><span>{category.category}</span><strong title={`${exact(category.tokens)} tokens`}>{exact(category.tokens)}</strong></div>)}</div><p>Input includes cache reads and writes. The period total uses the reported total.</p></section>
      </div>
      <ModelBreakdown data={data} models={breakdownModels} sort={modelSort} onSortChange={setModelSort} total={tokens(data.totals.totalTokens)} colors={seriesColors} activeModel={activeModel} selectedModel={selectedModel} onModelHover={setHoveredModel} onModelSelect={(key) => setSelectedModel((current) => key === null || current === key ? null : key)} />
    </section>
  </>
}

const cacheHitRate = (usage: Pick<DashboardUsage, 'inputTokens' | 'cachedInputTokens'>): number | null => tokens(usage.inputTokens) > 0 ? tokens(usage.cachedInputTokens) / tokens(usage.inputTokens) : null
const percent = (value: number | null): string => value === null ? '—' : `${(value * 100).toFixed(1)}%`

function CacheInsights({ data }: { data: Dashboard }): React.JSX.Element | null {
  const read = tokens(data.totals.cachedInputTokens)
  const write = tokens(data.totals.cacheWriteInputTokens)
  const writeOneHour = Math.min(tokens(data.totals.cacheWriteOneHourInputTokens), write)
  if (read === 0 && write === 0) return null
  const components = data.estimatedCost.components
  const costParts = components === null ? [] : [
    { key: 'uncached', label: 'Uncached input', usd: components.uncachedInputUsd },
    { key: 'read', label: 'Cache read', usd: components.cacheReadUsd },
    { key: 'write', label: 'Cache write · 5m', usd: components.cacheWriteUsd },
    { key: 'write-1h', label: 'Cache write · 1h', usd: components.cacheWriteOneHourUsd },
    { key: 'output', label: 'Output', usd: components.outputUsd }
  ].filter((part) => part.usd > 0)
  const costTotal = costParts.reduce((sum, part) => sum + part.usd, 0)
  const estimateNote = data.estimatedCost.coverage === 'partial' ? ` · ${costCoverageText(data.estimatedCost)}` : ''
  return <section className="cache-insights" aria-labelledby="cache-insights"><div><p className="section-kicker">Prompt cache</p><h2 id="cache-insights">Cache usage</h2></div>
    <dl className="cache-stats">
      <div><dt>Cache hit rate</dt><dd>{percent(cacheHitRate(data.totals))}</dd><span>of input read from cache</span></div>
      <div><dt>Cache read</dt><dd title={`${exact(read)} tokens`}>{compact(read)}</dd><span>{exact(read)} tokens</span></div>
      <div><dt>Cache write</dt><dd title={`${exact(write)} tokens`}>{compact(write)}</dd><span>{writeOneHour > 0 ? `${compact(write - writeOneHour)} 5m · ${compact(writeOneHour)} 1h` : `${exact(write)} tokens`}</span></div>
      <div className="cache-savings"><dt>Est. cache savings</dt><dd title="Estimated difference between pricing cache reads and writes at the plain input rate and their cache rates. API-equivalent estimate, not a bill.">{components === null ? 'No reliable estimate' : usdNumber.format(components.cacheSavingsUsd)}</dd><span>vs. no prompt cache{estimateNote}</span></div>
    </dl>
    {costTotal > 0 && <div className="cost-split"><p className="section-kicker">Est. cost by token type</p><div className="cost-split-bar" role="img" aria-label={costParts.map((part) => `${part.label} ${usdNumber.format(part.usd)}`).join(', ')}>{costParts.map((part) => <span key={part.key} className={`is-${part.key}`} style={{ width: `${(part.usd / costTotal) * 100}%` }} title={`${part.label}: ${usdNumber.format(part.usd)}`} />)}</div><ul className="cost-split-legend">{costParts.map((part) => <li key={part.key}><span className={`cost-swatch is-${part.key}`} aria-hidden="true" />{part.label}<strong>{usdNumber.format(part.usd)}</strong><small>{((part.usd / costTotal) * 100).toFixed(1)}%</small></li>)}</ul></div>}
  </section>
}

const supplementalNote = 'Included in the total: tokens from the session totals that Claude Code records but that have no transcript message, such as context compaction and background calls.'

const pricingNote = (model: Dashboard['modelTotals'][number]): string | null => {
  const estimate = model.estimatedCost
  if (estimate.coverage === 'complete') return null
  if (model.model === 'Unknown') return 'No model ID in the source log, so no price applies.'
  if (estimate.coverage === 'partial') return `Only ${exact(estimate.pricedEvents)} of ${exact(estimate.totalEvents)} events could be priced.`
  return pricingSnapshotIds(estimate).length > 0 ? 'Token data is incomplete, so no price was calculated.' : 'This model has no price in the pricing catalog.'
}

function ModelDetails({ id, data, model }: { id: string; data: Dashboard; model: Dashboard['modelTotals'][number] }): React.JSX.Element {
  const input = tokens(model.inputTokens)
  const read = tokens(model.cachedInputTokens)
  const write = tokens(model.cacheWriteInputTokens)
  const writeOneHour = Math.min(tokens(model.cacheWriteOneHourInputTokens), write)
  const components = model.estimatedCost.components
  const usd = (value: number | undefined): string => value === undefined ? '—' : usdNumber.format(value)
  const rows = [
    { label: 'Uncached input', tokens: Math.max(0, input - read - write), cost: components?.uncachedInputUsd },
    { label: 'Cache read', tokens: read, cost: components?.cacheReadUsd },
    { label: writeOneHour > 0 ? 'Cache write · 5m' : 'Cache write', tokens: write - writeOneHour, cost: components?.cacheWriteUsd },
    ...(writeOneHour > 0 ? [{ label: 'Cache write · 1h', tokens: writeOneHour, cost: components?.cacheWriteOneHourUsd }] : []),
    { label: tokens(model.reasoningOutputTokens) > 0 ? `Output (${compact(model.reasoningOutputTokens)} reasoning)` : 'Output', tokens: tokens(model.outputTokens), cost: components?.outputUsd }
  ]
  return <div className="model-details" id={id} role="region" aria-label={`${seriesLabel(data, model.sourceId, model.model)} details`}>
    <table>
      <thead><tr><th scope="col">Type</th><th scope="col">Tokens</th><th scope="col">Est. cost</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.label}><th scope="row">{row.label}</th><td>{exact(row.tokens)}</td><td>{usd(row.cost)}</td></tr>)}</tbody>
      <tfoot><tr><th scope="row">Total</th><td>{exact(tokens(model.totalTokens))}</td><td>{costText(model.estimatedCost)}</td></tr></tfoot>
    </table>
    <dl><div><dt>Cache hit rate</dt><dd>{percent(cacheHitRate(model))}</dd></div><div><dt>Est. cache savings</dt><dd className="is-savings">{usd(components?.cacheSavingsUsd)}</dd></div>{model.supplementalTokens > 0 && <div><dt title={supplementalNote}>Not in transcript (compaction/background)</dt><dd>{exact(model.supplementalTokens)}</dd></div>}</dl>
    {pricingNote(model) !== null && <p>{pricingNote(model)}</p>}
  </div>
}

function ModelBreakdown({ data, models, sort, onSortChange, total, colors, activeModel, selectedModel, onModelHover, onModelSelect }: { data: Dashboard; models: Dashboard['modelTotals']; sort: ModelSort; onSortChange: (sort: ModelSort) => void; total: number; colors: Map<string, string>; activeModel: string | null; selectedModel: string | null; onModelHover: (key: string | null) => void; onModelSelect: (key: string | null) => void }): React.JSX.Element {
  return <article className="model-panel"><div className="panel-heading"><div><p className="section-kicker">Model breakdown · click a model to pin it</p><h2>Where tokens went</h2></div><div className="segmented-control model-sort" role="group" aria-label="Sort models by"><button onClick={() => onSortChange('tokens')} aria-pressed={sort === 'tokens'} title="Sort by reported tokens">Tokens</button><button onClick={() => onSortChange('cost')} aria-pressed={sort === 'cost'} title="Sort by estimated API-equivalent cost; models without a price come last">Est. cost</button></div></div><div className="model-list">{models.map((model, index) => {
    const key = seriesKey(model.sourceId, model.model); const value = tokens(model.totalTokens); const share = total > 0 ? (value / total) * 100 : 0; const unknown = model.model === 'Unknown'; const selected = selectedModel === key; const detailsId = `model-details-${index}`
    return <React.Fragment key={`${model.model}-${model.sourceId}`}>
      <div className={`model-row${activeModel === key ? ' is-active' : ''}${selected ? ' is-selected' : ''}`} role="button" tabIndex={0} aria-pressed={selected} aria-expanded={selected} aria-controls={selected ? detailsId : undefined} title={selected ? 'Click to unpin' : 'Click to pin this model and show details'} onClick={() => onModelSelect(key)} onMouseEnter={() => onModelHover(key)} onMouseLeave={() => onModelHover(null)} onFocus={() => onModelHover(key)} onBlur={() => onModelHover(null)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onModelSelect(key) } else if (event.key === 'Escape') { onModelHover(null); onModelSelect(null) } }}><span className="model-dot" style={{ backgroundColor: colors.get(key) }} aria-hidden="true" /><div className="model-name"><strong title={unknown ? unknownModelNote : undefined}>{seriesLabel(data, model.sourceId, model.model)}</strong><span>{exact(model.eventCount)} {model.eventCount === 1 ? 'event' : 'events'} · {share.toFixed(1)}%{cacheHitRate(model) !== null && <> · <span className="model-cache" title="Share of input tokens read from the prompt cache">{percent(cacheHitRate(model))} cached</span></>}{model.supplementalTokens > 0 && <> · <span className="model-supplemental" title={supplementalNote}>{compact(model.supplementalTokens)} not in transcript</span></>}</span>{unknown && <small>Model identifier missing in source log</small>}</div><div className="model-value"><strong title={`${exact(value)} tokens`}>{exact(value)}</strong><span>{compact(value)} tokens</span><span className={`model-cost is-${model.estimatedCost.coverage}`} title={unknown ? unknownModelNote : costTitle(model.estimatedCost, data)}>{costText(model.estimatedCost)}</span></div></div>
      {selected && <ModelDetails id={detailsId} data={data} model={model} />}
    </React.Fragment>
  })}</div></article>
}

function SourceFooter({ sources, excludedSourceIds, onToggle }: { sources: Dashboard['sources']; excludedSourceIds: string[]; onToggle: (sourceId: string) => Promise<void> }): React.JSX.Element | null {
  if (sources.length === 0) return null
  return <footer className="source-footer" aria-label="Local source status"><p className="section-kicker">Local source status · click a source to include or exclude it from statistics</p><div className="source-status-list">{sources.map((source) => { const included = !excludedSourceIds.includes(source.sourceId); return <section className={`source-status${included ? '' : ' is-excluded'}`} key={source.sourceId} role="button" tabIndex={0} aria-pressed={included} aria-label={`${source.label}: ${included ? 'included in' : 'excluded from'} statistics`} title={included ? 'Click to exclude from statistics' : 'Click to include in statistics'} onClick={() => void onToggle(source.sourceId)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void onToggle(source.sourceId) } }}><div><strong>{source.label}</strong>{included ? <span className={sourceIndicatorClass(source.status)}>{source.status}</span> : <span className="source-indicator is-excluded">excluded</span>}</div><span>{source.lastSuccessfulScan ? `Last successful scan ${scanDate.format(new Date(source.lastSuccessfulScan))}` : 'Not scanned yet'}</span><span>{exact(source.filesScanned)} files · {exact(source.eventsImported)} new events</span><small>{sourceStatusNote(source.status)}</small>{source.warnings.length > 0 && <div className="warnings" role="status">{source.warnings.map((warning, index) => <span key={`${warning.message}-${index}`}>{warning.message}{warning.count > 1 ? ` (${warning.count})` : ''}</span>)}</div>}</section> })}</div></footer>
}

createRoot(document.getElementById('root')!).render(<App />)
