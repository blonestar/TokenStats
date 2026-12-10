import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DiagnosticsReport, SaveReportResult } from '../src/shared/contracts'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  const windows: Array<{ webContents: { setWindowOpenHandler: { mock: { calls: unknown[][] } } } }> = []
  let beforeQuit: (() => void) | undefined
  const app = {
    requestSingleInstanceLock: vi.fn(() => true),
    whenReady: vi.fn(() => Promise.resolve()),
    isPackaged: true,
    getPath: vi.fn(),
    getAppPath: vi.fn(() => process.cwd()),
    getVersion: vi.fn(() => '9.9.9-test'),
    getLocale: vi.fn(() => 'sr-Latn-RS'),
    getGPUFeatureStatus: vi.fn(() => ({ gpu_compositing: 'enabled' })),
    on: vi.fn((event: string, callback: () => void) => { if (event === 'before-quit') beforeQuit = callback }),
    quit: vi.fn()
  }
  const fakeCapture = {
    isEmpty: () => false,
    getSize: () => ({ width: 1200, height: 800 }),
    resize: vi.fn(() => ({ toDataURL: () => 'data:image/png;base64,PREVIEW' })),
    toPNG: () => Buffer.from('PNGBYTES')
  }
  const fakeDebugger = {
    attached: false,
    isAttached: vi.fn(() => fakeDebugger.attached),
    attach: vi.fn(() => { fakeDebugger.attached = true }),
    detach: vi.fn(() => { fakeDebugger.attached = false }),
    sendCommand: vi.fn(async (method: string, params?: { clip?: { height: number } }) => method === 'Page.getLayoutMetrics' ? { cssContentSize: { width: 1200, height: 20000 } } : { data: Buffer.from(`FULL:${params?.clip?.height}`).toString('base64') })
  }
  class FakeBrowserWindow {
    static getAllWindows = vi.fn(() => [])
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), getZoomFactor: vi.fn(() => 1), setZoomFactor: vi.fn(), loadURL: vi.fn(), loadFile: vi.fn(), send: vi.fn(), capturePage: vi.fn(async () => fakeCapture), debugger: fakeDebugger }
    constructor() { windows.push(this) }
    setMenuBarVisibility = vi.fn()
    on = vi.fn()
    isVisible = vi.fn(() => true)
    isMinimized = vi.fn(() => false)
    show = vi.fn()
    hide = vi.fn()
    focus = vi.fn()
    restore = vi.fn()
    loadURL = vi.fn()
    loadFile = vi.fn()
  }
  class FakeTray {
    setToolTip = vi.fn()
    setContextMenu = vi.fn()
    on = vi.fn()
    destroy = vi.fn()
  }
  const autoUpdater = { autoDownload: true, autoInstallOnAppQuit: true, on: vi.fn(() => autoUpdater), checkForUpdates: vi.fn(async () => undefined), downloadUpdate: vi.fn(async () => undefined), quitAndInstall: vi.fn() }
  return { app, windows, beforeQuit: () => beforeQuit?.(), dialog: { showMessageBox: vi.fn(), showSaveDialog: vi.fn() }, clipboard: { writeText: vi.fn(), writeImage: vi.fn() }, shell: { openExternal: vi.fn() }, handlers, ipcMain: { handle: vi.fn((channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler)) }, BrowserWindow: FakeBrowserWindow, Tray: FakeTray, Menu: { buildFromTemplate: vi.fn((template: unknown) => ({ template })) }, nativeImage: { createFromPath: vi.fn((path: string) => ({ path })), createFromBuffer: vi.fn((buffer: Buffer) => ({ ...fakeCapture, toPNG: () => buffer })) }, fakeDebugger, autoUpdater }
})

vi.mock('../src/main/scan-runner', () => import('./support/in-process-scan'))
vi.mock('electron', () => ({ app: mocks.app, BrowserWindow: mocks.BrowserWindow, Tray: mocks.Tray, Menu: mocks.Menu, nativeImage: mocks.nativeImage, clipboard: mocks.clipboard, dialog: mocks.dialog, ipcMain: mocks.ipcMain, shell: mocks.shell }))
vi.mock('electron-updater', () => ({ autoUpdater: mocks.autoUpdater }))

