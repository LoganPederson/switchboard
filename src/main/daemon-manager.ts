import { EventEmitter } from 'node:events'
import net from 'node:net'
import fs from 'node:fs'
import lockfile from 'proper-lockfile'
import { SB_HOME, SOCK_PATH, LOCK_PATH } from '../shared/paths'
import { FrameDecoder, encodeControl, encodeData, uuidToBytes, bytesToUuid } from '../daemon/frame'
import { spawnDaemon } from './daemon-spawn'
import type { ClientMsg, DaemonMsg, SessionInfo } from '../shared/protocol'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

interface SubInfo {
  replay: boolean
}

/**
 * Client-side owner of the daemon connection. Spawns the daemon if absent
 * (race-free), maintains the socket, reconnects with backoff, and re-applies
 * subscriptions after a reconnect. Emits parsed daemon events.
 *
 * Events: 'connected', 'disconnected', 'spawned-fresh', 'data'(id, Buffer),
 *         'sessions'(SessionInfo[]), 'created'(SessionInfo), 'status'(msg), 'exit'(msg),
 *         'closed'(id), 'renamed'(msg), 'replay-begin'(id), 'replay-end'(id), 'daemon-error'(msg)
 */
export class DaemonManager extends EventEmitter {
  private sock: net.Socket | null = null
  private connected = false
  private intentionalClose = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private backoff = 200
  private readonly subscriptions = new Map<string, SubInfo>()
  daemonPid = -1

  get isConnected(): boolean {
    return this.connected
  }

  async start(): Promise<void> {
    await this.connectOrSpawn()
  }

  // ---- connection -----------------------------------------------------------

