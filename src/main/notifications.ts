import { Notification, BrowserWindow } from 'electron'
import type { DaemonManager } from './daemon-manager'
import type { SessionInfo } from '../shared/protocol'

const COALESCE_MS = 5000

/**
 * Fire macOS notifications only on "needs you" edges: working->blocked ("needs you"),
 * working->idle ("done"), and non-zero exits. Suppressed when the window is focused
 * (you're already looking). Clicking focuses the window + that session.
 */
export function installNotifications(
  daemon: DaemonManager,
  getWindow: () => BrowserWindow | null,
  showAndFocus: () => void,
): void {
  const names = new Map<string, string>()
  const last = new Map<string, number>()

  daemon.on('sessions', (list: SessionInfo[]) => list.forEach((s) => names.set(s.id, s.name)))
  daemon.on('created', (s: SessionInfo) => names.set(s.id, s.name))
  daemon.on('renamed', (m: { id: string; name: string }) => names.set(m.id, m.name))

  const notify = (id: string, title: string, body: string): void => {
    if (!Notification.isSupported()) return
    if (getWindow()?.isFocused()) return // you're already looking
    const now = Date.now()
    if (now - (last.get(id) ?? 0) < COALESCE_MS) return
    last.set(id, now)
    const n = new Notification({ title, body, silent: false })
    n.on('click', () => {
      showAndFocus()
      getWindow()?.webContents.send('focus-session', id)
    })
    n.show()
  }

  daemon.on('status', (m: { id: string; status: string; prev: string }) => {
    const name = names.get(m.id) ?? 'Session'
    if (m.prev === 'working' && m.status === 'blocked') notify(m.id, `${name} needs you`, 'Waiting for your input')
    else if (m.prev === 'working' && m.status === 'idle') notify(m.id, `${name} is done`, 'Finished working')
  })

  daemon.on('exit', (m: { id: string; code: number | null }) => {
    if (m.code) notify(m.id, `${names.get(m.id) ?? 'Session'} exited`, `Exit code ${m.code}`)
  })
}
