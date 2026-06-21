import { app, Tray, Menu, nativeImage, dialog } from 'electron'
import type { NativeImage } from 'electron'
import type { DaemonManager } from './daemon-manager'

// Draw a 2x2 grid glyph (the dashboard) as a black+alpha template bitmap. Template
// images are auto-tinted by macOS for the light/dark menu bar.
function gridBitmap(n: number): Buffer {
  const buf = Buffer.alloc(n * n * 4)
  const margin = Math.round(n * 0.125)
  const gap = Math.round(n * 0.125)
  const sq = Math.floor((n - margin * 2 - gap) / 2)
  const inSquare = (x: number, y: number): boolean => {
    const xs = [margin, margin + sq + gap]
    const ys = [margin, margin + sq + gap]
    for (const ox of xs)
      for (const oy of ys) if (x >= ox && x < ox + sq && y >= oy && y < oy + sq) return true
    return false
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4
      const on = inSquare(x, y)
      buf[i] = 0 // R
      buf[i + 1] = 0 // G
      buf[i + 2] = 0 // B
      buf[i + 3] = on ? 255 : 0 // A
    }
  }
  return buf
}

function trayIcon(): NativeImage {
  const img = nativeImage.createFromBitmap(gridBitmap(16), { width: 16, height: 16 })
  img.addRepresentation({ scaleFactor: 2, width: 16, height: 16, buffer: gridBitmap(32) })
  img.setTemplateImage(true)
  return img
}

export interface TrayDeps {
  daemon: DaemonManager
  showWindow: () => void
  quitKeepingTerminals: () => void
  quitAll: () => void
}

let tray: Tray | null = null // module-level ref so the icon isn't GC'd

export function installTray(deps: TrayDeps): void {
  if (tray) return
  tray = new Tray(trayIcon())
  tray.setToolTip('Switchboard')

  let restarting = false
  const build = (): Menu =>
    Menu.buildFromTemplate([
      {
        label: deps.daemon.isConnected ? '● Daemon connected' : '○ Daemon connecting…',
        enabled: false,
      },
      { type: 'separator' },
      { label: 'Show Switchboard', click: () => deps.showWindow() },
      {
        label: 'Restart daemon…',
        enabled: !restarting,
        click: async () => {
          const { response } = await dialog.showMessageBox({
            type: 'warning',
            buttons: ['Cancel', 'Restart daemon'],
            defaultId: 0,
            cancelId: 0,
            title: 'Restart daemon',
            message: 'Restart the Switchboard daemon?',
            detail: 'This closes ALL running terminal sessions.',
          })
          if (response !== 1) return
          restarting = true
          refresh()
          try {
            await deps.daemon.restartDaemon()
          } finally {
            restarting = false
            refresh()
          }
        },
      },
      { type: 'separator' },
      { label: 'Quit client (keep terminals running)', click: () => deps.quitKeepingTerminals() },
      { label: 'Quit & stop all terminals', click: () => deps.quitAll() },
    ])

  const refresh = (): void => {
    tray?.setContextMenu(build())
  }

  // Clicking the menu-bar icon opens the menu (standard macOS behavior); "Show
  // Switchboard" brings the window forward.
  refresh()
  deps.daemon.on('connected', refresh)
  deps.daemon.on('disconnected', refresh)
}
