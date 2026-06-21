/* eslint-disable no-console */
// Proves the daemon survives the death of the process that spawned it.
//   phase "run"        -> spawn a DETACHED daemon, create a session, print its id, then EXIT.
//   phase "check <id>" -> (separate process) connect, assert the session is still alive, clean up.
const net = require('net')
const { spawn } = require('child_process')
const path = require('path')
const os = require('os')
const fs = require('fs')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '..')
const SB_HOME = path.join(os.homedir(), '.switchboard')
const SOCK = path.join(SB_HOME, 'daemon.sock')
const LOG = path.join(SB_HOME, 'daemon.log')
const DAEMON = path.join(ROOT, 'out', 'main', 'daemon.js')
const ELECTRON = path.join(ROOT, 'node_modules', '.bin', 'electron')

function encodeControl(obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8')
  const buf = Buffer.allocUnsafe(5 + json.length)
  buf.writeUInt32BE(1 + json.length, 0)
  buf.writeUInt8(1, 4)
  json.copy(buf, 5)
  return buf
}
function makeDecoder(onControl) {
  let buf = Buffer.alloc(0)
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
    while (buf.length >= 4) {
      const len = buf.readUInt32BE(0)
      if (buf.length < 4 + len) break
      const type = buf.readUInt8(4)
      const payload = buf.subarray(5, 4 + len)
      if (type === 1) onControl(JSON.parse(payload.toString('utf8')))
      buf = buf.subarray(4 + len)
    }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function connect() {
  return new Promise((resolve, reject) => {
    const sock = net.connect(SOCK)
    const ctrl = []
    sock.on('data', makeDecoder((m) => ctrl.push(m)))
    sock.once('connect', () => resolve({ sock, ctrl }))
    sock.once('error', reject)
  })
}
async function waitConnect(n = 50) {
  for (let i = 0; i < n; i++) {
    try {
      return await connect()
    } catch {
      await sleep(150)
    }
  }
  throw new Error('cannot connect')
}
async function waitFor(pred, label, ms = 8000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const v = pred()
    if (v) return v
    await sleep(50)
  }
  throw new Error('timeout: ' + label)
}

function spawnDetachedDaemon() {
  fs.mkdirSync(SB_HOME, { recursive: true })
  const logFd = fs.openSync(LOG, 'a')
  const child = spawn(ELECTRON, [DAEMON], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DAEMON: '1' },
    cwd: SB_HOME,
  })
  child.unref()
  return child.pid
}

async function run() {
  // mimic connectOrSpawn: if not up, spawn detached
  let c
  try {
    c = await connect()
  } catch {
    spawnDetachedDaemon()
    c = await waitConnect()
  }
  await waitFor(() => c.ctrl.find((m) => m.t === 'welcome'), 'welcome')
  const id = crypto.randomUUID()
  c.sock.write(
    encodeControl({
      t: 'create',
      id,
      name: 'survive',
      color: '#7aa2f7',
      shell: process.env.SHELL || '/bin/zsh',
      args: ['-l', '-i'],
      cols: 80,
      rows: 24,
      cwd: os.homedir(),
      runClaude: false,
    }),
  )
  await waitFor(() => c.ctrl.find((m) => m.t === 'created' && m.session.id === id), 'created')
  c.sock.write(encodeControl({ t: 'write', id, data: 'echo SURVIVOR_MARK\r' }))
  await sleep(400)
  c.sock.destroy()
  // print ONLY the id on stdout so the shell can capture it, then exit (parent dies)
  process.stdout.write(id + '\n')
  process.exit(0)
}

async function check(id) {
  const c = await waitConnect()
  await waitFor(() => c.ctrl.find((m) => m.t === 'welcome'), 'welcome')
  c.sock.write(encodeControl({ t: 'list' }))
  const msg = await waitFor(() => c.ctrl.find((m) => m.t === 'sessions'), 'sessions')
  const alive = msg.sessions.some((s) => s.id === id && s.alive)
  console.log(`${alive ? 'PASS' : 'FAIL'}  daemon outlived its spawner; session ${id.slice(0, 8)} still alive`)
  // cleanup
  c.sock.write(encodeControl({ t: 'shutdown' }))
  await sleep(600)
  c.sock.destroy()
  process.exit(alive ? 0 : 1)
}

const [phase, arg] = process.argv.slice(2)
if (phase === 'run') run()
else if (phase === 'check') check(arg)
else {
  console.error('usage: daemon-survive-test.cjs run | check <id>')
  process.exit(2)
}
