import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Listener = (...args: any[]) => void

const mocks = vi.hoisted(() => {
  let beforeQuit: (() => void) | undefined
  let secondInstance: (() => void) | undefined
  const handlers = new Map<string, (...args: never[]) => unknown>()

  const app = {
    requestSingleInstanceLock: vi.fn(() => true),
    releaseSingleInstanceLock: vi.fn(),
    isReady: vi.fn(() => true),
    whenReady: vi.fn(() => Promise.resolve()),
    isPackaged: true,
    getAppPath: vi.fn(() => process.cwd()),
    getPath: vi.fn(() => process.cwd()),
    getVersion: vi.fn(() => 'test-version'),
    on: vi.fn((event: string, callback: Listener) => {
      if (event === 'before-quit') beforeQuit = callback
      if (event === 'second-instance') secondInstance = callback
    }),
    quit: vi.fn(() => {
      const callback = beforeQuit
      beforeQuit = undefined
      callback?.()
    })
  }

  class FakeBrowserWindow {
    static instances: FakeBrowserWindow[] = []
    private readonly listeners = new Map<string, Listener>()
    private visible = true
    private minimized = false
    closed = false
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      getZoomFactor: vi.fn(() => 1),
      setZoomFactor: vi.fn(),
      loadURL: vi.fn(),
      loadFile: vi.fn(),
      send: vi.fn()
    }
    setMenuBarVisibility = vi.fn()
    loadURL = vi.fn()
    loadFile = vi.fn()

    constructor() {
      FakeBrowserWindow.instances.push(this)
    }

    on(event: string, callback: Listener): this {
      this.listeners.set(event, callback)
      return this
    }

    isVisible(): boolean { return this.visible }
    isMinimized(): boolean { return this.minimized }
    show(): void { this.visible = true; this.emit('show') }
    hide(): void { this.visible = false; this.emit('hide') }
    focus(): void {}
    restore(): void { this.minimized = false; this.emit('restore') }

    close(): void {
      let prevented = false
      this.emit('close', { preventDefault: () => { prevented = true } })
      if (!prevented) {
        this.closed = true
        this.emit('closed')
      }
    }

    private emit(event: string, ...args: unknown[]): void {
      this.listeners.get(event)?.(...args)
    }
  }

  class FakeTray {
    static instances: FakeTray[] = []
    private readonly listeners = new Map<string, Listener>()
    contextMenu: { template: Array<Record<string, unknown>> } | undefined
    destroyed = false

    constructor(public readonly image: unknown) {
      FakeTray.instances.push(this)
    }

    setToolTip = vi.fn()
    setContextMenu = vi.fn((menu: { template: Array<Record<string, unknown>> }) => { this.contextMenu = menu })
    on(event: string, callback: Listener): this {
      this.listeners.set(event, callback)
      return this
    }
    destroy(): void { this.destroyed = true }
  }

  const Menu = {
    buildFromTemplate: vi.fn((template: Array<Record<string, unknown>>) => ({ template }))
  }
  const nativeImage = { createFromPath: vi.fn((path: string) => ({ path })) }
  const dialog = { showMessageBox: vi.fn() }
  const ipcMain = { handle: vi.fn((channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler)) }
  const updateListeners = new Map<string, (...args: unknown[]) => void>()
  const autoUpdater = { autoDownload: true, autoInstallOnAppQuit: true, on: vi.fn((event: string, listener: (...args: unknown[]) => void) => { updateListeners.set(event, listener); return autoUpdater }), checkForUpdates: vi.fn(async () => undefined), downloadUpdate: vi.fn(async () => undefined), quitAndInstall: vi.fn(), emit: (event: string, ...args: unknown[]) => updateListeners.get(event)?.(...args) }

  return { app, beforeQuit: () => beforeQuit?.(), secondInstance: () => secondInstance?.(), BrowserWindow: FakeBrowserWindow, Tray: FakeTray, Menu, nativeImage, dialog, ipcMain, autoUpdater, handlers }
})

vi.mock('../src/main/scan-runner', () => import('./support/in-process-scan'))
vi.mock('electron', () => ({
  app: mocks.app,
  BrowserWindow: mocks.BrowserWindow,
  Tray: mocks.Tray,
  Menu: mocks.Menu,
  nativeImage: mocks.nativeImage,
  dialog: mocks.dialog,
  ipcMain: mocks.ipcMain,
  shell: { openExternal: vi.fn() }
}))
vi.mock('electron-updater', () => ({ autoUpdater: mocks.autoUpdater }))

