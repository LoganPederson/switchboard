// Prevent a leaked ELECTRON_RUN_AS_NODE (e.g. when launched from inside Claude Code or a
// shell that exported it) from booting the client headless or poisoning child processes.
delete process.env.ELECTRON_RUN_AS_NODE

import { app, BrowserWindow, Menu, nativeTheme } from 'electron'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { readFavorites } from './favorites'
import { DaemonManager } from './daemon-manager'
import { installIpcBridge } from './ipc-bridge'
import { buildAppMenu } from './menu'
import { installTray } from './tray'
import { installHotkey, uninstallHotkeys } from './hotkey'
import { installNotifications } from './notifications'

let mainWindow: BrowserWindow | null = null
let isQuitting = false
const daemon = new DaemonManager()

function showAndFocus(): void {
  if (!mainWindow) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  app.focus({ steal: true }) // window-only focus doesn't foreground the app on macOS
  mainWindow.focus()
}

function toggleWindow(): void {
  if (mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide()
  else showAndFocus()
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#16181d',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  // Disable page zoom entirely (pinch / smart-zoom); per-tile zoom is in-app only.
  mainWindow.webContents.setVisualZoomLevelLimits(1, 1)
  mainWindow.webContents.on('did-finish-load', () => mainWindow?.webContents.setZoomFactor(1))

  mainWindow.once('ready-to-show', () => {
    console.log('[switchboard] window ready')
    mainWindow?.show()
  })
  mainWindow.webContents.on('render-process-gone', (_e, d) =>
    console.error('[switchboard] renderer gone:', d.reason),
  )
  mainWindow.webContents.on('preload-error', (_e, p, err) =>
    console.error('[switchboard] preload error:', p, err),
  )
  // Hide on close (tray app) instead of destroying — fast reopen, terminals untouched.
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  // Forward renderer console to main stdout in dev (handles old + new signatures).
  if (!app.isPackaged) {
    mainWindow.webContents.on('console-message', (...args: unknown[]) => {
      const msg =
        typeof args[2] === 'string'
          ? args[2]
          : ((args[0] as { message?: string } | undefined)?.message ?? '')
      if (msg) console.log('[renderer]', msg)
    })
  }

  const params = new URLSearchParams()
  if (process.env.SWITCHBOARD_AUTOCREATE === '1') params.set('e2e', '1')
  if (process.env.SWITCHBOARD_SHOT) params.set('shot', process.env.SWITCHBOARD_SHOT)
  const qs = params.toString()
  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL + (qs ? `?${qs}` : ''))
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'), qs ? { search: qs } : undefined)
  }
}

function quitAll(): void {
  isQuitting = true
  daemon.shutdownDaemon()
  setTimeout(() => app.quit(), 300)
}

function bootstrap(): void {
  nativeTheme.themeSource = 'dark'
  Menu.setApplicationMenu(buildAppMenu())
  createWindow()

  // Bridge daemon <-> renderer, then connect/spawn the daemon OFF the first-paint path.
  installIpcBridge(daemon, () => mainWindow)
  installTray({
    daemon,
    showWindow: showAndFocus,
    quitKeepingTerminals: () => app.quit(),
    quitAll,
  })
  installNotifications(daemon, () => mainWindow, showAndFocus)
  const accel = installHotkey(toggleWindow)
  console.log('[switchboard] global hotkey:', accel ?? 'NONE (all candidates taken)')

  daemon.on('connected', () => console.log('[switchboard] daemon connected pid=', daemon.daemonPid))
  daemon.on('disconnected', () => console.log('[switchboard] daemon disconnected'))

  // Cold start (a freshly-spawned daemon has no sessions): re-open each favorited project tile
  // as a claude session. The renderer picks them up via its initial listSessions().
  daemon.on('spawned-fresh', () => {
    const favs = readFavorites()
    for (const f of favs) {
      daemon.create({
        id: randomUUID(),
        name: f.name,
        color: f.color,
        cwd: f.cwd,
        cols: 80,
        rows: 24,
        runClaude: true,
      })
    }
    if (favs.length) console.log('[switchboard] spawned', favs.length, 'favorite session(s)')
  })

  daemon.start().catch((e) => console.error('[switchboard] daemon start failed:', e))

  // Headless screenshot helpers for verification.
  const cap = async (label: string, file: string): Promise<void> => {
    try {
      const img = await mainWindow?.webContents.capturePage()
      if (img) {
        await writeFile(file, img.toPNG())
        console.log(`[switchboard] CAPTURED ${label} -> ${file}`)
      }
    } catch (e) {
      console.error('[switchboard] capture failed:', e)
    }
  }
  if (process.env.SWITCHBOARD_AUTOCREATE === '1') {
    setTimeout(() => void cap('grid', '/tmp/sb-grid.png'), 6500)
    setTimeout(() => void cap('focus', '/tmp/sb-focus.png'), 9000)
  }
  if (process.env.SWITCHBOARD_SHOT) {
    const val = process.env.SWITCHBOARD_SHOT
    setTimeout(() => void cap(val, `/tmp/sb-${val}.png`), 3500)
  }

  app.on('activate', () => {
    if (!mainWindow) createWindow()
    else showAndFocus()
  })
}

// Single-instance: a second launch / hotkey just focuses the existing window.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showAndFocus())
  app.whenReady().then(bootstrap)
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Quitting the client must NOT kill the daemon/terminals — just drop the socket.
app.on('before-quit', () => {
  isQuitting = true
  uninstallHotkeys()
  daemon.dispose()
})
