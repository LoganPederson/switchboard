import type { IPty } from 'node-pty'
import { Ring } from './ring'
import { StatusDetector } from './status-detector'
import { uuidToBytes } from './frame'
import type { SessionInfo, Status } from '../shared/protocol'

// Lazy-load the native module so the daemon's socket binds in <100ms at boot.
let _ptyMod: typeof import('node-pty') | null = null
function ptyMod(): typeof import('node-pty') {
  return (_ptyMod ??= require('node-pty') as typeof import('node-pty'))
}

export interface SessionCreateOpts {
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

export interface SessionCallbacks {
  onData: (session: Session, data: Buffer) => void
  onStatus: (session: Session, status: Status, prev: Status) => void
  onExit: (session: Session, code: number | null, signal: number | null) => void
}

/** A login+interactive shell so $PATH/profile load (so `claude` resolves) and rc files apply. */
function defaultArgs(): string[] {
  return ['-l', '-i']
}

export class Session {
  readonly info: SessionInfo
  readonly idBytes: Buffer
  readonly ring = new Ring()
  pty: IPty | null = null
  private detector: StatusDetector
  private killTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    opts: SessionCreateOpts,
    private cb: SessionCallbacks,
  ) {
    const shell = opts.shell || process.env.SHELL || '/bin/zsh'
    this.idBytes = uuidToBytes(opts.id)
    this.info = {
      id: opts.id,
      name: opts.name,
      color: opts.color,
      shell,
      args: opts.args ?? defaultArgs(),
      cwd: opts.cwd,
      cols: opts.cols || 80,
      rows: opts.rows || 24,
      alive: true,
      status: 'idle',
      exitCode: null,
      createdAt: Date.now(),
      runClaude: opts.runClaude ?? false,
    }
    this.detector = new StatusDetector((next, prev) => {
      this.info.status = next
      this.cb.onStatus(this, next, prev)
    })
    this.spawn(opts.env)
  }

  private spawn(extraEnv?: Record<string, string>): void {
    const env: Record<string, string> = { ...(process.env as Record<string, string>), ...extraEnv }
    // Never leak the launcher env into the user's shell, or node/npx/claude misbehave.
    delete env.ELECTRON_RUN_AS_NODE
    delete env.SWITCHBOARD_DAEMON
    env.SWITCHBOARD_SESSION = this.info.id // correlation id for Tier-1 hooks (M7)
    if (!env.TERM) env.TERM = 'xterm-256color'

    const p = ptyMod().spawn(this.info.shell, this.info.args, {
      name: 'xterm-256color',
      cols: this.info.cols,
      rows: this.info.rows,
      cwd: this.info.cwd,
      env,
    })
    this.pty = p

    p.onData((d: string) => {
      const buf = Buffer.from(d, 'utf8')
      this.ring.push(buf)
      this.detector.feed(buf)
      this.cb.onData(this, buf)
    })
    p.onExit(({ exitCode, signal }) => {
      if (this.killTimer) {
        clearTimeout(this.killTimer)
        this.killTimer = null
      }
      this.info.alive = false
      this.info.exitCode = exitCode
      this.detector.markExited()
      this.pty = null
      this.cb.onExit(this, exitCode, signal ?? null)
    })

    if (this.info.runClaude) {
      // Run claude inside the persistent shell (typed-ahead; survives claude exiting).
      p.write('claude\r')
    }
  }

  write(data: string): void {
    this.pty?.write(data)
  }

  resize(cols: number, rows: number): void {
    if (cols < 1 || rows < 1) return
    this.info.cols = cols
    this.info.rows = rows
    try {
      this.pty?.resize(cols, rows)
    } catch {
      /* pty may have just exited */
    }
  }

  rename(name?: string, color?: string): void {
    if (typeof name === 'string') this.info.name = name
    if (typeof color === 'string') this.info.color = color
  }

  /** Tier-1 status from a Claude Code hook event. */
  applyHookStatus(status: Status): void {
    if (!this.info.alive) return
    this.detector.applyHook(status)
  }

  snapshot(): Buffer {
    return this.ring.snapshot()
  }

  pause(): void {
    try {
      this.pty?.pause()
    } catch {
      /* noop */
    }
  }

  resume(): void {
    try {
      this.pty?.resume()
    } catch {
      /* noop */
    }
  }

  /** Graceful kill: SIGHUP the process group, force SIGKILL after a grace period. */
  kill(): void {
    if (!this.pty) return
    try {
      this.pty.kill('SIGHUP')
    } catch {
      /* noop */
    }
    this.killTimer = setTimeout(() => {
      try {
        this.pty?.kill('SIGKILL')
      } catch {
        /* noop */
      }
    }, 2000)
  }

  dispose(): void {
    if (this.killTimer) clearTimeout(this.killTimer)
    this.detector.dispose()
  }
}