describe('window and tray lifecycle', () => {
  let directory: string
  let window: InstanceType<typeof mocks.BrowserWindow>
  let tray: InstanceType<typeof mocks.Tray>
  const isLinux = process.platform === 'linux'
  const originalEnvironment = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, XDG_DATA_HOME: process.env.XDG_DATA_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, COPILOT_HOME: process.env.COPILOT_HOME, COPILOT_OTEL_FILE_EXPORTER_PATH: process.env.COPILOT_OTEL_FILE_EXPORTER_PATH }
  const originalAppImage = process.env.APPIMAGE

  const menuLabels = (): string[] => tray.contextMenu?.template
    .filter((item) => typeof item.label === 'string')
    .map((item) => item.label as string) ?? []

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'tokenstats-window-tray-'))
    process.env.HOME = directory
    if (process.platform === 'win32') process.env.USERPROFILE = directory
    process.env.XDG_DATA_HOME = join(directory, '.local', 'share')
    process.env.CLAUDE_CONFIG_DIR = join(directory, '.claude')
    process.env.CLAUDE_USER_DATA_DIR = join(directory, 'claude-desktop')
    process.env.COPILOT_HOME = join(directory, '.copilot')
    process.env.COPILOT_OTEL_FILE_EXPORTER_PATH = join(directory, 'copilot-otel.jsonl')
    if (isLinux) {
      const appImagePath = join(directory, 'TokenStats.AppImage')
      writeFileSync(appImagePath, 'test appimage')
      chmodSync(appImagePath, 0o755)
      const dataHome = process.env.XDG_DATA_HOME as string
      const applications = join(dataHome, 'applications')
      mkdirSync(applications, { recursive: true })
      writeFileSync(join(applications, 'local.tokenstats.app.desktop'), '[Desktop Entry]\nName=TokenStats\nExec=/tmp/TokenStats-0.1.3-linux-x86_64.AppImage %U\n')
      process.env.APPIMAGE = appImagePath
    } else {
      delete process.env.APPIMAGE
    }
    mocks.app.getPath.mockReturnValue(directory)
    const { TokenDatabase } = await import('../src/main/database')
    vi.spyOn(TokenDatabase.prototype, 'close')
    await import('../src/main/index')
    await new Promise<void>((resolve) => setImmediate(resolve))
    window = mocks.BrowserWindow.instances[0]
    tray = mocks.Tray.instances[0]
  })

  afterAll(() => {
    mocks.app.quit()
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (originalAppImage === undefined) delete process.env.APPIMAGE
    else process.env.APPIMAGE = originalAppImage
    rmSync(directory, { recursive: true, force: true })
  })

  it('starts the tray tooltip with the app name before usage is imported', () => {
    expect(tray.setToolTip).toHaveBeenLastCalledWith('TokenStats')
  })

  it.skipIf(!isLinux)('keeps the user desktop launcher on the current AppImage path', () => {
    const desktopPath = join(process.env.XDG_DATA_HOME as string, 'applications', 'local.tokenstats.app.desktop')
    expect(readFileSync(desktopPath, 'utf8')).toContain(`Exec="${join(directory, 'TokenStats.AppImage')}" %U`)
  })

  it('hides the window on close and updates the tray action', () => {
    expect(menuLabels()).toEqual(['Hide window', 'Exit TokenStats'])

    window.close()

    expect(window.isVisible()).toBe(false)
    expect(mocks.app.quit).not.toHaveBeenCalled()
    expect(menuLabels()).toEqual(['Show window', 'Exit TokenStats'])
  })

  it('takes the single-instance lock and shows the hidden window when a second copy starts', () => {
    expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledTimes(1)
    window.hide()
    expect(window.isVisible()).toBe(false)

    mocks.secondInstance()

    expect(window.isVisible()).toBe(true)
    expect(mocks.BrowserWindow.instances).toHaveLength(1)
    expect(menuLabels()).toEqual(['Hide window', 'Exit TokenStats'])
    window.hide()
  })

  it('shows the window through the tray action', () => {
    const showItem = tray.contextMenu?.template[0]
    expect(showItem?.label).toBe('Show window')

    ;(showItem?.click as (() => void))()

    expect(window.isVisible()).toBe(true)
    expect(menuLabels()).toEqual(['Hide window', 'Exit TokenStats'])
  })

  it.skipIf(!isLinux)('changes the tray action from download to install and restart', async () => {
    mocks.autoUpdater.emit('update-available', { version: '0.1.1' })
    expect(menuLabels()).toContain('Update available — v0.1.1')

    const downloadItem = tray.contextMenu?.template.find((item) => item.label === 'Update available — v0.1.1')
    ;(downloadItem?.click as (() => void))()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(mocks.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1)

    mocks.autoUpdater.emit('update-downloaded', { version: '0.1.1' })
    expect(menuLabels()).toContain('Install update and restart · v0.1.1')
    const installItem = tray.contextMenu?.template.find((item) => item.label === 'Install update and restart · v0.1.1')
    mocks.autoUpdater.quitAndInstall.mockImplementationOnce(() => { window.close() })
    ;(installItem?.click as (() => void))()
    expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true)
    expect(window.closed).toBe(true)

    mocks.autoUpdater.emit('update-not-available')
    expect(menuLabels()).toEqual(['Show window', 'Exit TokenStats'])
  })

  it('updates the tray tooltip with token totals and estimated cost after a scan', async () => {
    const { TokenDatabase } = await import('../src/main/database')
    const db = new TokenDatabase(join(directory, 'tokenstats.sqlite'))
    const now = new Date().toISOString()
    const insert = db.db.prepare(`INSERT INTO usage_events (event_id,source_id,session_id,occurred_at,input_tokens,output_tokens,cached_input_tokens,cache_write_input_tokens,reasoning_output_tokens,total_tokens,relative_file,byte_offset,parser_version,inserted_at,model,included) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`)
    insert.run('tray-stats-priced', 'copilot-current-user', 'tray-stats-priced-session', now, 1000000, 500000, 0, 0, 0, 1500000, 'tray-stats.jsonl', 0, 'copilot-events-v1', now, 'gpt-5-mini')
    insert.run('tray-stats-unpriced', 'copilot-current-user', 'tray-stats-unpriced-session', now, 1000000, 500000, 0, 0, 0, 1500000, 'tray-stats.jsonl', 0, 'copilot-events-v1', now, 'unknown-model-x')
    db.close()

    const scanAll = mocks.handlers.get('tokenstats:scanAll')
    expect(scanAll).toBeTypeOf('function')
    await (scanAll as () => Promise<unknown>)()
    ;(TokenDatabase.prototype.close as unknown as { mockClear: () => void }).mockClear()

    expect(tray.setToolTip).toHaveBeenLastCalledWith('TokenStats\nToday: 3,000,000 tokens · est. $1.25\nThis month: 3,000,000 tokens · est. $1.25')
  })

  it('persists source settings and applies them to the dashboard and tray tooltip', async () => {
    const setSourceSettings = mocks.handlers.get('tokenstats:setSourceSettings') as unknown as (event: unknown, value: unknown) => unknown
    const getSourceSettings = mocks.handlers.get('tokenstats:getSourceSettings') as unknown as () => unknown
    const getDashboard = mocks.handlers.get('tokenstats:getDashboard') as unknown as (event: unknown, period: unknown) => { totals: { totalTokens: number }; sources: Array<{ sourceId: string; visible: boolean; included: boolean }> }

    const experimentalOff = { hiddenSourceIds: ['antigravity-current-user'], excludedSourceIds: ['antigravity-current-user'] }
    expect(getSourceSettings()).toEqual(experimentalOff)
    expect(getDashboard(undefined, 'today').sources.find((source) => source.sourceId === 'antigravity-current-user')).toMatchObject({ visible: false, included: false })
    expect(setSourceSettings(undefined, { hiddenSourceIds: 'copilot-current-user' })).toEqual(experimentalOff)
    expect(setSourceSettings(undefined, { hiddenSourceIds: [], excludedSourceIds: ['copilot-current-user', 'not-a-source'] })).toEqual({ hiddenSourceIds: [], excludedSourceIds: ['copilot-current-user'] })
    expect(getSourceSettings()).toEqual({ hiddenSourceIds: [], excludedSourceIds: ['copilot-current-user'] })
    expect(JSON.parse(readFileSync(join(directory, 'source-settings.json'), 'utf8'))).toEqual({ hiddenSourceIds: [], excludedSourceIds: ['copilot-current-user'], seenSourceIds: ['codex-current-user', 'claude-current-user', 'copilot-current-user', 'antigravity-current-user'] })
    const dashboard = getDashboard(undefined, 'today')
    expect(dashboard.totals.totalTokens).toBe(0)
    expect(dashboard.sources.find((source) => source.sourceId === 'copilot-current-user')).toMatchObject({ visible: true, included: false })
    expect(tray.setToolTip).toHaveBeenLastCalledWith('TokenStats')

    setSourceSettings(undefined, { hiddenSourceIds: [], excludedSourceIds: [] })
    expect(getDashboard(undefined, 'today').totals.totalTokens).toBe(3000000)
    expect(tray.setToolTip).toHaveBeenLastCalledWith('TokenStats\nToday: 3,000,000 tokens · est. $1.25\nThis month: 3,000,000 tokens · est. $1.25')
  })

  it('exits only through the explicit tray Exit action', async () => {
    const exitItem = tray.contextMenu?.template[2]
    expect(exitItem?.label).toBe('Exit TokenStats')

    ;(exitItem?.click as (() => void))()

    expect(mocks.app.quit).toHaveBeenCalledTimes(1)
    expect(tray.destroyed).toBe(true)
    const { TokenDatabase } = await import('../src/main/database')
    expect(TokenDatabase.prototype.close).toHaveBeenCalledTimes(1)
  })
})
