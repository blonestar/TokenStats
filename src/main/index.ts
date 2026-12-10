import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron'
import { writeFile } from 'node:fs/promises'
import { arch, release } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_REFRESH_SETTINGS, DEFAULT_SOURCE_SETTINGS, DEFAULT_UPDATE_SETTINGS, IDLE_SCAN_STATE, type CostEstimate, type RefreshSettings, type DiagnosticsReport, type ResetDatabaseResult, type SaveReportResult, type ScanReason, type ScanResult, type ScanState, type SourceSettings, type UpdateState } from '../shared/contracts'
import { TokenDatabase, type TraySummary } from './database'
import { backupAndClearDatabase } from './database-reset'
import { collectDiagnostics } from './diagnostics/collect'
import { ErrorLog, errorLabel, summarizeError } from './error-log'
import { isAllowedExternalUrl } from './external-links'
import { syncAppImageDesktopEntry } from './appimage-launcher'
import { currentSources, providerMigrations, sourceDefinitions } from './providers/registry'
import { scanInWorker } from './scan-runner'
import { loadRefreshSettings, parseRefreshSettings, saveRefreshSettings } from './refresh-settings'
import { RefreshScheduler } from './refresh-scheduler'
import { loadSourceSettings, parseSourceSettings, saveSourceSettings } from './source-settings'
import { loadUpdateSettings, parseUpdateSettings, saveUpdateSettings } from './update-settings'
import { createUpdateController, initialUpdateState, isLinuxAppImageUpdateSupported, type UpdateController } from './updater'
export { sourceRoot } from './providers/discovery'
export { currentSources, scanAllSources } from './scan'
const MAX_REPORT_BYTES = 1024 * 1024
const SCAN_PROGRESS_INTERVAL_MS = 1500
const SCREENSHOT_PREVIEW_WIDTH = 640
const SCREENSHOT_MAX_HEIGHT = 8000
let screenshot: Electron.NativeImage | undefined

let database: TokenDatabase | undefined
let errorLog: ErrorLog | undefined
let databaseFile: string | undefined
let scanRunning = false
let resetRunning = false
let mainWindow: BrowserWindow | undefined
let tray: Tray | undefined
let updateController: UpdateController | undefined
let updateSettings = DEFAULT_UPDATE_SETTINGS
let refreshScheduler: RefreshScheduler | undefined
let refreshSettings: RefreshSettings = DEFAULT_REFRESH_SETTINGS
let sourceSettings: SourceSettings = DEFAULT_SOURCE_SETTINGS
let scanState: ScanState = IDLE_SCAN_STATE
let startupScanStarted = false
let isQuitting = false
const MIN_ZOOM_FACTOR = 0.8
const MAX_ZOOM_FACTOR = 1.5
const ZOOM_STEP = 0.1
type ZoomShortcutInput = { type: string; key: string; code: string; control: boolean; meta: boolean; alt: boolean }
type ZoomAction = 'in' | 'out' | 'reset'

export function zoomShortcutAction(input: ZoomShortcutInput): ZoomAction | undefined {
  if (input.type !== 'keyDown' || (!input.control && !input.meta) || input.alt) return undefined
  if (input.key === '+' || input.key === '=' || input.key === 'Add' || input.code === 'NumpadAdd') return 'in'
  if (input.key === '-' || input.key === 'Subtract' || input.code === 'NumpadSubtract') return 'out'
  if (input.key === '0' || input.code === 'Digit0' || input.code === 'Numpad0') return 'reset'
  return undefined
}

export function nextZoomFactor(action: ZoomAction, current: number): number {
  if (action === 'reset') return 1
  const change = action === 'in' ? ZOOM_STEP : -ZOOM_STEP
  return Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, Math.round((current + change) * 100) / 100))
}

function showWindow(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  updateTrayMenu()
}

function hideWindow(): void {
  mainWindow?.hide()
  updateTrayMenu()
}

function quitApplication(): void {
  if (isQuitting) return
  isQuitting = true
  refreshScheduler?.stop()
  tray?.destroy()
  tray = undefined
  app.quit()
}