  private tryConnect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = net.connect(SOCK_PATH)
      let settled = false
      s.once('connect', () => {
        settled = true
        this.attach(s)
        resolve()
      })
      s.once('error', (e) => {
        if (settled) return
        settled = true
        s.destroy()
        reject(e)
      })
    })
  }

  /** Race-free: socket is the source of truth; a flock serializes spawning. */
  async connectOrSpawn(maxMs = 6000): Promise<void> {
    fs.mkdirSync(SB_HOME, { recursive: true })
    if (!fs.existsSync(LOCK_PATH)) {
      try {
        fs.writeFileSync(LOCK_PATH, '')
      } catch {
        /* noop */
      }
    }
    const deadline = Date.now() + maxMs
    while (Date.now() < deadline) {
      try {
        await this.tryConnect()
        return
      } catch {
        /* not up yet */
      }

      let release: (() => Promise<void>) | null = null
      try {
        release = await lockfile.lock(LOCK_PATH, { realpath: false, stale: 10000, retries: 0 })
      } catch {
        // someone else is spawning; back off and retry the connect
        await sleep(150)
        continue
      }

      try {
        // double-check: a racing winner may have just come up
        try {
          await this.tryConnect()
          return
        } catch {
          /* still down */
        }
        try {
          fs.unlinkSync(SOCK_PATH)
        } catch {
          /* stale or absent */
        }
        this.daemonPid = spawnDaemon()
        await this.waitForSocket(4000)
        await this.tryConnect()
        // A daemon we just spawned starts with zero sessions = a true cold start. Signal it so
        // the client can auto-spawn favorites. (Reconnects to a live daemon never reach here.)
        this.emit('spawned-fresh')
        return
      } finally {
        if (release) await release().catch(() => {})
      }
    }
    throw new Error('daemon unreachable')
  }

  private async waitForSocket(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const ok = await new Promise<boolean>((resolve) => {
        const s = net.connect(SOCK_PATH)
        s.once('connect', () => {
          s.destroy()
          resolve(true)
        })
        s.once('error', () => resolve(false))
      })
      if (ok) return
      await sleep(120)
    }
    throw new Error('daemon socket did not appear')
  }

  private attach(s: net.Socket): void {
    this.sock = s
    this.connected = true
    this.backoff = 200
    const decoder = new FrameDecoder()
    decoder.onControl = (m) => this.handle(m as DaemonMsg)
    decoder.onData = (sid, bytes) => this.emit('data', bytesToUuid(sid), bytes)
    decoder.onError = () => s.destroy()
    s.on('data', (c: Buffer) => decoder.push(c))
    s.on('close', () => this.onClose())
    s.on('error', () => {
      /* close follows */
    })
    // Re-sync after any (re)connect: list everything, re-apply subscriptions w/ replay.
    this.send({ t: 'list' })
    for (const [id, info] of this.subscriptions) {
      this.send({ t: 'subscribe', id, replay: info.replay })
    }
    this.emit('connected')
  }

  private onClose(): void {
    this.sock = null
    this.connected = false
    this.emit('disconnected')
    if (this.intentionalClose) return
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return
    const delay = this.backoff
    this.backoff = Math.min(this.backoff * 2, 5000)
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null
      try {
        await this.connectOrSpawn()
      } catch {
        this.scheduleReconnect()
      }
    }, delay)
  }

  private handle(m: DaemonMsg): void {
    switch (m.t) {
      case 'welcome':
        this.daemonPid = m.daemonPid
        this.emit('welcome', m)
        break
      case 'sessions':
        this.emit('sessions', m.sessions)
        break
      case 'created':
        this.emit('created', m.session)
        break
      case 'status':
        this.emit('status', m)
        break
      case 'exit':
        this.emit('exit', m)
        break
      case 'closed':
        this.emit('closed', m.id)
        break
      case 'renamed':
        this.emit('renamed', m)
        break
      case 'replay-begin':
        this.emit('replay-begin', m.id)
        break
      case 'replay-end':
        this.emit('replay-end', m.id)
        break
      case 'error':
        this.emit('daemon-error', m)
        break
      case 'pong':
        this.emit('pong')
        break
    }
  }

  // ---- outbound -------------------------------------------------------------

  private send(msg: ClientMsg): void {
    if (this.sock && this.connected) this.sock.write(encodeControl(msg))
  }

  list(): void {
    this.send({ t: 'list' })
  }

  create(opts: Omit<Extract<ClientMsg, { t: 'create' }>, 't'>): void {
    this.send({ t: 'create', ...opts })
  }

  write(id: string, data: string): void {
    this.send({ t: 'write', id, data })
  }

  /** Large pastes go as a binary DATA frame to avoid JSON-escaping kilobytes. */
  writeBytes(id: string, bytes: Buffer): void {
    if (this.sock && this.connected) this.sock.write(encodeData(uuidToBytes(id), bytes))
  }

  resize(id: string, cols: number, rows: number): void {
    this.send({ t: 'resize', id, cols, rows })
  }

  closeSession(id: string): void {
    this.send({ t: 'close', id })
  }

  rename(id: string, name?: string, color?: string): void {
    this.send({ t: 'rename', id, name, color })
  }

  subscribe(id: string, replay = true): void {
    this.subscriptions.set(id, { replay })
    this.send({ t: 'subscribe', id, replay })
  }

  unsubscribe(id: string): void {
    this.subscriptions.delete(id)
    this.send({ t: 'unsubscribe', id })
  }

  /** Restart the daemon (kills all terminals). Confirmation is the caller's job. */
  async restartDaemon(): Promise<void> {
    this.intentionalClose = true
    this.send({ t: 'shutdown' })
    // wait for the socket to close, then bring a fresh daemon up
    const start = Date.now()
    while (this.connected && Date.now() - start < 3000) await sleep(50)
    this.intentionalClose = false
    this.subscriptions.clear()
    await this.connectOrSpawn()
  }

  /** Tell the daemon to shut down (kills all terminals) and stop reconnecting. */
  shutdownDaemon(): void {
    this.intentionalClose = true
    this.send({ t: 'shutdown' })
  }

  dispose(): void {
    this.intentionalClose = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.sock?.destroy()
  }
}
