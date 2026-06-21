import net from 'node:net'
import fs from 'node:fs'
import { Session } from './session'
import { HooksServer } from './hooks-server'
import { FrameDecoder, encodeControl, encodeData, bytesToUuid } from './frame'
import type { ClientMsg, DaemonMsg, SessionInfo, Status } from '../shared/protocol'

const VERSION = '0.1.0'

function log(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.log('[daemon]', ...args)
}

/** Resolves true if a live daemon currently answers on the socket. */
function tryConnect(sockPath: string, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect(sockPath)
    let settled = false
    const done = (v: boolean): void => {
      if (settled) return
      settled = true
      try {
        s.destroy()
      } catch {
        /* noop */
      }
      resolve(v)
    }
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
    setTimeout(() => done(false), timeoutMs)
  })
}

class Connection {
  readonly decoder = new FrameDecoder()
  readonly subscriptions = new Set<string>()
  readonly pausedSessions = new Set<Session>()
  alive = true

  constructor(
    readonly socket: net.Socket,
    private server: DaemonServer,
  ) {
    socket.on('data', (c: Buffer) => this.decoder.push(c))
    socket.on('drain', () => this.onDrain())
    socket.on('close', () => this.server.removeConnection(this))
    socket.on('error', () => {
      /* close event follows */
    })
    this.decoder.onControl = (m) => this.server.handle(this, m as ClientMsg)
    this.decoder.onData = (sidBytes, bytes) => {
      // client sends large pastes as DATA frames
      this.server.sessions.get(bytesToUuid(sidBytes))?.write(bytes.toString('utf8'))
    }
    this.decoder.onError = (e) => {
      log('frame error, dropping connection:', e.message)
      this.close()
    }
  }

  sendControl(msg: DaemonMsg): void {
    if (this.alive) this.socket.write(encodeControl(msg))
  }

  sendData(session: Session, bytes: Buffer): void {
    if (!this.alive) return
    const ok = this.socket.write(encodeData(session.idBytes, bytes))
    if (!ok) {
      this.pausedSessions.add(session)
      session.pause()
    }
  }

  private onDrain(): void {
    for (const s of this.pausedSessions) s.resume()
    this.pausedSessions.clear()
  }

  close(): void {
    if (!this.alive) return
    this.alive = false
    for (const s of this.pausedSessions) s.resume()
    this.pausedSessions.clear()
    this.socket.destroy()
  }
}

export class DaemonServer {
  readonly sessions = new Map<string, Session>()
  private readonly connections = new Set<Connection>()
  private readonly pendingRemoval = new Set<string>()
  private server: net.Server | null = null
  private sockPath = ''
  private shuttingDown = false
  private hooks: HooksServer | null = null

  listen(sockPath: string, onListening?: () => void): void {
    this.sockPath = sockPath
    this.bind(onListening, 0)
  }

  private bind(onListening: (() => void) | undefined, attempt: number): void {
    const server = net.createServer((sock) => this.onConnection(sock))
    this.server = server
    server.on('error', (err: NodeJS.ErrnoException) => this.onBindError(err, onListening, attempt))
    server.listen(this.sockPath, () => {
      log(`listening on ${this.sockPath} pid=${process.pid}`)
      // Only the daemon that wins the main socket starts the hooks socket (Tier-1 status).
      if (!this.hooks) {
        this.hooks = new HooksServer((id) => this.sessions.get(id))
        this.hooks.listen()
      }
      onListening?.()
    })
  }

  // The unix-socket race shows up as EADDRINUSE *or* EEXIST. Either way: if a live
  // daemon already answers, defer to it and exit(0); otherwise the socket file is
  // stale — unlink it and retry the bind exactly once.
  private async onBindError(
    err: NodeJS.ErrnoException,
    onListening: (() => void) | undefined,
    attempt: number,
  ): Promise<void> {
    if (err.code === 'EADDRINUSE' || err.code === 'EEXIST') {
      const alive = await tryConnect(this.sockPath)
      if (alive) {
        log('another daemon already owns the socket; exiting')
        process.exit(0)
      }
      if (attempt < 1) {
        try {
          fs.unlinkSync(this.sockPath)
        } catch {
          /* noop */
        }
        this.bind(onListening, attempt + 1)
        return
      }
    }
    log('cannot bind socket; exiting:', err.message)
    process.exit(1)
  }

  private onConnection(sock: net.Socket): void {
    const conn = new Connection(sock, this)
    this.connections.add(conn)
    conn.sendControl({ t: 'welcome', daemonPid: process.pid, version: VERSION })
  }

