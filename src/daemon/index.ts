// Switchboard daemon — headless Node process that owns all PTYs.
// MUST NOT import 'electron' (runs as the Electron binary via ELECTRON_RUN_AS_NODE=1).
import fs from 'node:fs'
import { SB_HOME, SOCK_PATH, PID_PATH } from '../shared/paths'
import { DaemonServer } from './server'

let server: DaemonServer | null = null
let ownsSocket = false // only the process that actually bound the socket cleans it up

function main(): void {
  fs.mkdirSync(SB_HOME, { recursive: true })
  // The server's bind handler is the source of truth for the spawn race + stale
  // sockets (connect-check -> exit if a live daemon won, else unlink + retry).
  server = new DaemonServer()
  server.listen(SOCK_PATH, () => {
    ownsSocket = true
    try {
      fs.writeFileSync(PID_PATH, String(process.pid))
    } catch {
      /* noop */
    }
  })
}

function cleanup(): void {
  // A race loser must NOT delete the winner's socket/pid files.
  if (!ownsSocket) return
  try {
    fs.unlinkSync(SOCK_PATH)
  } catch {
    /* noop */
  }
  try {
    fs.unlinkSync(PID_PATH)
  } catch {
    /* noop */
  }
}

process.on('exit', cleanup)
process.on('SIGINT', () => server?.shutdown() ?? process.exit(0))
process.on('SIGTERM', () => server?.shutdown() ?? process.exit(0))
process.on('uncaughtException', (e) => console.error('[daemon] uncaught:', e))

main()