function updateMenuItem(state: UpdateState): { label: string; enabled?: boolean; click?: () => void } | undefined {
  if (state.status === 'available') return { label: `Update available — v${state.version ?? 'new version'}`, click: () => { void updateController?.downloadUpdate() } }
  if (state.status === 'downloading') return { label: `Downloading update${state.progress === null ? '…' : `… ${state.progress}%`}`, enabled: false }
  if (state.status === 'downloaded') return { label: state.canInstall ? `Install update and restart${state.version ? ` · v${state.version}` : ''}` : 'Waiting to install…', enabled: state.canInstall, click: () => { updateController?.installUpdate() } }
  if (state.status === 'installing') return { label: 'Installing update…', enabled: false }
  if (state.status === 'error') return { label: 'Update check unavailable — Check again', click: () => { void updateController?.checkForUpdates() } }
  return undefined
}

function publishUpdateState(state: UpdateState): void {
  updateTrayMenu()
  mainWindow?.webContents.send('tokenstats:updateState', state)
}

function publishScanState(nextState: ScanState): void {
  scanState = { ...nextState }
  mainWindow?.webContents.send('tokenstats:scanState', scanState)
}

// The worker commits each scanned file, so the dashboard can show imported usage before the whole scan finishes.
function watchScanProgress(): () => void {
  let version = database?.dataVersion()
  const timer = setInterval(() => {
    const next = database?.dataVersion()
    if (next === version) return
    version = next
    mainWindow?.webContents.send('tokenstats:dataChanged')
  }, SCAN_PROGRESS_INTERVAL_MS)
  return () => clearInterval(timer)
}

function publishScanComplete(result: ScanResult): void {
  for (const source of result.sources) if (source.failure) errorLog?.record('scan', source.failure, source.sourceId)
  mainWindow?.webContents.send('tokenstats:scanComplete', result)
  updateTrayTooltip()
}

function syncAppImageLauncher(appImagePath: string | undefined, onlyIfMissing = false): void {
  if (!appImagePath) return
  syncAppImageDesktopEntry({ appImagePath, home: app.getPath('home'), xdgDataHome: process.env.XDG_DATA_HOME, onlyIfMissing })
}

function formatTokens(value: number): string {
  return value.toLocaleString('en-US')
}

function formatUsd(value: number): string {
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function costSuffix(estimate: CostEstimate): string {
  return estimate.amountUsd === null ? '' : ` · est. ${formatUsd(estimate.amountUsd)}`
}

function trayTooltipText(summary: TraySummary | undefined): string {
  if (!summary || summary.eventCount === 0) return 'TokenStats'
  return [
    'TokenStats',
    `Today: ${formatTokens(summary.todayTokens)} tokens${costSuffix(summary.todayCost)}`,
    `This month: ${formatTokens(summary.monthTokens)} tokens${costSuffix(summary.monthCost)}`
  ].join('\n')
}

function updateTrayTooltip(): void {
  if (!tray) return
  let summary: TraySummary | undefined
  try {
    summary = database?.traySummary(new Date(), sourceSettings)
  } catch {
    summary = undefined
  }
  tray.setToolTip(trayTooltipText(summary))
}

function updateTrayMenu(): void {
  if (!tray) return
  const visible = Boolean(mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized())
  const update = updateMenuItem(updateController?.getState() ?? initialUpdateState)
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: visible ? 'Hide window' : 'Show window',
      click: () => { if (visible) hideWindow(); else showWindow() }
    },
    ...(update ? [{ type: 'separator' as const }, update] : []),
    { type: 'separator' },
    { label: 'Exit TokenStats', click: quitApplication }
  ]))
}

function createTray(): void {
  if (tray) return
  tray = new Tray(nativeImage.createFromPath(join(app.getAppPath(), 'assets/icons/64x64.png')))
  updateTrayTooltip()
  tray.on('click', showWindow)
  tray.on('right-click', updateTrayMenu)
  updateTrayMenu()
}

