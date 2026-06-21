/* eslint-disable no-console */
// Verifies the Tier-1 hooks path: events posted to hooks.sock drive session status.
const net = require('net')
const { spawn } = require('child_process')
const path = require('path')
const os = require('os')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '..')
const HOME = path.join(os.homedir(), '.switchboard')
const SOCK = path.join(HOME, 'daemon.sock')
const HOOKS = path.join(HOME, 'hooks.sock')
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
function connect(p) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(p)
    const ctrl = []
    sock.on('data', makeDecoder((m) => ctrl.push(m)))
    sock.once('connect', () => resolve({ sock, ctrl }))
    sock.once('error', reject)
  })
}
async function waitConnect(p, n = 50) {
  for (let i = 0; i < n; i++) {
    try {
      return await connect(p)
    } catch {
      await sleep(150)
    }
  }
  throw new Error('cannot connect ' + p)
}
async function waitFor(pred, label, ms = 5000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (pred()) return true
    await sleep(40)
  }
  throw new Error('timeout: ' + label)
}

let fails = 0
const check = (c, l) => {
  console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`)
  if (!c) fails++
}

async function main() {
  const daemon = spawn(ELECTRON, [DAEMON], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DAEMON: '1' },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const c = await waitConnect(SOCK)
  await waitFor(() => c.ctrl.find((m) => m.t === 'welcome'), 'welcome')

  const id = crypto.randomUUID()
  const statuses = []
  const origPush = c.ctrl.push.bind(c.ctrl)
  c.ctrl.push = (m) => {
    if (m && m.t === 'status' && m.id === id) statuses.push(m.status)
    return origPush(m)
  }
  c.sock.write(
    encodeControl({
      t: 'create',
      id,
      name: 'hooks',
      color: '#7aa2f7',
      shell: process.env.SHELL || '/bin/zsh',
      args: ['-l', '-i'],
      cols: 80,
      rows: 24,
      cwd: os.homedir(),
    }),
  )
  await waitFor(() => c.ctrl.find((m) => m.t === 'created' && m.session.id === id), 'created')

  const hook = await waitConnect(HOOKS)
  const fire = (eventName) =>
    hook.sock.write(JSON.stringify({ sb: id, event: { hook_event_name: eventName } }) + '\n')

  fire('UserPromptSubmit')
  await waitFor(() => statuses.includes('working'), 'UserPromptSubmit -> working')
  check(true, 'UserPromptSubmit -> working')

  fire('Notification')
  await waitFor(() => statuses.lastIndexOf('blocked') > statuses.indexOf('working'), 'Notification -> blocked')
  check(true, 'Notification -> blocked')

  fire('Stop')
  await waitFor(() => statuses.lastIndexOf('idle') > statuses.lastIndexOf('blocked'), 'Stop -> idle')
  check(true, 'Stop -> idle')

  console.log('hook transitions:', statuses.join(' -> '))
  hook.sock.destroy()
  c.sock.write(encodeControl({ t: 'shutdown' }))
  await sleep(500)
  c.sock.destroy()
  try {
    daemon.kill('SIGKILL')
  } catch {
    /* gone */
  }
  console.log(`\n${fails === 0 ? 'ALL PASS' : fails + ' FAILURE(S)'}`)
  process.exit(fails ? 1 : 0)
}
main().catch((e) => {
  console.error('test error:', e)
  process.exit(1)
})
