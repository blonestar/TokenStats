export const PROJECT_URL = 'https://github.com/blonestar/TokenStats'
export type TokenUsage = { inputTokens: number | null; outputTokens: number | null; cachedInputTokens: number | null; cacheWriteInputTokens: number | null; reasoningOutputTokens: number | null; totalTokens: number | null }
export type Warning = { message: string; count: number }
export type CostCoverage = 'complete' | 'partial' | 'none'
// USD split of the priced events only; `cacheSavingsUsd` compares cached reads and cache writes with the plain input rate.
export type CostComponents = { uncachedInputUsd: number; cacheReadUsd: number; cacheWriteUsd: number; cacheWriteOneHourUsd: number; outputUsd: number; cacheSavingsUsd: number }
export type CostEstimate = { amountUsd: number | null; currency: string; kind: 'estimated' | 'unknown'; coverage: CostCoverage; pricedEvents: number; totalEvents: number; snapshotIds: string[]; pricingSnapshotIds: string[]; components: CostComponents | null }
export type PricingSnapshotInfo = { id: string; provider: string; product: string; verifiedAt: string; currency: string; billingMode: string }
export type DashboardPreset = 'today' | 'yesterday' | 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth' | 'last6Months'
export type DashboardPeriod = DashboardPreset | 'custom'
export type DashboardBucket = 'hour' | 'day' | 'month'
export type CustomDateRange = { startDate: string; endDate: string }
export type DashboardQuery = DashboardPeriod | ({ period: 'custom' } & CustomDateRange)
export type DashboardRange = { start: string; end: string; startLabel: string; endLabel: string; label: string; bucket: DashboardBucket }
export type DashboardUsage = TokenUsage & { cacheWriteOneHourInputTokens: number | null }
export type DashboardTrend = DashboardUsage & { bucket: string; model: string; sourceId: string; eventCount: number }
// `supplementalTokens` is the part of `totalTokens` reported only in session totals (for example Claude Code compaction and background calls), not in the transcript.
export type DashboardModelTotal = DashboardUsage & { model: string; sourceId: string; eventCount: number; supplementalTokens: number; estimatedCost: CostEstimate }
export type SourceStatus = 'healthy' | 'otel enabled' | 'otel file present' | 'session-state fallback' | 'not found' | 'error' | 'not scanned'
export type DashboardSource = { sourceId: string; providerId: string; label: string; status: SourceStatus; lastSuccessfulScan: string | null; filesScanned: number; eventsImported: number; warnings: Warning[]; visible: boolean; included: boolean }
export type SourceSettings = { hiddenSourceIds: string[]; excludedSourceIds: string[] }
export const DEFAULT_SOURCE_SETTINGS: SourceSettings = { hiddenSourceIds: [], excludedSourceIds: [] }
export type Dashboard = {
  period: DashboardPeriod
  range: DashboardRange
  totals: DashboardUsage
  estimatedCost: CostEstimate
  pricingSnapshots: PricingSnapshotInfo[]
  eventCount: number
  sessionCount: number
  activeDayCount: number
  daily: Array<{ day: string; totalTokens: number }>
  trend: DashboardTrend[]
  modelTotals: DashboardModelTotal[]
  categories: Array<{ category: string; tokens: number }>
  sources: DashboardSource[]
}
// Error type, code, and code locations only; messages are never kept because they can quote paths or file content.
export type ErrorSummary = { name: string; code: string | null; syscall: string | null; exitCode: number | null; frames: string[] }
export type ErrorLogArea = 'scan' | 'scan-worker' | 'reset' | 'main' | 'renderer' | 'gpu'
export type ErrorLogEntry = ErrorSummary & { area: ErrorLogArea; sourceId: string | null; firstAt: string; lastAt: string; count: number }
export type ScanSourceResult = { sourceId: string; providerId: string; label: string; kind: string; status: SourceStatus | 'success'; filesScanned: number; eventsImported: number; warnings: number; error?: string; failure?: ErrorSummary }
export type ScanResult = { ok: boolean; filesScanned: number; eventsImported: number; warnings: number; sources: ScanSourceResult[]; error?: string }
export type ResetDatabaseResult = { ok: boolean; cancelled?: boolean; backupName?: string; eventsBackedUp?: number; reimport?: ScanResult; error?: string }
export type ScanReason = 'startup' | 'manual' | 'automatic' | 'reset'
export type ScanState = { status: 'idle' | 'scanning'; reason: ScanReason | null }
export const IDLE_SCAN_STATE: ScanState = { status: 'idle', reason: null }
export const REFRESH_INTERVAL_MINUTES = [1, 5, 10, 15, 30, 60] as const
export type RefreshIntervalMinutes = typeof REFRESH_INTERVAL_MINUTES[number]
export type RefreshSettings = { enabled: boolean; intervalMinutes: RefreshIntervalMinutes }
export const DEFAULT_REFRESH_SETTINGS: RefreshSettings = { enabled: true, intervalMinutes: 1 }
export type UpdateStatus = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error' | 'unsupported'
export const UPDATE_INTERVAL_HOURS = [1, 6, 12, 24] as const
export type UpdateIntervalHours = typeof UPDATE_INTERVAL_HOURS[number]
export type UpdateSettings = { enabled: boolean; checkOnStartup: boolean; intervalHours: UpdateIntervalHours }
export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { enabled: true, checkOnStartup: true, intervalHours: 6 }
export type UpdateState = { status: UpdateStatus; version: string | null; progress: number | null; message: string | null; canInstall: boolean; settings: UpdateSettings; lastCheckedAt: string | null; nextCheckAt: string | null }
export type DiagnosticsPathProbe = { path: string; exists: boolean; kind: 'directory' | 'file' | 'other' | 'missing'; files: number | null; jsonlFiles: number | null; topLevelDirectories: string[]; truncated: boolean; error: string | null }
/** One folder a multi-root source reads; counts only. */
export type DiagnosticsSourceLocation = { label: string; path: string; exists: boolean; transcripts: number; unreadable: number; sessionFolders: number | null; transcriptFolders: number | null }
/** A provider-specific fact for problem reports: counts, versions, or field numbers, never content or paths. */
export type DiagnosticsDetail = { label: string; value: string }
/** Sums of the stored usage of one source, to set beside the token totals a provider finds in its files. */
export type DiagnosticsStoredUsage = {
  tokens: { input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number; total: number }
  supplementalEvents: number
  /** Events per parser version; rows from an earlier version show an unfinished migration or rebuild. */
  eventsByParser: Record<string, number>
  /** The most frequent models with their event counts. */
  eventsByModel: Record<string, number>
  /** Files with an import cursor, to set beside the matching-file count. */
  trackedFiles: number
}
export type DiagnosticsSource = {
  sourceId: string
  label: string
  status: SourceStatus
  storedParserVersion: string | null
  currentParserVersion: string
  lastSuccessfulScan: string | null
  root: string
  rootExists: boolean
  matchingFiles: number | null
  fileListingError: string | null
  relatedFiles: Array<{ label: string; path: string; kind: DiagnosticsPathProbe['kind'] }>
  locations: DiagnosticsSourceLocation[]
  details: DiagnosticsDetail[]
  events: number
  includedEvents: number
  firstEventAt: string | null
  lastEventAt: string | null
  stored: DiagnosticsStoredUsage
  recentRunWarnings: number
  envOverrides: Record<string, boolean>
}
export type DiagnosticsScanRun = { sourceId: string; startedAt: string; finishedAt: string | null; status: string; filesScanned: number; eventsImported: number; warningCount: number; warnings: string[] }
export type DiagnosticsReport = {
  generatedAt: string
  app: { version: string; build: 'appimage' | 'packaged' | 'development'; electron: string; chrome: string; node: string }
  system: { platform: string; release: string; arch: string; locale: string; timeZone: string; display: string; gpu: Record<string, string> }
  database: { schemaVersion: number | null; providerMigrations: string[] }
  sources: DiagnosticsSource[]
  alternativeLocations: Array<{ label: string } & DiagnosticsPathProbe>
  recentScanRuns: DiagnosticsScanRun[]
  errors: ErrorLogEntry[]
  settings: { hiddenSourceIds: string[]; excludedSourceIds: string[]; refresh: RefreshSettings; updates: UpdateSettings & { status: UpdateStatus } }
}
export type SaveReportResult = { ok: boolean; cancelled?: boolean; error?: string }
export interface TokenStatsApi {
  getDashboard(query?: DashboardQuery): Promise<Dashboard>
  getVersion(): Promise<string>
  scanAll(): Promise<ScanResult>
  notifyRendererReady(): Promise<void>
  getScanState(): Promise<ScanState>
  getRefreshSettings(): Promise<RefreshSettings>
  setRefreshSettings(settings: RefreshSettings): Promise<RefreshSettings>
  getSourceSettings(): Promise<SourceSettings>
  setSourceSettings(settings: SourceSettings): Promise<SourceSettings>
  resetDatabase(): Promise<ResetDatabaseResult>
  getUpdateState(): Promise<UpdateState>
  setUpdateSettings(settings: UpdateSettings): Promise<UpdateState>
  checkForUpdates(): Promise<UpdateState>
  downloadUpdate(): Promise<UpdateState>
  installUpdate(): Promise<UpdateState>
  getDiagnostics(): Promise<DiagnosticsReport>
  saveProblemReport(text: string): Promise<SaveReportResult>
  copyToClipboard(text: string): Promise<boolean>
  // Captures the TokenStats window and returns a small PNG data URL preview, or null when capture fails.
  captureWindow(): Promise<string | null>
  copyScreenshot(): Promise<boolean>
  saveScreenshot(): Promise<SaveReportResult>
  discardScreenshot(): Promise<void>
  onScanState(listener: (state: ScanState) => void): () => void
  onScanComplete(listener: (result: ScanResult) => void): () => void
  // Fires while a scan runs whenever it has committed new usage.
  onDataChanged(listener: () => void): () => void
  onUpdateState(listener: (state: UpdateState) => void): () => void
}
