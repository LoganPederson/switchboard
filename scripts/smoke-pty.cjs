// Verifies node-pty loads and spawns under Electron's node ABI (ELECTRON_RUN_AS_NODE=1).
// This is exactly how the daemon will load it, so a pass here de-risks the whole native pipeline.
const os = require('os')
let pty
try {
  pty = require('node-pty')
} catch (e) {
  console.error('[smoke] FAILED to require node-pty:', e && e.message)
  process.exit(2)
}

const shell = process.env.SHELL || '/bin/zsh'
const p = pty.spawn(shell, ['-lc', 'echo SMOKE_OK=$((6*7))'], {
  name: 'xterm-color',
  cols: 80,
  rows: 24,
  cwd: os.homedir(),
  env: process.env,
})

let out = ''
p.onData((d) => {
  out += d
})
p.onExit(({ exitCode }) => {
  const ok = out.includes('SMOKE_OK=42')
  console.log(`[smoke] node-pty spawned a shell; exitCode=${exitCode}; output match=${ok}`)
  process.exit(ok ? 0 : 1)
})
