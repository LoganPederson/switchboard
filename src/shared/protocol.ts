// Wire protocol shared by the daemon and the Electron main process.
// MUST NOT import 'electron'.
//
// Frame format (one format for everything):
//   [ u32 BE len ][ u8 type ][ payload (len-1 bytes) ]   where len = 1 + payload.length
//     type 0x01 CONTROL -> payload = UTF-8 JSON (ClientMsg | DaemonMsg)
//     type 0x02 DATA    -> payload = [ 16-byte sessionId ][ raw PTY bytes ]

export const FRAME_CONTROL = 0x01
export const FRAME_DATA = 0x02

/** Hard cap on a single frame to catch a desynced stream before it allocates wildly. */
export const MAX_FRAME = 64 * 1024 * 1024

export type Status = 'working' | 'idle' | 'blocked' | 'exited'

export interface SessionInfo {
  id: string
  name: string
  color: string
  shell: string
  args: string[]
  cwd: string
  cols: number
  rows: number
  alive: boolean
  status: Status
  exitCode: number | null
  createdAt: number
  runClaude: boolean
}

/** Client (Electron main) -> daemon. */
export type ClientMsg =
  | {
      t: 'create'
      id: string
      name: string
      color: string
      shell?: string
      args?: string[]
      cols: number
      rows: number
      cwd: string
      env?: Record<string, string>
      runClaude?: boolean
    }
  | { t: 'write'; id: string; data: string }
  | { t: 'resize'; id: string; cols: number; rows: number }
  | { t: 'close'; id: string }
  | { t: 'list' }
  | { t: 'subscribe'; id: string; replay?: boolean }
  | { t: 'unsubscribe'; id: string }
  | { t: 'rename'; id: string; name?: string; color?: string }
  | { t: 'ping' }
  | { t: 'shutdown' }

/** Daemon -> client (Electron main). */
export type DaemonMsg =
  | { t: 'welcome'; daemonPid: number; version: string }
  | { t: 'sessions'; sessions: SessionInfo[] }
  | { t: 'created'; session: SessionInfo }
  | { t: 'status'; id: string; status: Status; prev: Status }
  | { t: 'exit'; id: string; code: number | null; signal: number | null }
  | { t: 'closed'; id: string }
  | { t: 'renamed'; id: string; name: string; color: string }
  | { t: 'error'; id: string | null; message: string }
  | { t: 'replay-begin'; id: string }
  | { t: 'replay-end'; id: string }
  | { t: 'pong' }

export const DEFAULT_COLOR = '#7aa2f7'

/** Palette used to auto-assign tile colors. */
export const TILE_PALETTE = [
  '#7aa2f7',
  '#bb9af7',
  '#7dcfff',
  '#9ece6a',
  '#e0af68',
  '#f7768e',
  '#2ac3de',
  '#ff9e64',
  '#b4f9f8',
  '#c0caf5',
]
