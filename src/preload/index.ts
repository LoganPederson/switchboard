import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import type { SbApi, SbFsApi, SbAppApi, SbFavApi, CreateOpts } from '../shared/ipc'

/** Subscribe to an ipc channel; returns an unsubscribe fn. */
function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const sb: SbApi = {
  listSessions: () => ipcRenderer.invoke('sb:list'),
  createSession: (opts: CreateOpts) => ipcRenderer.invoke('sb:create', opts),
  closeSession: (id) => ipcRenderer.invoke('sb:close', id),
  rename: (id, name, color) => ipcRenderer.invoke('sb:rename', { id, name, color }),
  write: (id, data) => ipcRenderer.send('sb:write', { id, data }),
  resize: (id, cols, rows) => ipcRenderer.send('sb:resize', { id, cols, rows }),
  subscribe: (id) => ipcRenderer.send('sb:subscribe', id),
  unsubscribe: (id) => ipcRenderer.send('sb:unsubscribe', id),
  restartDaemon: () => ipcRenderer.invoke('sb:restart-daemon'),
  onData: (cb) => on<{ id: string; bytes: Uint8Array }>('sb:data', (m) => cb(m.id, m.bytes)),
  onReplay: (cb) => on('sb:replay', cb),
  onSessions: (cb) => on('sb:sessions', cb),
  onCreated: (cb) => on('sb:created', cb),
  onStatus: (cb) => on('sb:status', cb),
  onExit: (cb) => on('sb:exit', cb),
  onClosed: (cb) => on<string>('sb:closed', cb),
  onRenamed: (cb) => on('sb:renamed', cb),
  onConnected: (cb) => on<boolean>('sb:connected', cb),
}

const sbFs: SbFsApi = {
  listDirs: (dir) => ipcRenderer.invoke('fs:listDirs', dir),
  homeDir: () => ipcRenderer.invoke('fs:homeDir'),
  defaultDir: () => ipcRenderer.invoke('fs:defaultDir'),
  pickDirNative: () => ipcRenderer.invoke('fs:pickDirNative'),
}

const sbFav: SbFavApi = {
  list: () => ipcRenderer.invoke('fav:list'),
  add: (fav) => ipcRenderer.invoke('fav:add', fav),
  remove: (key) => ipcRenderer.invoke('fav:remove', key),
  onFavorites: (cb) => on('sb:favorites', cb),
}

const sbApp: SbAppApi = {
  clipboardWrite: (text) => ipcRenderer.send('clip:write', text),
  clipboardRead: () => ipcRenderer.invoke('clip:read'),
  onFocusSession: (cb) => on<string>('focus-session', cb),
  hooksStatus: () => ipcRenderer.invoke('hooks:status'),
  hooksInstall: () => ipcRenderer.invoke('hooks:install'),
  hooksUninstall: () => ipcRenderer.invoke('hooks:uninstall'),
}

contextBridge.exposeInMainWorld('sb', sb)
contextBridge.exposeInMainWorld('sbFs', sbFs)
contextBridge.exposeInMainWorld('sbFav', sbFav)
contextBridge.exposeInMainWorld('sbApp', sbApp)