describe('main-process problem report IPC', () => {
  let directory: string
  const keys = ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'COPILOT_HOME', 'COPILOT_OTEL_FILE_EXPORTER_PATH', 'APPIMAGE'] as const
  const originalEnvironment = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  let getDiagnostics: () => DiagnosticsReport
  let save: (event: unknown, text: unknown) => Promise<SaveReportResult>

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'tokenstats-report-ipc-'))
    process.env.HOME = directory
    // os.homedir() reads USERPROFILE on Windows, and the scan discovers sources from it.
    process.env.USERPROFILE = directory
    delete process.env.CLAUDE_CONFIG_DIR
    delete process.env.COPILOT_HOME
    delete process.env.COPILOT_OTEL_FILE_EXPORTER_PATH
    delete process.env.APPIMAGE
    mkdirSync(join(directory, '.claude', 'projects', 'private-project'), { recursive: true })
    writeFileSync(join(directory, '.claude', 'projects', 'private-project', 'session.jsonl'), readFileSync(join(__dirname, 'fixtures', 'claude.jsonl')))
    mocks.app.getPath.mockReturnValue(directory)
    await import('../src/main/index')
    await new Promise<void>((resolve) => setImmediate(resolve))
    getDiagnostics = mocks.handlers.get('tokenstats:getDiagnostics') as typeof getDiagnostics
    save = mocks.handlers.get('tokenstats:saveProblemReport') as typeof save
    await (mocks.handlers.get('tokenstats:scanAll') as () => Promise<unknown>)()
  })

  afterAll(() => {
    mocks.beforeQuit()
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(directory, { recursive: true, force: true })
  })

  it('returns anonymized diagnostics for the registered sources', () => {
    const report = getDiagnostics()
    expect(report.app).toMatchObject({ version: '9.9.9-test', build: 'packaged', node: process.versions.node })
    expect(report.system).toMatchObject({ platform: process.platform, locale: 'sr-Latn-RS' })
    expect(report.sources.map((source) => source.sourceId)).toEqual(['codex-current-user', 'claude-current-user', 'copilot-current-user', 'antigravity-current-user'])
    expect(report.sources[1]).toMatchObject({ root: process.platform === 'win32' ? '%USERPROFILE%\\.claude\\projects' : '~/.claude/projects', rootExists: true, matchingFiles: 1, status: 'healthy' })
    expect(report.sources[1].events).toBeGreaterThan(0)
    const text = JSON.stringify(report)
    expect(text).not.toContain(directory)
    expect(text).not.toContain('private-project')
    expect(text).not.toContain('SENTINEL')
  })

  it('saves the report only to the path the user chose', async () => {
    const file = join(directory, 'report.md')
    mocks.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file })
    expect(await save({}, '# Report')).toEqual({ ok: true })
    expect(readFileSync(file, 'utf8')).toBe('# Report')
    mocks.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' })
    expect(await save({}, '# Report')).toEqual({ ok: false, cancelled: true })
    const calls = mocks.dialog.showSaveDialog.mock.calls.length
    expect(await save({}, 42)).toMatchObject({ ok: false })
    expect(await save({}, 'x'.repeat(1024 * 1024 + 1))).toMatchObject({ ok: false })
    expect(mocks.dialog.showSaveDialog.mock.calls.length).toBe(calls)
  })

  it('captures the full page (falling back to the visible part) and copies or saves only the last screenshot', async () => {
    const copyShot = mocks.handlers.get('tokenstats:copyScreenshot') as () => boolean
    const saveShot = mocks.handlers.get('tokenstats:saveScreenshot') as () => Promise<unknown>
    const capture = mocks.handlers.get('tokenstats:captureWindow') as () => Promise<string | null>
    const discard = mocks.handlers.get('tokenstats:discardScreenshot') as () => void
    discard()
    expect(copyShot()).toBe(false)
    expect(await saveShot()).toMatchObject({ ok: false })
    expect(await capture()).toBe('data:image/png;base64,PREVIEW')
    expect(copyShot()).toBe(true)
    expect(mocks.clipboard.writeImage).toHaveBeenCalledTimes(1)
    const file = join(directory, 'shot.png')
    mocks.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file })
    expect(await saveShot()).toEqual({ ok: true })
    expect(readFileSync(file, 'utf8')).toBe('FULL:8000')
    expect(mocks.fakeDebugger.attached).toBe(false)
    mocks.fakeDebugger.sendCommand.mockRejectedValueOnce(new Error('busy'))
    expect(await capture()).toBe('data:image/png;base64,PREVIEW')
    mocks.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file })
    expect(await saveShot()).toEqual({ ok: true })
    expect(readFileSync(file, 'utf8')).toBe('PNGBYTES')
    discard()
    expect(copyShot()).toBe(false)
  })

  it('copies only bounded text to the clipboard', () => {
    const copy = mocks.handlers.get('tokenstats:copyToClipboard') as (event: unknown, text: unknown) => boolean
    expect(copy({}, 'https://github.com/blonestar/TokenStats/issues/new?title=Problem')).toBe(true)
    expect(mocks.clipboard.writeText).toHaveBeenCalledWith('https://github.com/blonestar/TokenStats/issues/new?title=Problem')
    mocks.clipboard.writeText.mockClear()
    expect(copy({}, 42)).toBe(false)
    expect(copy({}, '')).toBe(false)
    expect(copy({}, 'x'.repeat(1024 * 1024 + 1))).toBe(false)
    expect(mocks.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('opens only the allowed issue form from the renderer', () => {
    const handler = mocks.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0] as (details: { url: string }) => { action: string }
    expect(handler({ url: 'https://github.com/blonestar/TokenStats/issues/new?title=Problem&labels=bug&body=Report' })).toEqual({ action: 'deny' })
    expect(mocks.shell.openExternal).toHaveBeenCalledWith('https://github.com/blonestar/TokenStats/issues/new?title=Problem&labels=bug&body=Report')
    mocks.shell.openExternal.mockClear()
    handler({ url: 'https://github.com/blonestar/TokenStats/issues/new?title=Problem&assignees=me' })
    handler({ url: 'https://evil.test/issues/new?title=Problem' })
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
  })
})
