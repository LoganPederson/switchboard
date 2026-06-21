import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { SB_HOME, LOG_PATH } from '../shared/paths'

/** Resolve the bundled daemon entry (out/main/daemon.js), dev and packaged. */
export function daemonEntryPath(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app.asar', 'out', 'main', 'daemon.js')
  }
  // dev/build: daemon.js sits next to the compiled index.js in out/main
  return path.join(__dirname, 'daemon.js')
}

/**
 * Spawn the daemon DETACHED so it outlives this client:
 *  - detached:true  -> new session leader; the PTYs it spawns are ITS children
 *  - stdio to a log fd (never a pipe) -> untethered but crash logs preserved
 *  - ELECTRON_RUN_AS_NODE=1 -> run the Electron binary as plain Node (shared node-pty ABI)
 *  - child.unref() -> Electron can exit without waiting on it
 */
export function spawnDaemon(): number {
  fs.mkdirSync(SB_HOME, { recursive: true })
  const logFd = fs.openSync(LOG_PATH, 'a')
  const child = spawn(process.execPath, [daemonEntryPath()], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DAEMON: '1' },
    cwd: SB_HOME,
  })
  child.unref()
  return child.pid ?? -1
}
