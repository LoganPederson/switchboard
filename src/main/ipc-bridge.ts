import { ipcMain, clipboard, dialog, BrowserWindow } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { DaemonManager } from './daemon-manager'
import type { CreateOpts, DirEntry, Favorite } from '../shared/ipc'
import type { SessionInfo } from '../shared/protocol'
import { isInstalled, install, uninstall } from './hooks-installer'
import { readFavorites, addFavorite, removeFavorite } from './favorites'

export function installIpcBridge(daemon: DaemonManager, getWindow: () => BrowserWindow | null): void {
  let sessionsCache: SessionInfo[] = []
  const send = (channel: string, payload?: unknown): void => {
    getWindow()?.webContents.send(channel, payload)
  }

  // ---- daemon -> renderer ---------------------------------------------------
  daemon.on('data', (id: string, bytes: Buffer) => send('sb:data', { id, bytes }))
  daemon.on('sessions', (s: SessionInfo[]) => {
    sessionsCache = s
    send('sb:sessions', s)
  })
  daemon.on('created', (s: SessionInfo) => {
    sessionsCache = [...sessionsCache.filter((x) => x.id !== s.id), s]
    // auto-subscribe so no early output is missed before the renderer mounts the tile
    daemon.subscribe(s.id, false)
    send('sb:created', s)
  })
  daemon.on('status', (m: { id: string; status: string }) => {
    const s = sessionsCache.find((x) => x.id === m.id)
    if (s) s.status = m.status as SessionInfo['status']
    send('sb:status', m)
  })
  daemon.on('exit', (m: { id: string; code: number | null }) => {
    const s = sessionsCache.find((x) => x.id === m.id)
    if (s) {
      s.alive = false
      s.exitCode = m.code
      s.status = 'exited'
    }
    send('sb:exit', m)
  })
  daemon.on('closed', (id: string) => {
    sessionsCache = sessionsCache.filter((x) => x.id !== id)
    send('sb:closed', id)
  })
  daemon.on('renamed', (m: { id: string; name: string; color: string }) => {
    const s = sessionsCache.find((x) => x.id === m.id)
    if (s) {
      s.name = m.name
      s.color = m.color
    }
    send('sb:renamed', m)
  })
  daemon.on('replay-begin', (id: string) => send('sb:replay', { id, phase: 'begin' }))
  daemon.on('replay-end', (id: string) => send('sb:replay', { id, phase: 'end' }))
  daemon.on('connected', () => send('sb:connected', true))
  daemon.on('disconnected', () => send('sb:connected', false))

  // ---- renderer -> daemon ---------------------------------------------------
  ipcMain.handle('sb:list', () => sessionsCache)
  ipcMain.handle('sb:create', (_e, opts: CreateOpts) => {
    const id = randomUUID()
    daemon.create({
      id,
      name: opts.name,
      color: opts.color,
      cwd: opts.cwd,
      cols: opts.cols ?? 80,
      rows: opts.rows ?? 24,
      runClaude: opts.runClaude ?? false,
      shell: opts.shell,
    })
    return id
  })
  ipcMain.handle('sb:close', (_e, id: string) => daemon.closeSession(id))
  ipcMain.handle('sb:rename', (_e, m: { id: string; name?: string; color?: string }) =>
    daemon.rename(m.id, m.name, m.color),
  )
  ipcMain.on('sb:write', (_e, m: { id: string; data: string }) => daemon.write(m.id, m.data))
  ipcMain.on('sb:resize', (_e, m: { id: string; cols: number; rows: number }) =>
    daemon.resize(m.id, m.cols, m.rows),
  )
  ipcMain.on('sb:subscribe', (_e, id: string) => daemon.subscribe(id, true))
  ipcMain.on('sb:unsubscribe', (_e, id: string) => daemon.unsubscribe(id))
  ipcMain.handle('sb:restart-daemon', () => daemon.restartDaemon())

  // ---- clipboard ------------------------------------------------------------
  ipcMain.on('clip:write', (_e, text: string) => clipboard.writeText(text))
  ipcMain.handle('clip:read', () => clipboard.readText())

  // ---- favorites (persisted project tiles; auto-spawn on cold start) -------
  ipcMain.handle('fav:list', () => readFavorites())
  ipcMain.handle('fav:add', (_e, fav: Favorite) => {
    const list = addFavorite(fav)
    send('sb:favorites', list)
    return list
  })
  ipcMain.handle('fav:remove', (_e, key: { cwd: string; name: string }) => {
    const list = removeFavorite(key)
    send('sb:favorites', list)
    return list
  })

  // ---- Tier-1 status hooks (opt-in) ----------------------------------------
  ipcMain.handle('hooks:status', () => isInstalled())
  ipcMain.handle('hooks:install', () => install(getWindow()))
  ipcMain.handle('hooks:uninstall', () => uninstall())

  // ---- filesystem (folder picker) ------------------------------------------
  ipcMain.handle('fs:homeDir', () => os.homedir())
  ipcMain.handle('fs:defaultDir', async () => {
    const dir = path.join(os.homedir(), 'Projects', 'Claude')
    try {
      await fs.mkdir(dir, { recursive: true })
      return dir
    } catch {
      return os.homedir()
    }
  })
  ipcMain.handle('fs:listDirs', async (_e, dir: string) => {
    const cwd = dir && dir.length ? path.resolve(dir) : os.homedir()
    const parent = path.dirname(cwd)
    const entries: DirEntry[] = []
    try {
      const dirents = await fs.readdir(cwd, { withFileTypes: true })
      for (const d of dirents) {
        if (!d.isDirectory()) continue
        if (d.name.startsWith('.')) continue
        entries.push({ name: d.name, path: path.join(cwd, d.name) })
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
    } catch {
      /* unreadable dir -> empty list */
    }
    return { cwd, parent: parent === cwd ? null : parent, entries }
  })
  ipcMain.handle('fs:pickDirNative', async () => {
    const win = getWindow()
    const opts: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })
}
