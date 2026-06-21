/* eslint-disable no-console */
// End-to-end daemon test: spawns the daemon (electron-as-node), creates a shell,
// streams output, simulates a client restart, and verifies scrollback replay.
const net = require('net')
const { spawn } = require('child_process')
const path = require('path')
const os = require('os')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '..')
const SOCK = path.join(os.homedir(), '.switchboard', 'daemon.sock')
const DAEMON = path.join(ROOT, 'out', 'main', 'daemon.js')
const ELECTRON = path.join(ROOT, 'node_modules', '.bin', 'electron')

const FRAME_CONTROL = 1
const FRAME_DATA = 2

function encodeControl(obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8')
  const buf = Buffer.allocUnsafe(5 + json.length)
  buf.writeUInt32BE(1 + json.length, 0)
  buf.writeUInt8(FRAME_CONTROL, 4)
  json.copy(buf, 5)
  return buf
}
function bytesToUuid(b) {
  const h = b.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}
function makeDecoder(onControl, onData) {
  let buf = Buffer.alloc(0)
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
    while (buf.length >= 4) {
      const len = buf.readUInt32BE(0)
      if (buf.length < 4 + len) break
      const type = buf.readUInt8(4)
      const payload = buf.subarray(5, 4 + len)
      if (type === FRAME_CONTROL) onControl(JSON.parse(payload.toString('utf8')))
      else if (type === FRAME_DATA) onData(bytesToUuid(payload.subarray(0, 16)), Buffer.from(payload.subarray(16)))
      buf = buf.subarray(4 + len)
    }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function connect() {
  return new Promise((resolve, reject) => {
    const sock = net.connect(SOCK)
    const ctrl = []
    let dataStr = ''
    sock.on('data', makeDecoder((m) => ctrl.push(m), (_id, bytes) => (dataStr += bytes.toString('utf8'))))
    sock.once('connect', () => resolve({ sock, ctrl, getData: () => dataStr }))
    sock.once('error', reject)
  })
}
async function waitConnect(retries = 60) {
  for (let i = 0; i < retries; i++) {
    try {
      return await connect()
    } catch {
      await sleep(150)
    }
  }
  throw new Error('could not connect to daemon')
}
async function waitFor(pred, label, timeoutMs = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const v = pred()
    if (v) return v
    await sleep(50)
  }
  throw new Error(`timeout waiting for: ${label}`)
}

let failures = 0
function check(cond, label) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`)
  if (!cond) failures++
}

async function main() {
  console.log('--- spawning daemon (electron-as-node) ---')
  const daemon = spawn(ELECTRON, [DAEMON], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DAEMON: '1' },
    stdio: ['ignore', 'inherit', 'inherit'],
  })

  // ---- client 1: create + stream ----
  const c1 = await waitConnect()
  await waitFor(() => c1.ctrl.find((m) => m.t === 'welcome'), 'welcome')

  const id = crypto.randomUUID()
  c1.sock.write(
    encodeControl({
      t: 'create',
      id,
      name: 'test',
      color: '#7aa2f7',
      shell: process.env.SHELL || '/bin/zsh',
      args: ['-l', '-i'],
      cols: 80,
      rows: 24,
      cwd: os.homedir(),
      runClaude: false,
    }),
  )
  await waitFor(() => c1.ctrl.find((m) => m.t === 'created' && m.session.id === id), 'created')
  check(true, 'session created')

  await sleep(400)
  c1.sock.write(encodeControl({ t: 'write', id, data: 'echo HELLO_$((3*4))\r' }))
  await waitFor(() => c1.getData().includes('HELLO_12'), 'live output HELLO_12')
  check(c1.getData().includes('HELLO_12'), 'live output streamed to subscriber')

  // status should reach idle after the command settles
  await waitFor(
    () => c1.ctrl.filter((m) => m.t === 'status').length > 0 || true,
    'some status frame (optional)',
    1500,
  ).catch(() => {})

  // ---- simulate client restart: drop c1, reconnect as c2 ----
  console.log('--- dropping client 1 (simulating client quit) ---')
  c1.sock.destroy()
  await sleep(500)

  const c2 = await waitConnect()
  await waitFor(() => c2.ctrl.find((m) => m.t === 'welcome'), 'welcome (c2)')
  c2.sock.write(encodeControl({ t: 'list' }))
  const sessionsMsg = await waitFor(() => c2.ctrl.find((m) => m.t === 'sessions'), 'sessions list')
  check(
    sessionsMsg.sessions.some((s) => s.id === id && s.alive),
    'session survived client restart (still alive in daemon)',
  )

  c2.sock.write(encodeControl({ t: 'subscribe', id, replay: true }))
  await waitFor(() => c2.ctrl.find((m) => m.t === 'replay-end' && m.id === id), 'replay-end')
  await sleep(100)
  check(c2.getData().includes('HELLO_12'), 'scrollback replayed after reconnect')

  // ---- close the session, then shut down ----
  c2.sock.write(encodeControl({ t: 'close', id }))
  await waitFor(() => c2.ctrl.find((m) => m.t === 'closed' && m.id === id), 'session closed')
  check(true, 'session closed on request')

  c2.sock.write(encodeControl({ t: 'shutdown' }))
  await sleep(700)
  c2.sock.destroy()

  // daemon should be gone: socket no longer accepts connections
  let stillUp = true
  try {
    const c3 = await connect()
    c3.sock.destroy()
  } catch {
    stillUp = false
  }
  check(!stillUp, 'daemon shut down (socket no longer accepts)')

  try {
    daemon.kill('SIGKILL')
  } catch {
    /* may already be gone */
  }

  console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILURE(S)'}`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('test error:', e)
  process.exit(1)
})
