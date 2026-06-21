import net from 'node:net'
import fs from 'node:fs'
import { HOOKS_SOCK_PATH } from '../shared/paths'
import type { Session } from './session'
import type { Status } from '../shared/protocol'

// Map a Claude Code hook event name -> our session status. Authoritative (Tier 1).
function mapEvent(eventName: string): Status | null {
  switch (eventName) {
    case 'Notification':
      return 'blocked' // claude needs the user (permission / waiting on input)
    case 'Stop':
    case 'SubagentStop':
      return 'idle' // claude finished responding
    case 'UserPromptSubmit':
    case 'PreToolUse':
      return 'working'
    default:
      return null
  }
}

/**
 * Separate Unix socket that the installed `switchboard-hook` script forwards Claude Code
 * hook events to. Each connection carries one JSON payload:
 *   { "sb": "<switchboard session id>", "event": <raw claude hook payload> }
 */
export class HooksServer {
  private server: net.Server | null = null

  constructor(private resolve: (sbId: string) => Session | undefined) {}

  listen(): void {
    try {
      fs.unlinkSync(HOOKS_SOCK_PATH)
    } catch {
      /* not present */
    }
    this.server = net.createServer((sock) => {
      let buf = ''
      sock.on('data', (d: Buffer) => {
        buf += d.toString('utf8')
        // Process complete newline-delimited events as they arrive (don't wait for close).
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          if (line.trim()) this.handle(line)
        }
      })
      sock.on('end', () => {
        if (buf.trim()) this.handle(buf)
      })
      sock.on('error', () => {
        /* ignore */
      })
    })
    this.server.on('error', (e: NodeJS.ErrnoException) => {
      // hooks are best-effort; never crash the daemon over them
      console.log('[daemon] hooks server error:', e.message)
    })
    this.server.listen(HOOKS_SOCK_PATH, () => console.log('[daemon] hooks socket ready'))
  }

  private handle(raw: string): void {
    if (!raw) return
    try {
      const msg = JSON.parse(raw) as { sb?: string; event?: { hook_event_name?: string } }
      const sb = msg.sb
      const eventName = msg.event?.hook_event_name ?? ''
      const status = mapEvent(eventName)
      if (sb && status) this.resolve(sb)?.applyHookStatus(status)
    } catch {
      /* malformed payload — ignore */
    }
  }

  close(): void {
    this.server?.close()
    try {
      fs.unlinkSync(HOOKS_SOCK_PATH)
    } catch {
      /* noop */
    }
  }
}