  removeConnection(conn: Connection): void {
    conn.alive = false
    for (const s of conn.pausedSessions) s.resume()
    conn.pausedSessions.clear()
    this.connections.delete(conn)
  }

  private broadcast(msg: DaemonMsg): void {
    const frame = encodeControl(msg)
    for (const c of this.connections) if (c.alive) c.socket.write(frame)
  }

  private infos(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => s.info)
  }

  handle(conn: Connection, msg: ClientMsg): void {
    switch (msg.t) {
      case 'create':
        this.createSession(conn, msg)
        break
      case 'write':
        this.sessions.get(msg.id)?.write(msg.data)
        break
      case 'resize':
        this.sessions.get(msg.id)?.resize(msg.cols, msg.rows)
        break
      case 'close':
        this.closeSession(msg.id)
        break
      case 'list':
        conn.sendControl({ t: 'sessions', sessions: this.infos() })
        break
      case 'subscribe':
        this.subscribe(conn, msg.id, msg.replay ?? false)
        break
      case 'unsubscribe':
        conn.subscriptions.delete(msg.id)
        break
      case 'rename': {
        const s = this.sessions.get(msg.id)
        if (s) {
          s.rename(msg.name, msg.color)
          this.broadcast({ t: 'renamed', id: s.info.id, name: s.info.name, color: s.info.color })
        }
        break
      }
      case 'ping':
        conn.sendControl({ t: 'pong' })
        break
      case 'shutdown':
        this.shutdown()
        break
    }
  }

  private createSession(conn: Connection, msg: Extract<ClientMsg, { t: 'create' }>): void {
    if (this.sessions.has(msg.id)) {
      conn.sendControl({ t: 'error', id: msg.id, message: 'session id already exists' })
      return
    }
    let session: Session
    try {
      session = new Session(
        {
          id: msg.id,
          name: msg.name,
          color: msg.color,
          shell: msg.shell,
          args: msg.args,
          cols: msg.cols,
          rows: msg.rows,
          cwd: msg.cwd,
          env: msg.env,
          runClaude: msg.runClaude,
        },
        {
          onData: (s, data) => this.fanOut(s, data),
          onStatus: (s, status, prev) => this.broadcast({ t: 'status', id: s.info.id, status, prev }),
          onExit: (s, code, signal) => this.onSessionExit(s, code, signal),
        },
      )
    } catch (e) {
      conn.sendControl({ t: 'error', id: msg.id, message: (e as Error).message })
      return
    }
    this.sessions.set(session.info.id, session)
    conn.subscriptions.add(session.info.id) // auto-subscribe creator (buffer is empty, no replay)
    this.broadcast({ t: 'created', session: session.info })
  }

  private subscribe(conn: Connection, id: string, replay: boolean): void {
    const s = this.sessions.get(id)
    if (!s) {
      conn.sendControl({ t: 'error', id, message: 'no such session' })
      return
    }
    conn.subscriptions.add(id)
    if (replay) {
      const snap = s.snapshot()
      conn.sendControl({ t: 'replay-begin', id })
      if (snap.length) conn.socket.write(encodeData(s.idBytes, snap))
      conn.sendControl({ t: 'replay-end', id })
    }
  }

  private fanOut(session: Session, data: Buffer): void {
    for (const c of this.connections) {
      if (c.alive && c.subscriptions.has(session.info.id)) c.sendData(session, data)
    }
  }

  private onSessionExit(session: Session, code: number | null, signal: number | null): void {
    this.broadcast({ t: 'exit', id: session.info.id, code, signal })
    if (this.pendingRemoval.has(session.info.id)) this.removeSession(session.info.id)
  }

  private closeSession(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    if (s.info.alive) {
      this.pendingRemoval.add(id)
      s.kill()
    } else {
      this.removeSession(id)
    }
  }

  private removeSession(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    s.dispose()
    this.sessions.delete(id)
    this.pendingRemoval.delete(id)
    for (const c of this.connections) c.subscriptions.delete(id)
    this.broadcast({ t: 'closed', id })
  }

  shutdown(): void {
    if (this.shuttingDown) return
    this.shuttingDown = true
    log('shutdown requested — killing all sessions')
    for (const s of this.sessions.values()) {
      s.kill()
      s.dispose()
    }
    this.hooks?.close()
    this.server?.close()
    // give SIGHUP a brief moment, then exit (detached children are gone with the group)
    setTimeout(() => process.exit(0), 300)
  }
}
