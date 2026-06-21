// Types for the preload contextBridge surface (renderer <-> main). No 'electron' import.
import type { SessionInfo, Status } from './protocol'

export interface CreateOpts {
  name: string
  color: string
  cwd: string
  cols?: number
  rows?: number
  runClaude?: boolean
  shell?: string
}

export interface StatusMsg {
  id: string
  status: Status
  prev: Status
}
export interface ExitMsg {
  id: string
  code: number | null
  signal: number | null
}
export interface ReplayMsg {
  id: string
  phase: 'begin' | 'end'
}
export interface RenamedMsg {
  id: string
  name: string
  color: string
}
export interface DirEntry {
  name: string
  path: string
}

/** A saved project tile: re-spawned as a `claude` session on cold start. Keyed by cwd + name. */
export interface Favorite {
  cwd: string
  name: string
  color: string
}

/** window.sb — session + terminal I/O */
export interface SbApi {
  listSessions(): Promise<SessionInfo[]>
  createSession(opts: CreateOpts): Promise<string>
  closeSession(id: string): Promise<void>
  rename(id: string, name?: string, color?: string): Promise<void>
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  subscribe(id: string): void
  unsubscribe(id: string): void
  restartDaemon(): Promise<void>
  onData(cb: (id: string, bytes: Uint8Array) => void): () => void
  onReplay(cb: (msg: ReplayMsg) => void): () => void
  onSessions(cb: (sessions: SessionInfo[]) => void): () => void
  onCreated(cb: (s: SessionInfo) => void): () => void
  onStatus(cb: (msg: StatusMsg) => void): () => void
  onExit(cb: (msg: ExitMsg) => void): () => void
  onClosed(cb: (id: string) => void): () => void
  onRenamed(cb: (msg: RenamedMsg) => void): () => void
  onConnected(cb: (connected: boolean) => void): () => void
}

/** window.sbFs — folder picker */
export interface SbFsApi {
  listDirs(dir: string): Promise<{ cwd: string; parent: string | null; entries: DirEntry[] }>
  homeDir(): Promise<string>
  defaultDir(): Promise<string>
  pickDirNative(): Promise<string | null>
}

/** window.sbFav — favorited project tiles (persisted; auto-spawn on cold start) */
export interface SbFavApi {
  list(): Promise<Favorite[]>
  add(fav: Favorite): Promise<Favorite[]>
  remove(key: { cwd: string; name: string }): Promise<Favorite[]>
  onFavorites(cb: (list: Favorite[]) => void): () => void
}

/** window.sbApp — app-level: clipboard, theme, hotkey focus, status hooks */
export interface SbAppApi {
  clipboardWrite(text: string): void
  clipboardRead(): Promise<string>
  onFocusSession(cb: (id: string) => void): () => void
  hooksStatus(): Promise<boolean>
  hooksInstall(): Promise<boolean>
  hooksUninstall(): Promise<boolean>
}
