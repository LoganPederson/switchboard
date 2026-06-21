// Pure path helpers shared by the daemon and the Electron main process.
// MUST NOT import 'electron' (the daemon imports this).
import os from 'node:os'
import path from 'node:path'

export const SB_HOME = path.join(os.homedir(), '.switchboard')
export const SOCK_PATH = path.join(SB_HOME, 'daemon.sock')
export const HOOKS_SOCK_PATH = path.join(SB_HOME, 'hooks.sock')
export const LOCK_PATH = path.join(SB_HOME, 'daemon.lock')
export const LOG_PATH = path.join(SB_HOME, 'daemon.log')
export const PID_PATH = path.join(SB_HOME, 'daemon.pid')
export const FAVORITES_PATH = path.join(SB_HOME, 'favorites.json')
export const BIN_DIR = path.join(SB_HOME, 'bin')
export const HOOK_SCRIPT_PATH = path.join(BIN_DIR, 'switchboard-hook')