function createWindow(): void {
  if (mainWindow) {
    showWindow()
    return
  }

  const window = new BrowserWindow({
    width: 1120,
    height: 690,
    minWidth: 900,
    minHeight: 560,
    icon: join(app.getAppPath(), 'assets/icons/64x64.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow = window

  window.on('close', (event) => {
    if (isQuitting || updateController?.getState().status === 'installing') return
    event.preventDefault()
    hideWindow()
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = undefined
    updateTrayMenu()
  })
  window.on('show', updateTrayMenu)
  window.on('hide', updateTrayMenu)
  window.on('minimize', updateTrayMenu)
  window.on('restore', updateTrayMenu)
  updateTrayMenu()

  window.setMenuBarVisibility(false)
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') errorLog?.record('renderer', summarizeError({ name: 'RenderProcessGone', code: details.reason }, details.exitCode))
  })
  window.webContents.on('before-input-event', (event, input) => {
    const action = zoomShortcutAction(input)
    if (!action) return
    event.preventDefault()
    window.webContents.setZoomFactor(nextZoomFactor(action, window.webContents.getZoomFactor()))
  })

  const rendererUrl = process.env.ELECTRON_RENDERER_URL
  if (rendererUrl) {
    void window.loadURL(rendererUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

async function runAllScan(reason: ScanReason = 'manual'): Promise<ScanResult> {
  if (!database || !databaseFile) {
    return {
      ok: false,
      filesScanned: 0,
      eventsImported: 0,
      warnings: 0, sources: [],
      error: 'Local database is not ready.'
    }
  }

  if (scanRunning) {
    return {
      ok: false,
      filesScanned: 0,
      eventsImported: 0,
      warnings: 0, sources: [],
      error: 'A scan is already running.'
    }
  }

  if (resetRunning) {
    return {
      ok: false,
      filesScanned: 0,
      eventsImported: 0,
      warnings: 0, sources: [],
      error: 'The database is being reset.'
    }
  }

  scanRunning = true
  publishScanState({ status: 'scanning', reason })
  updateController?.syncInstallability()
  const stopProgress = watchScanProgress()
  try {
    const result = await scanInWorker(databaseFile)
    publishScanComplete(result)
    return result
  } catch (error) {
    errorLog?.record('scan-worker', summarizeError(error))
    throw error
  } finally {
    stopProgress()
    scanRunning = false
    publishScanState(IDLE_SCAN_STATE)
    updateController?.syncInstallability()
  }
}

async function runBackgroundScan(reason: 'startup' | 'automatic'): Promise<void> {
  try {
    await runAllScan(reason)
  } catch (error) {
    publishScanComplete({ ok: false, filesScanned: 0, eventsImported: 0, warnings: 1, sources: [], error: backgroundScanFailure(error) })
  }
}

export function backgroundScanFailure(error: unknown): string {
  return `Background refresh failed (${errorLabel(error)}). Existing dashboard data was kept.`
}

function runScheduledScan(): void {
  if (isQuitting || scanRunning || resetRunning) return
  void runBackgroundScan('automatic')
}

function startStartupScan(): void {
  if (startupScanStarted || isQuitting || !database) return
  startupScanStarted = true
  void runBackgroundScan('startup').finally(() => { refreshScheduler?.start(refreshSettings) })
}

async function resetDatabase(): Promise<ResetDatabaseResult> {
  if (!database || !databaseFile) return { ok: false, error: 'Local database is not ready.' }
  const file = databaseFile
  if (scanRunning) return { ok: false, error: 'A scan is already running. Try again when it finishes.' }
  if (resetRunning) return { ok: false, error: 'The database is already being reset.' }

  resetRunning = true
  publishScanState({ status: 'scanning', reason: 'reset' })
  updateController?.syncInstallability()
  try {
    const confirmation = await dialog.showMessageBox({
      type: 'warning',
      title: 'Reset local database?',
      message: 'Reset imported TokenStats data and re-import from local source logs?',
      detail: 'A verified SQLite backup will be retained first. Source files are not changed. This cannot be undone from the app.',
      buttons: ['Cancel', 'Reset and re-import'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (confirmation.response !== 1) return { ok: false, cancelled: true }
    const reset = await backupAndClearDatabase(database, { userData: app.getPath('userData'), appVersion: app.getVersion() })
    if (!reset.ok) return reset
    try {
      const reimport = await scanInWorker(file)
      publishScanComplete(reimport)
      return { ...reset, ok: reimport.ok, reimport, ...(reimport.ok ? {} : { error: 'Database reset succeeded, but re-import reported an error.' }) }
    } catch (error) {
      errorLog?.record('scan-worker', summarizeError(error))
      const reimport: ScanResult = { ok: false, filesScanned: 0, eventsImported: 0, warnings: 1, sources: [], error: `Re-import failed (${errorLabel(error)}) before a source result was recorded.` }
      return { ...reset, ok: false, reimport, error: `Database reset succeeded, but re-import failed. Verified backup ${reset.backupName ?? 'was'} retained.` }
    }
  } catch (error) {
    errorLog?.record('reset', summarizeError(error))
    return { ok: false, error: 'The database could not be reset. Existing data was kept.' }
  } finally {
    resetRunning = false
    publishScanState(IDLE_SCAN_STATE)
    updateController?.syncInstallability()
  }
}

function diagnostics(): DiagnosticsReport {
  if (!database) throw new Error('Local database is not ready.')
  return collectDiagnostics({
    now: new Date(),
    app: { version: app.getVersion(), build: process.env.APPIMAGE ? 'appimage' : app.isPackaged ? 'packaged' : 'development', electron: process.versions.electron ?? 'unknown', chrome: process.versions.chrome ?? 'unknown', node: process.versions.node },
    system: { platform: process.platform, release: release(), arch: arch(), locale: app.getLocale(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'unknown', display: displaySession(), gpu: { ...app.getGPUFeatureStatus() } },
    home: app.getPath('home'),
    env: process.env,
    sources: currentSources(app.getPath('home'), process.env),
    snapshot: database.diagnosticsSnapshot(),
    sourceSettings,
    refreshSettings,
    updateSettings,
    updateStatus: (updateController?.getState() ?? initialUpdateState).status,
    errors: errorLog?.entries() ?? []
  })
}

// Electron's clipboard works without window focus, unlike navigator.clipboard in the renderer.
function copyToClipboard(text: unknown): boolean {
  if (typeof text !== 'string' || text.length === 0 || Buffer.byteLength(text) > MAX_REPORT_BYTES) return false
  clipboard.writeText(text)
  return true
}

// Only the session kind (wayland, x11, …) on Linux; display names and sockets are not reported.
function displaySession(): string {
  if (process.platform !== 'linux') return 'native'
  const kind = process.env.XDG_SESSION_TYPE
  return kind && /^[a-z0-9-]{1,20}$/.test(kind) ? kind : process.env.WAYLAND_DISPLAY ? 'wayland' : process.env.DISPLAY ? 'x11' : 'unknown'
}

async function saveWithDialog(title: string, fileName: string, filters: Electron.FileFilter[], data: string | Buffer): Promise<SaveReportResult> {
  const options = { title, defaultPath: join(app.getPath('downloads'), fileName), filters }
  try {
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { ok: false, cancelled: true }
    await writeFile(result.filePath, data)
    return { ok: true }
  } catch {
    return { ok: false, error: 'The file could not be saved.' }
  }
}

const reportDate = (): string => new Date().toISOString().slice(0, 10)

async function saveProblemReport(text: unknown): Promise<SaveReportResult> {
  if (typeof text !== 'string' || text.length === 0 || Buffer.byteLength(text) > MAX_REPORT_BYTES) return { ok: false, error: 'The report could not be saved.' }
  return saveWithDialog('Save problem report', `tokenstats-report-${reportDate()}.md`, [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }], text)
}

// The full-size screenshot stays in the main process; the renderer only receives a small preview.
// Captures the whole scrollable page, not only the visible part, through the
// Chrome DevTools protocol; falls back to the visible part when the debugger
// is unavailable (for example while DevTools is attached).
async function captureFullPage(contents: Electron.WebContents): Promise<Electron.NativeImage> {
  const debuggerApi = contents.debugger
  const attached = debuggerApi.isAttached()
  try {
    if (!attached) debuggerApi.attach('1.3')
    const metrics = await debuggerApi.sendCommand('Page.getLayoutMetrics') as { cssContentSize: { width: number; height: number } }
    const width = Math.ceil(metrics.cssContentSize.width)
    const height = Math.min(Math.ceil(metrics.cssContentSize.height), SCREENSHOT_MAX_HEIGHT)
    const shot = await debuggerApi.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } }) as { data: string }
    const image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'))
    if (!image.isEmpty()) return image
  } catch {
    // Fall back to the visible part below.
  } finally {
    if (!attached && debuggerApi.isAttached()) debuggerApi.detach()
  }
  return contents.capturePage()
}

async function captureWindow(): Promise<string | null> {
  if (!mainWindow) return null
  try {
    const image = await captureFullPage(mainWindow.webContents)
    if (image.isEmpty()) return null
    screenshot = image
    return image.resize({ width: Math.min(SCREENSHOT_PREVIEW_WIDTH, image.getSize().width) }).toDataURL()
  } catch {
    return null
  }
}

function copyScreenshot(): boolean {
  if (!screenshot) return false
  clipboard.writeImage(screenshot)
  return true
}

function saveScreenshot(): Promise<SaveReportResult> {
  if (!screenshot) return Promise.resolve({ ok: false, error: 'Take a screenshot first.' })
  return saveWithDialog('Save screenshot', `tokenstats-screenshot-${reportDate()}.png`, [{ name: 'PNG image', extensions: ['png'] }], screenshot.toPNG())
}

// The monitor observes uncaught exceptions without replacing Electron's default handling.
process.on('uncaughtExceptionMonitor', (error) => { errorLog?.record('main', summarizeError(error)) })
process.on('unhandledRejection', (reason) => { errorLog?.record('main', summarizeError(reason)) })

// A second process would scan into the same SQLite database and add a second tray icon, so it hands off to the running one.
const hasInstanceLock = app.requestSingleInstanceLock()
if (!hasInstanceLock) app.quit()
else app.on('second-instance', () => { if (app.isReady()) createWindow() })

if (hasInstanceLock) app.whenReady().then(() => {
  const userDataPath = app.getPath('userData')
  errorLog = new ErrorLog(join(userDataPath, 'error-log.json'))
  // GPU process failures (for example a Mesa driver the sandbox cannot load) leave the window blank or unaccelerated.
  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU' && details.reason !== 'clean-exit') errorLog?.record('gpu', summarizeError({ name: 'GpuProcessGone', code: details.reason }, details.exitCode))
  })
  // Startup only repairs a launcher whose AppImage is gone; the updater's rename event always updates it.
  syncAppImageLauncher(process.env.APPIMAGE, true)
  updateSettings = loadUpdateSettings(userDataPath)
  refreshSettings = loadRefreshSettings(userDataPath)
  const knownSourceIds = sourceDefinitions.map((source) => source.sourceId)
  sourceSettings = loadSourceSettings(userDataPath, knownSourceIds, sourceDefinitions.filter((source) => source.offByDefault).map((source) => source.sourceId))
  scanState = { status: 'scanning', reason: 'startup' }
  databaseFile = join(userDataPath, 'tokenstats.sqlite')
  database = new TokenDatabase(
    databaseFile,
    sourceDefinitions,
    providerMigrations
  )

  ipcMain.handle('tokenstats:getDashboard', (_event, period: unknown) => database?.dashboard(period, new Date(), sourceSettings))
  ipcMain.handle('tokenstats:getVersion', () => app.getVersion())
  ipcMain.handle('tokenstats:scanAll', () => runAllScan('manual'))
  ipcMain.handle('tokenstats:rendererReady', startStartupScan)
  ipcMain.handle('tokenstats:getScanState', () => ({ ...scanState }))
  ipcMain.handle('tokenstats:getRefreshSettings', () => ({ ...refreshSettings }))
  ipcMain.handle('tokenstats:setRefreshSettings', (_event, value: unknown) => {
    const nextSettings = parseRefreshSettings(value)
    if (!nextSettings) return { ...refreshSettings }
    saveRefreshSettings(userDataPath, nextSettings)
    refreshSettings = nextSettings
    if (startupScanStarted) refreshScheduler?.setSettings(nextSettings)
    return { ...refreshSettings }
  })
  ipcMain.handle('tokenstats:getSourceSettings', () => structuredClone(sourceSettings))
  ipcMain.handle('tokenstats:setSourceSettings', (_event, value: unknown) => {
    const nextSettings = parseSourceSettings(value, knownSourceIds)
    if (!nextSettings) return structuredClone(sourceSettings)
    saveSourceSettings(userDataPath, nextSettings, knownSourceIds)
    sourceSettings = nextSettings
    updateTrayTooltip()
    return structuredClone(sourceSettings)
  })
  ipcMain.handle('tokenstats:resetDatabase', resetDatabase)
  ipcMain.handle('tokenstats:getUpdateState', () => updateController?.getState() ?? initialUpdateState)
  ipcMain.handle('tokenstats:setUpdateSettings', (_event, value: unknown) => {
    const nextSettings = parseUpdateSettings(value)
    if (!nextSettings) return updateController?.getState() ?? initialUpdateState
    saveUpdateSettings(userDataPath, nextSettings)
    updateSettings = nextSettings
    updateController?.setSettings(nextSettings)
    return updateController?.getState() ?? { ...initialUpdateState, settings: nextSettings }
  })
  ipcMain.handle('tokenstats:checkForUpdates', () => updateController?.checkForUpdates() ?? initialUpdateState)
  ipcMain.handle('tokenstats:downloadUpdate', () => updateController?.downloadUpdate() ?? initialUpdateState)
  ipcMain.handle('tokenstats:getDiagnostics', diagnostics)
  ipcMain.handle('tokenstats:saveProblemReport', (_event, text: unknown) => saveProblemReport(text))
  ipcMain.handle('tokenstats:copyToClipboard', (_event, text: unknown) => copyToClipboard(text))
  ipcMain.handle('tokenstats:captureWindow', captureWindow)
  ipcMain.handle('tokenstats:copyScreenshot', copyScreenshot)
  ipcMain.handle('tokenstats:saveScreenshot', saveScreenshot)
  ipcMain.handle('tokenstats:discardScreenshot', () => { screenshot = undefined })
  ipcMain.handle('tokenstats:installUpdate', () => updateController?.installUpdate() ?? initialUpdateState)

  updateController = createUpdateController({
    enabled: isLinuxAppImageUpdateSupported({ platform: process.platform, isPackaged: app.isPackaged, appImagePath: process.env.APPIMAGE }),
    settings: updateSettings,
    onStateChange: publishUpdateState,
    canInstall: () => !scanRunning && !resetRunning,
    onAppImagePathChange: (appImagePath) => syncAppImageLauncher(appImagePath),
    // The updater starts the new AppImage before this process exits, so the new process must be able to take the lock.
    onInstallStart: () => app.releaseSingleInstanceLock(),
    onInstallFailed: () => { app.requestSingleInstanceLock() }
  })
  refreshScheduler = new RefreshScheduler(runScheduledScan)
  createTray()
  createWindow()
  updateTrayMenu()
  updateController.start()

  app.on('activate', () => {
    if (mainWindow) showWindow()
    else createWindow()
  })
})

app.on('window-all-closed', () => {
  // Closing the window is handled by the BrowserWindow close listener; the tray remains the app's exit surface.
})

app.on('before-quit', () => {
  isQuitting = true
  refreshScheduler?.stop()
  updateController?.stop()
  tray?.destroy()
  tray = undefined
  database?.close()
})
