# Switchboard — DESIGN.md

> A macOS dashboard for many concurrent terminal sessions (Claude Code, shells) rendered as a zoomable grid of tiles. A detached daemon owns the PTYs so sessions survive client restarts; an Electron client connects over a Unix-domain socket.

This document is the single source of truth. It resolves every conflict between the research specialists and makes concrete, buildable decisions. Where the specialists disagreed (notably Electron version), the resolution is stated inline.

---

## 0. Decision log (conflicts resolved up front)

| Conflict | Decision | Rationale |
|---|---|---|
| Electron version (42.4.1 vs 41.2.x cited by different specialists) | **Pin Electron `41.2.1`.** | Two of three specialists converged on 41.x as the stable mid-2026 line; node-pty ABI is computed by `@electron/rebuild` at build time so the exact number is irrelevant to source. Pinning the lower, more-corroborated stable minor reduces native-rebuild risk. Re-pin to 42.x only after verifying a node-pty rebuild against it in CI. |
| Daemon runtime (system node vs Electron-as-node) | **Spawn daemon as `process.execPath` with `ELECTRON_RUN_AS_NODE=1`.** | One ABI for both processes; node-pty built once; always-present signed binary. Unanimous across specialists who touched it. |
| Daemon entry packaging (`asar.unpacked/out/daemon` vs `app.asar/out/main/daemon.js`) | **Daemon JS lives inside `app.asar` at `out/main/daemon.js`; only `node-pty` is `asarUnpack`'d.** | Plain JS loads fine from asar when run by `process.execPath`; only the native `.node` must be on disk. Simpler than unpacking the whole daemon tree. |
| Tile renderer (WebGL everywhere vs DOM for tiles) | **DOM renderer for all grid tiles; WebGL only for the single focused terminal.** | Chromium caps live WebGL contexts at ~8–16; 10–30 tiles would exhaust them. DOM is cheap at small font sizes. |
| Live tiles vs serialized snapshots in the grid | **Keep xterm instances alive for all visible tiles (DOM renderer, small font); pause off-screen tiles via IntersectionObserver.** Serialize is used only for daemon→client *reconnect replay*, not for steady-state tiles. | Live instances show real-time output with zero re-hydration; snapshotting is only worth it for reconnect. |
| Scrollback fidelity (raw ring vs headless-xterm-serialize in daemon) | **Daemon keeps a per-session raw byte ring buffer (default 512 KB) and replays raw bytes with a leading soft-reset.** No headless xterm in the daemon for v1. | Lossless, cheap, bounded; avoids serialize edge-cases and per-session headless Terminal memory at 30+ sessions. Revisit headless-serialize only if reconnect artifacts appear. |
| Status detection (hooks vs PTY parsing) | **Two-tier: Claude Code `Notification`/`Stop`/`SessionEnd` hooks are authoritative (Tier 1); ANSI-stripped PTY tail-window parsing is the fallback (Tier 2).** Ship both. | Hooks are deterministic for "needs you"; parsing covers shells and unconfigured/older Claude builds. |
| Global hotkey default | **`CommandOrControl+F3` as requested, with a fallback chain and in-app rebind.** | Honors the stated requirement. Because bare/Cmd F3 can collide with Mission Control, `register()`'s boolean is checked and we fall back + surface a rebind banner if it fails. |
| Notifications source | **Raised by the Electron main process**, never the daemon. Daemon pushes status transitions over the socket; main decides whether to notify. | Headless daemon cannot reliably display macOS notifications. |

---

## 1. Final tech / version matrix (pinned)

`package.json` dependency pins (exact, no caret unless noted):

```jsonc
{
  "dependencies": {
    "node-pty": "1.1.0"
  },
  "devDependencies": {
    "electron": "41.2.1",
    "electron-vite": "5.0.0",
    "electron-builder": "26.0.0",
    "@electron/rebuild": "4.0.4",
    "@vitejs/plugin-react": "^4.3.0",
    "vite": "^7.0.0",
    "typescript": "^5.5.0",
    "@xterm/xterm": "6.0.0",
    "@xterm/addon-fit": "0.11.0",
    "@xterm/addon-webgl": "0.19.0",
    "@xterm/addon-serialize": "0.14.0",
    "strip-ansi": "^7.1.0",
    "proper-lockfile": "^4.1.2"
  }
}
```

Notes:
- **`node-pty` is in `dependencies`** (not dev) so it is installed into the packaged app and unpacked from asar. It is loaded only by the daemon — never the renderer.
- **`@xterm/*` are pure JS**, bundled into the renderer. The deprecated unscoped `xterm`/`xterm-addon-*` and the dead `@xterm/addon-canvas` are forbidden.
- Electron 41.2.1 bundles Node 24 LTS / Chromium 146. The node-pty ABI is whatever `@electron/rebuild` computes for this Electron — never hardcode the ABI number.
- `@xterm/addon-serialize` is pinned to `0.14.0` (the verified version; the PTY-vite specialist's `^0.13.0` guess is superseded).

---

## 2. Repo / file layout

```
switchboard/
├─ package.json
├─ electron.vite.config.ts
├─ electron-builder.yml
├─ tsconfig.json
├─ build/
│  ├─ entitlements.mac.plist
│  └─ assets/
│     ├─ trayTemplate.png         # 16×16 black+alpha
│     ├─ trayTemplate@2x.png      # 32×32
│     └─ icon.icns
├─ scripts/
│  └─ switchboard-hook            # bash hook forwarder (installed to ~/.switchboard/bin)
├─ src/
│  ├─ shared/
│  │  ├─ protocol.ts              # wire message types + frame constants (daemon ↔ client)
│  │  ├─ ipc.ts                   # main ↔ renderer IPC channel names + payload types
│  │  └─ status.ts                # State enum, DEFAULT_MARKERS, marker compile helpers
│  ├─ daemon/
│  │  ├─ index.ts                 # entry: bind socket, spawn-arbiter, run loop (NO electron import)
│  │  ├─ server.ts                # UDS server, per-connection framer, subscribe routing
│  │  ├─ frame.ts                 # length-prefixed frame encode/decode (CONTROL/DATA)
│  │  ├─ session.ts               # one PTY + ring buffer + status detector
│  │  ├─ ring.ts                  # capped byte ring buffer
│  │  ├─ status-detector.ts       # SessionStatus state machine (Tier 2) + hook ingest (Tier 1)
│  │  ├─ hooks-server.ts          # separate UDS for Claude Code hook script (hooks.sock)
│  │  └─ lock.ts                  # connectOrSpawn / flock arbitration (client side helper too)
│  ├─ main/
│  │  ├─ index.ts                 # GUI entry: single-instance, window, tray, hotkey, daemon mgr
│  │  ├─ daemon-manager.ts        # connectOrSpawn from client, socket client, reconnect/backoff
│  │  ├─ daemon-spawn.ts          # detached spawn (ELECTRON_RUN_AS_NODE)
│  │  ├─ window.ts                # BrowserWindow creation, dark theme, titlebar
│  │  ├─ tray.ts                  # menu-bar tray + menu rebuild
│  │  ├─ hotkey.ts                # global shortcut register + fallback chain
│  │  ├─ notifications.ts         # transition → macOS Notification, coalescing
│  │  ├─ fs-picker.ts             # ipcMain handlers: listDirs / pickDirNative / session:start
│  │  └─ theme.ts                 # nativeTheme bridge
│  ├─ preload/
│  │  └─ index.ts                 # contextBridge: window.sb (sessions/io), window.sbFs, window.sbApp
│  └─ renderer/
│     ├─ index.html
│     ├─ main.tsx                 # React root
│     ├─ store.ts                 # Zustand store: sessions, focus, zoom-per-tile, view
│     ├─ daemon-client.ts         # renderer-side: subscribe to main's session bridge
│     ├─ App.tsx                  # routes Overview ↔ Focus, mounts top bars + portals
│     ├─ styles/
│     │  ├─ theme.css             # CSS vars, dark default
│     │  └─ xterm-overrides.css
│     └─ components/
│        ├─ TopBarOverview.tsx    # "new session" bar (name + path + picker)
│        ├─ FolderPicker.tsx      # in-app dir browser + native escape hatch
│        ├─ OverviewGrid.tsx      # tile grid
│        ├─ Tile.tsx              # tile chrome: name, color, status badge, X button, host div
│        ├─ FocusView.tsx         # full-size focused terminal host + FocusNavBar
│        ├─ FocusNavBar.tsx       # name + left/right arrows + click-name dropdown
│        ├─ SessionDropdown.tsx   # jump-to-any-tile menu
│        ├─ StatusBadge.tsx       # working/idle/blocked/exited pill
│        ├─ TerminalView.tsx      # stable xterm wrapper (forwardRef + imperative handle)
│        └─ TerminalManager.ts    # singleton: holds the live Terminal instances by sessionId
└─ out/                           # electron-vite output
   ├─ main/index.js
   ├─ main/daemon.js              # daemon bundle lands here (see §4)
   ├─ preload/index.js
   └─ renderer/...
```

### Component tree (renderer)

```
<App>
 ├─ <TerminalManagerProvider>            // owns all live Terminal instances (outside React reconciliation)
 ├─ view === 'overview':
 │   ├─ <TopBarOverview>                 // [+ New session] → opens <FolderPicker>
 │   │    └─ <FolderPicker> (modal)      // in-app dir list + "Browse in Finder…" + Cancel
 │   └─ <OverviewGrid>
 │        └─ <Tile> ×N                    // name, <StatusBadge>, color stripe, ✕ close, zoom ± , host <div>
 └─ view === 'focus':
     └─ <FocusView>
          ├─ <FocusNavBar>                // ‹ name ▾ ›  (arrows cycle, name opens <SessionDropdown>)
          │    └─ <SessionDropdown>
          └─ <div id="focus-host">        // the focused terminal's element is re-parented here
```

The actual `Terminal` DOM subtrees are owned by `TerminalManager`, not by React. `<Tile>` and `<FocusView>` render empty host `<div>`s; the manager imperatively `appendChild`s the right terminal element into whichever host is active (see §5).

---

## 3. Daemon design

The daemon is a headless Node process. **It must not `import 'electron'`.** It owns all PTYs and the scrollback. It exposes two Unix sockets: the main protocol socket and a separate hooks socket.

### 3.1 Process model

- **Runtime:** the Electron binary run as plain Node via `ELECTRON_RUN_AS_NODE=1`. Same ABI as the client → node-pty built once.
- **Detached spawn** (from the client's main process, `src/main/daemon-spawn.ts`):

```ts
import { spawn } from 'node:child_process'
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const SB_HOME = path.join(os.homedir(), '.switchboard')

export function daemonEntryPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar', 'out', 'main', 'daemon.js')
    : path.join(__dirname, '../main/daemon.js')   // out/main during dev
}

export function spawnDaemon() {
  fs.mkdirSync(SB_HOME, { recursive: true })
  const logFd = fs.openSync(path.join(SB_HOME, 'daemon.log'), 'a')
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DAEMON: '1' }
  const child = spawn(process.execPath, [daemonEntryPath()], {
    detached: true,                  // setsid → new session leader; survives client exit
    stdio: ['ignore', logFd, logFd], // real fd for crash logs; never a pipe to parent
    env,
    cwd: SB_HOME,
  })
  child.unref()                      // do not hold the event loop / quit-wait on it
  return child.pid
}
```

Why each piece: `detached` makes the daemon a session leader so PTYs are *its* children, not the client's → quitting/crashing the client leaves terminals alive. `stdio` to a log file (not a pipe) keeps the daemon untethered while preserving crash logs. `unref()` lets Electron exit independently.

- **Env hygiene (two-way):**
  - The **GUI entry** (`src/main/index.ts`) does `delete process.env.ELECTRON_RUN_AS_NODE` at the very top, before anything else — otherwise a parent that set it (e.g. launching from inside Claude Code) boots the client headless with no window. This is a real, reported bug class.
  - The **daemon** scrubs `ELECTRON_RUN_AS_NODE` and `SWITCHBOARD_DAEMON` from every PTY's env, or `node`/`npx`/`claude` invoked inside the terminal misbehave:
    ```ts
    const shellEnv = { ...process.env }
    delete shellEnv.ELECTRON_RUN_AS_NODE
    delete shellEnv.SWITCHBOARD_DAEMON
    ```

### 3.2 Socket paths

```
~/.switchboard/daemon.sock   # main protocol (client ↔ daemon)
~/.switchboard/hooks.sock     # Claude Code hook script → daemon (Tier 1 status)
~/.switchboard/daemon.lock    # flock arbitration
~/.switchboard/daemon.log     # daemon stdout/stderr
~/.switchboard/daemon.pid     # written for kill/debug only — NEVER used for liveness
~/.switchboard/bin/switchboard-hook   # installed hook forwarder
```

macOS UDS path limit is ~104 chars; `~/.switchboard/daemon.sock` is comfortably short. (Sandbox/MAS note in §8.)

### 3.3 Race-free "spawn if absent" (the socket is the source of truth)

Implemented in `src/main/daemon-manager.ts` (client side) using `src/daemon/lock.ts` helpers. The pidfile is never consulted for liveness.

```
connectOrSpawn():
  for attempt in 1..MAX (e.g. 50, ~5s budget):
    try: return await connect(daemon.sock)         # live daemon → done
    catch ECONNREFUSED | ENOENT:
      if not tryFlock(daemon.lock):                # proper-lockfile, exclusive
        await backoff(); continue                  # someone else is spawning; retry connect
      try:
        try: c = await connect(daemon.sock); return c   # racing winner already up
        catch: {}
        unlinkIfExists(daemon.sock)                # ECONNREFUSED on existing file = stale → remove
        spawnDaemon()                              # §3.1
        await waitForSocket(daemon.sock, 4000)     # poll-connect until it accepts
        return await connect(daemon.sock)
      finally: releaseFlock(daemon.lock)
  throw new Error('daemon unreachable')
```

Correctness invariants:
- `flock` guarantees exactly one spawner even on double-launch; the OS releases it if the holder dies (no stale-lock deadlock).
- **The daemon itself is the ultimate arbiter:** on startup it `unlink`s a stale `daemon.sock` then `listen`s; if `listen` throws `EADDRINUSE` against a *live* socket it means another daemon won the race → it logs and `process.exit(0)`.
- `ECONNREFUSED` on an existing socket file = dead daemon (safe to unlink + respawn). `ENOENT` = never started.

### 3.4 Wire protocol

**One frame format for everything.** Big-endian `u32` length prefix, then a `u8` type tag, then payload.

```
┌──────────┬─────────┬──────────────────────────┐
│ len: u32 │ type:u8 │ payload (len-1 bytes)     │   len = 1 + payloadLen
└──────────┴─────────┴──────────────────────────┘
type 0x01 CONTROL → payload = UTF-8 JSON
type 0x02 DATA    → payload = [ sessionId: 16 bytes ][ raw PTY bytes … ]
```

Rationale: control stays human-debuggable JSON; PTY output stays zero-copy raw bytes (no base64 inflation, no UTF-8 round-trip corruption of partial multibyte runs); one parser, one backpressure path. `sessionId` is a 16-byte UUID (binary) so DATA routing needs no JSON parse.

`src/daemon/frame.ts` exposes:
```ts
export const FRAME_CONTROL = 0x01
export const FRAME_DATA = 0x02
export function encodeControl(obj: unknown): Buffer
export function encodeData(sessionId: string /*uuid*/, bytes: Buffer): Buffer
// Streaming decoder accumulates partial frames across socket chunks:
export class FrameDecoder {
  push(chunk: Buffer): void
  onControl: (json: any) => void
  onData: (sessionId: string, bytes: Buffer) => void
}
```

#### CONTROL message shapes (`src/shared/protocol.ts`)

Client → daemon:
```jsonc
{ "t": "create",    "id": "uuid", "name": "api", "color": "#7aa2f7",
  "shell": "/bin/zsh", "args": [], "cols": 120, "rows": 30, "cwd": "/path", "env": { } }
{ "t": "write",     "id": "uuid", "data": "ls\r" }     // small writes only; large pastes use a DATA frame
{ "t": "resize",    "id": "uuid", "cols": 120, "rows": 30 }
{ "t": "close",     "id": "uuid" }                      // kill this one session
{ "t": "list" }
{ "t": "subscribe", "id": "uuid", "replay": true }      // stream live + replay scrollback; idempotent
{ "t": "unsubscribe","id": "uuid" }
{ "t": "rename",    "id": "uuid", "name": "worker", "color": "#bb9af7" }  // metadata only
{ "t": "shutdown" }                                     // graceful: kill all PTYs, unlink sock, exit
```

Daemon → client:
```jsonc
{ "t": "sessions", "sessions": [
    { "id": "uuid", "name": "api", "color": "#7aa2f7", "shell": "/bin/zsh",
      "cwd": "/path", "cols": 120, "rows": 30, "alive": true, "status": "working",
      "exitCode": null, "createdAt": 1750300000000 } ] }
{ "t": "created",  "id": "uuid", "session": { /* same shape as above */ } }
{ "t": "status",   "id": "uuid", "status": "blocked", "prev": "working" }
{ "t": "exit",     "id": "uuid", "code": 0, "signal": null }
{ "t": "error",    "id": "uuid|null", "message": "…" }
{ "t": "replay-begin", "id": "uuid" }   // followed by DATA frame(s), then replay-end
{ "t": "replay-end",   "id": "uuid" }
```

- **Keystrokes** (`write`) ride in JSON (tiny). **Large pastes** (> 1 KB) are sent as a DATA frame to avoid JSON-escaping a multi-KB string.
- **PTY output** is always DATA frames. On `subscribe` with `replay:true`, the daemon emits `replay-begin` → DATA frame(s) of the ring snapshot → `replay-end`, then continues live DATA.

#### Backpressure (mandatory — naive impls OOM here)

Daemon → socket: honor `socket.write()===false` by pausing the source PTY; resume on `'drain'`.
```ts
session.pty.onData((chunk) => {
  const ok = socket.write(encodeData(session.id, Buffer.from(chunk, 'binary')))
  if (!ok) session.pty.pause()
})
socket.on('drain', () => session.pty.resume())
```
Coalesce small chunks with `socket.cork()/uncork()` within a `setImmediate` when sessions are busy. Client → daemon writes are tiny; still honor `write()===false` on huge pastes.

### 3.5 Scrollback ring buffer + replay

Per-session capped byte ring (`src/daemon/ring.ts`), default 512 KB (configurable; bound = tile count × budget):

```ts
export class Ring {
  private buf: Buffer[] = []
  private bytes = 0
  constructor(private cap = 512 * 1024) {}
  push(chunk: Buffer) {
    this.buf.push(chunk); this.bytes += chunk.length
    while (this.bytes > this.cap) this.bytes -= this.buf.shift()!.length  // drop WHOLE chunks only
  }
  snapshot(): Buffer { return Buffer.concat(this.buf) }
}
```

**Replay safety (the critical detail):** raw PTY bytes carry relative state (cursor moves, alt-screen, SGR). A head-truncated ring can begin mid-escape-sequence. Mitigations, applied on the client right before writing the replay snapshot:

```ts
// client attach handler, on replay-begin → DATA → replay-end
term.reset()                       // clean slate
term.write('\x1b[!p\x1b[2J\x1b[H') // soft reset + clear + home: a clipped head sequence can't poison the screen
term.write(replayBytes)            // the ring snapshot
// then live DATA frames continue
```

The ring only ever drops *whole* chunks, so truncation lands on a chunk boundary, and the leading soft-reset neutralizes any partial sequence that survives at the head. No headless xterm in the daemon for v1 (see Decision log). If reconnect artifacts ever appear in practice, the escape hatch is a per-session headless `Terminal` + `@xterm/addon-serialize` in the daemon producing a self-contained snapshot string — gated behind a flag, not built now.

### 3.6 Status state machine + marker list

Two tiers; hooks authoritative. Lives in `src/daemon/status-detector.ts` (+ `src/shared/status.ts` for shared types/markers).

States: `working | idle | blocked | exited`. Inputs: (a) node-pty `onExit`, (b) per-chunk marker match on a cleaned tail window, (c) idle timer, (d) Tier-1 hook events.

**ANSI cleaning** (every chunk, before matching): `strip-ansi` + extra CSI/OSC strip, then keep a rolling 4 KB tail (the spinner line and permission menu are within one screenful).

```ts
import stripAnsi from 'strip-ansi'
const OSC  = /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g
const CTRL = /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-PR-TZcf-ntqry=><~]/g
const clean = (s: string) => stripAnsi(s.replace(OSC, '').replace(CTRL, ''))
```

**Default markers (user-editable in settings; compiled with a try/catch guard so a bad regex can't crash the daemon):**
```ts
export const DEFAULT_MARKERS = {
  working: [
    /·\s*esc to interrupt\s*\)/i,          // primary, stable suffix of the spinner line
    /\(\s*\d+s\b[^)]*\btokens\b/i,         // corroborating "(12s · ↑ 1.4k tokens …)"
  ],
  // BLOCKED requires a decision phrase; a bare numbered menu alone is only corroboration.
  blockedQuestion: /Do you want|Allow .* to |proceed\?/i,
  blockedMenu:     /❯\s*\d+\.|(?:1\.\s*Yes)/,
}
```
**Never match the spinner verb** — Claude Code rotates 184+ verbs and they are user-customizable since v2.1.23. Anchor on `esc to interrupt` and the token counter only.

Timing constants: `IDLE_AFTER_MS = 2500`, `WORKING_DEBOUNCE_MS = 400`.

Transition rules:
- `working`: a working marker seen → refresh `lastWorkingSeen`, set `working`. Demote to `idle` only via the idle timer once redraws stop.
- `blocked`: a decision phrase present → `blocked`. **`blocked` is sticky/silent** — the idle timer must NOT demote it (a pending menu produces no further output). It clears only on new meaningful output (spinner → `working`, or fresh prompt → `idle`). *This silent-menu stickiness is the single rule that distinguishes BLOCKED from IDLE without hooks.*
- `idle`: inferred default — prompt shown, no working marker within debounce, no pending menu, no output for `IDLE_AFTER_MS`. Never positively matched (prompt chrome is the least stable thing).
- `exited`: from `onExit`; **terminal and absorbing** — ignore trailing buffered output once exited.

**Tier 1 (authoritative) ingest** via `hooks.sock`: map hook `notification_type` → state. `permission_prompt` → `blocked`; `idle_prompt` / `stop` → `idle`; `session_end` corroborates `exited`. Reconciliation: **when hook and parse disagree, the hook wins.** Per session, if no hook event has ever arrived, rely on Tier 2. The hook script (`scripts/switchboard-hook`, installed to `~/.switchboard/bin`) reads event JSON on stdin (carries `session_id`) and forwards it to `hooks.sock`:
```bash
#!/usr/bin/env bash
payload="$(cat)"
printf '%s' "$payload" | nc -U "$HOME/.switchboard/hooks.sock" 2>/dev/null
exit 0   # never block Claude Code
```
The daemon maps the Claude `session_id` → its terminal session id. (Correlation v1: when creating a Claude session, inject `SWITCHBOARD_SESSION=<uuid>` into the PTY env and have the hook script include it; if absent, fall back to matching by `cwd`/most-recent-active.)

Every transition emits a `status` CONTROL frame to subscribed clients (always), which the renderer uses for badges and the main process uses for "needs you" notifications (§6.4).

### 3.7 Lifecycle semantics

| Action | Terminals | Mechanism |
|---|---|---|
| Quit / crash client | **LIVE** | PTYs are children of the detached daemon. |
| Restart daemon (tray) | **KILLED** (confirmation-gated) | Client sends `{t:"shutdown"}`; daemon SIGHUPs each PTY, flushes log, unlinks sockets, exits; client re-runs `connectOrSpawn()`. |
| Close one tile (✕) | that one killed | `{t:"close", id}` → daemon kills the process group `process.kill(-pty.pid, 'SIGKILL')` after a SIGHUP grace. |

Surviving terminals across a daemon *upgrade* is explicitly out of scope (the only real options are tmux-under-PTY or SCM_RIGHTS fd-passing; not built).

---

## 4. node-pty + electron-vite

### 4.1 Keep node-pty external; build the daemon as a second `main` input

electron-vite v5 auto-externalizes `dependencies`, but we **also** add an explicit `external` for node-pty as belt-and-suspenders, and we add the daemon as a **second input under `main`** so one `electron-vite build` emits both `out/main/index.js` and `out/main/daemon.js` with shared externalization.

`electron.vite.config.ts`:
```ts
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const NATIVE_EXTERNAL = ['node-pty']

export default defineConfig({
  main: {
    build: {
      externalizeDeps: true,            // v5 default; explicit insurance
      rollupOptions: {
        input: {
          index:  resolve(__dirname, 'src/main/index.ts'),
          daemon: resolve(__dirname, 'src/daemon/index.ts'),
        },
        external: NATIVE_EXTERNAL,
        output: { entryFileNames: '[name].js' },   // out/main/index.js, out/main/daemon.js
      },
    },
  },
  preload: {
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts') } } },
  },
  renderer: {
    plugins: [react()],                 // @xterm/* are bundled here; do NOT externalize them
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } } },
  },
})
```

Rules:
- Load node-pty with a **bare** `require('node-pty')` / dynamic `import('node-pty')` — never a path into the `.node`; its own loader finds `build/Release/*.node`. Bundlers leave bare external requires intact.
- **Lazy-load node-pty in the daemon** (`await import('node-pty')` on first `create`), so the socket server is listening in <100 ms at daemon boot.

### 4.2 Native rebuild strategy

`package.json` scripts:
```jsonc
{
  "main": "out/main/index.js",
  "scripts": {
    "dev":        "electron-vite dev",
    "build":      "electron-vite build",
    "rebuild":    "electron-rebuild -f -w node-pty",
    "postinstall":"electron-rebuild -f -w node-pty",
    "pack":       "electron-vite build && electron-builder --dir",
    "dist":       "electron-vite build && electron-builder"
  }
}
```
- `@electron/rebuild` reads the installed Electron version, fetches matching headers, and compiles node-pty for the **Electron ABI** (which the daemon shares via `ELECTRON_RUN_AS_NODE`). `-w node-pty` scopes the rebuild (fast). Requires Xcode Command Line Tools on dev/CI.
- Leave electron-builder's `npmRebuild` at default `true` so packaged builds also get a correctly-built binary.
- **Universal (arm64 + x64):** build on a native arm64 runner and a native x64 runner in CI and produce per-arch DMGs (the reliable path). Single-machine `--universal` merge of `.node` files is possible but fragile; prefer per-arch runners.

### 4.3 electron-builder packaging

`electron-builder.yml`:
```yaml
appId: com.switchboard.app
asar: true
asarUnpack:
  - "**/node_modules/node-pty/**"     # .node cannot load from inside asar → unpack
files:
  - "out/**/*"                         # includes out/main/daemon.js (plain JS, stays in asar)
  - "package.json"
npmRebuild: true
mac:
  target:
    - target: dmg
      arch: [arm64, x64]
  hardenedRuntime: true
  gatekeeperAssess: false
  entitlements: build/entitlements.mac.plist
  entitlementsInherit: build/entitlements.mac.plist
  extendInfo:
    NSUserNotificationAlertStyle: alert
```

`build/entitlements.mac.plist` (required because the daemon is the Electron binary run as node under hardened runtime):
```xml
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
```
Verify after build with `codesign -dv` on the unpacked `node_modules/node-pty/build/Release/*.node` — electron-builder 26 signs unpacked `.node` files automatically; confirm it did.

---

## 5. Renderer

### 5.1 State model (`src/renderer/store.ts`, Zustand)

```ts
type Status = 'working' | 'idle' | 'blocked' | 'exited'
interface SessionMeta {
  id: string; name: string; color: string;
  cwd: string; shell: string;
  status: Status; alive: boolean; exitCode: number | null; createdAt: number;
}
interface UIState {
  sessions: Record<string, SessionMeta>;   // mirror of daemon truth, kept via `sessions`/`status`/`exit`
  order: string[];                           // tile order (creation order; user-reorderable later)
  view: 'overview' | 'focus';
  focusedId: string | null;
  zoom: Record<string, number>;              // PER-TILE font size, independent, persisted
  pickerOpen: boolean;
}
```
- `zoom[id]` is the per-tile `fontSize`. Independent per tile. Defaults: `TILE_FONT_SIZE = 8`, `FOCUS_FONT_SIZE = 14`. Persisted to disk (userData) so zoom survives restarts.
- The store is a **mirror** of daemon truth: the client is stateless across restarts and re-derives everything from `{t:"list"}` + replay. Daemon `sessions`/`created`/`status`/`exit` frames patch the store.

### 5.2 `TerminalManager` (singleton, outside React)

Holds the live `Terminal` instances so React re-renders never recreate or orphan them.

```ts
class TerminalManager {
  private entries = new Map<string, { term: Terminal; fit: FitAddon; webgl: WebglAddon | null }>()

  ensure(id: string, initialFontSize: number, io: { onData; onResize }): Terminal { /* create once */ }
  reparent(id: string, host: HTMLElement) {
    const e = this.entries.get(id)!; const el = e.term.element
    if (el && el.parentElement !== host) host.appendChild(el)   // physical move preserves buffer+scroll
    requestAnimationFrame(() => this.fit(id))
  }
  fit(id: string) {
    const e = this.entries.get(id)!; const el = e.term.element
    if (el && el.offsetWidth > 0 && el.offsetHeight > 0) e.fit.fit()   // guard zero-size/hidden
  }
  setFontSize(id: string, size: number) {
    const e = this.entries.get(id)!
    e.term.options.fontSize = size
    this.fit(id)
    e.webgl?.clearTextureAtlas()           // GHOSTING FIX — invalidate atlas after metric change
    e.term.refresh(0, e.term.rows - 1)     // force full repaint (atlas clear alone can leave stale rows)
  }
  enableWebgl(id: string, on: boolean) { /* load+refresh, or dispose+refresh; see below */ }
  write(id: string, bytes: string) { this.entries.get(id)!.term.write(bytes) }
  dispose(id: string) { const e = this.entries.get(id); e?.webgl?.dispose(); e?.term.dispose(); this.entries.delete(id) }
}
```

### 5.3 `TerminalView` (stable wrapper — `src/renderer/components/TerminalView.tsx`)

React renders only an empty host `<div>`; the `Terminal` lives in a ref, created once per `sessionId`, never recreated by re-renders. Zoom / renderer-swap / re-parent are imperative methods on a `forwardRef` handle. Key handler defaults to passthrough.

```tsx
term.attachCustomKeyEventHandler((e) => {
  if (e.type !== 'keydown') return true
  const mod = e.metaKey || e.ctrlKey
  // App chord allowlist ONLY — everything else falls through to the PTY:
  if (mod && e.shiftKey && e.key === 'ArrowRight') { app.cycle(+1);  return false }
  if (mod && e.shiftKey && e.key === 'ArrowLeft')  { app.cycle(-1);  return false }
  if (mod && e.key === 'Escape')                   { app.toOverview(); return false }
  // Copy/paste: let xterm's built-ins run (Cmd+C/V mac, Ctrl+Shift+C/V linux) → return true.
  // Ctrl+C, "/", "/new", arrows, esc → return true → reach Claude/shell untouched.
  return true
})
```
**Default is `return true`** — this is what guarantees typing `/new` inside Claude just types `/new` and never creates a tile. Only the explicit modifier chords above are swallowed. Never bind a bare letter. Electron menu accelerators must not overlap these chords (the menu would steal the key before xterm sees it) — register app-level menu items without overlapping accelerators.

### 5.4 Per-tile independent zoom, no ghosting

Zoom mutates `fontSize` (never CSS `transform: scale()` — scaling resamples the glyph atlas at the wrong pixel size, which *is* the ghosting/smearing, plus desyncs mouse/selection and PTY dims). After changing `fontSize`: `fit()` → `webgl?.clearTextureAtlas()` → `term.refresh(0, rows-1)`. The atlas clear is the documented fix for the WebGL post-font-change ghosting (xterm.js #3280); it's a no-op on the DOM renderer (`webgl` is null) but the universal sequence is safe either way. `term.onResize` then pushes new cols/rows to the PTY (single source of truth). Nuclear fallback if a Chromium build still ghosts: dispose + recreate the `WebglAddon` (heavier; gate behind a flag).

### 5.5 Overview grid + focus transition (re-parent the same instance)

Each `<Tile>` renders a host `<div>`; on mount it calls `manager.reparent(id, hostEl)` and `manager.enableWebgl(id, false)` (DOM renderer, `fontSize = zoom[id]`, small `scrollback: 200`). Clicking a tile sets `view='focus'`, `focusedId=id`; `<FocusView>` mounts `#focus-host`, then:
```ts
manager.reparent(id, focusHost)       // move the SAME element; buffer/scroll preserved
manager.enableWebgl(id, true)         // upgrade to GPU for the big view
manager.setFontSize(id, zoom[id] ?? FOCUS_FONT_SIZE)
```
On blur (back to overview): `manager.enableWebgl(id, false)` (dispose the GL context — only the focused term may hold one, or contexts leak/exhaust), re-parent back to the tile host, restore tile font size. All `fit()` calls run inside `requestAnimationFrame` after layout settles, guarded against zero-size hosts. Animate opacity/position during the transition, never `transform: scale()` on the terminal wrapper.

**Many-tile performance:**
- DOM renderer for all tiles (no WebGL context cap).
- Small font (7–9) + small viewport = few painted spans.
- **Pause off-screen tiles:** an `IntersectionObserver` on tile hosts buffers incoming PTY bytes client-side for scrolled-out tiles and flushes on scroll-into-view (biggest win at 30 tiles — parser cost, not paint, is the bottleneck).
- `scrollback: 200` for tiles, `1000+` only for the focused terminal.
- Debounce re-fit to one `fit()` per animation frame via a shared `ResizeObserver`.

### 5.6 Focus view nav bar + dropdown

`<FocusNavBar>`: ` ‹  [color dot] Name ▾  › `.
- `‹` / `›` cycle `focusedId` through `order` (wrap-around); also bound to `Cmd+Shift+Arrow` chords (§5.3).
- Clicking the **Name** opens `<SessionDropdown>` listing every session (color dot + name + `<StatusBadge>`); selecting one jumps focus to it (re-parent + WebGL swap as in §5.5).
- The name is editable inline (double-click → text field) → sends `{t:"rename", id, name}`.

### 5.7 New-session bar + in-app folder picker + native escape hatch

`<TopBarOverview>` has a **`+ New session`** button → opens `<FolderPicker>` (modal, in-renderer, no second OS window):
- Fields: **Name** (text) and **Path**. Path is chosen via the in-app directory browser.
- **In-app browser:** rows from `window.sbFs.listDirs(dir)` (main lists subdirs via `fs.readdir({withFileTypes})`, dotfolders hidden, sorted). Each row: drill-in (navigate) and a distinct **"Start here"** affordance. `..` navigates up.
- **Native escape hatch:** **"Browse in Finder…"** button → `window.sbFs.pickDirNative()` → `dialog.showOpenDialog(win, {properties:['openDirectory','createDirectory']})`. Passing `win` makes it a **sheet** attached to the window (not a free-floating window).
- **Auto-start on select:** both "Start here" and the Finder selection immediately call `window.sbFs.startSession({name, color, folder})` → main validates the dir and sends `{t:"create"}` to the daemon → returns `sessionId` → picker closes, store adds the session, view switches to focus on it.
- **Cancel** closes with no session created.
- New sessions get an auto-assigned color from a palette (user-editable later via rename).

### 5.8 Status badges, colors, names

- `<StatusBadge>` renders a pill keyed off `SessionMeta.status`: `working` (animated/blue), `idle` (gray), `blocked` (amber, attention), `exited` (red, shows exit code). Updated by `status`/`exit` frames.
- Per-tile **color** is a left stripe on the tile and the dot in the nav bar/dropdown.
- Per-tile **name** shows in the tile header and the focus nav bar; editable inline; persisted via `rename`.

---

## 6. Main process

`src/main/index.ts` is the GUI entry. **First line: `delete process.env.ELECTRON_RUN_AS_NODE`** (prevent headless boot). Then single-instance, then `whenReady`.

### 6.1 Daemon lifecycle (`daemon-manager.ts`)
- On boot: `connectOrSpawn()` (§3.3) **async, off the first-paint path**. Render the dashboard shell immediately; stream session state in as the socket connects. Don't `await` the daemon before showing the window.
- Maintain the socket client; subscribe to sessions the UI shows. On socket `close`/`error`, reconnect with exponential backoff and re-issue `list` + `subscribe` (subscribe is idempotent → safe to retry). Because the daemon is the source of truth, the client re-derives all state.
- Bridge daemon CONTROL/DATA frames to the renderer over IPC (DATA → `sb:data` with sessionId + bytes; status/exit/sessions → typed channels).
- **Restart daemon:** send `{t:"shutdown"}`, await close, `connectOrSpawn()` again. Confirmation-gated in the tray ("This will close all N terminal sessions").

### 6.2 IPC bridge — preload contextBridge surface (`src/preload/index.ts`)

Renderer runs `contextIsolation:true, nodeIntegration:false, sandbox:true`. No `fs`/`node-pty` ever exposed. Three namespaces:

```ts
contextBridge.exposeInMainWorld('sb', {
  // session control (→ daemon via main)
  listSessions: () => ipcRenderer.invoke('sb:list'),
  createSession: (o: {name; color; folder; shell?}) => ipcRenderer.invoke('sb:create', o),
  closeSession: (id: string) => ipcRenderer.invoke('sb:close', id),
  rename: (id, name, color) => ipcRenderer.invoke('sb:rename', { id, name, color }),
  write: (id, data) => ipcRenderer.send('sb:write', { id, data }),
  resize: (id, cols, rows) => ipcRenderer.send('sb:resize', { id, cols, rows }),
  subscribe: (id) => ipcRenderer.send('sb:subscribe', id),
  restartDaemon: () => ipcRenderer.invoke('sb:restart-daemon'),
  // streams (daemon → renderer)
  onData: (cb: (id: string, bytes: Uint8Array) => void) => ipcRenderer.on('sb:data', (_e, m) => cb(m.id, m.bytes)),
  onStatus: (cb) => ipcRenderer.on('sb:status', (_e, m) => cb(m)),
  onExit: (cb)   => ipcRenderer.on('sb:exit',   (_e, m) => cb(m)),
  onSessions: (cb) => ipcRenderer.on('sb:sessions', (_e, m) => cb(m)),
})
contextBridge.exposeInMainWorld('sbFs', {
  listDirs: (dir: string) => ipcRenderer.invoke('fs:listDirs', dir),
  pickDirNative: () => ipcRenderer.invoke('fs:pickDirNative'),
  startSession: (o) => ipcRenderer.invoke('session:start', o),
})
contextBridge.exposeInMainWorld('sbApp', {
  onFocusSession: (cb: (id: string) => void) => ipcRenderer.on('focus-session', (_e, id) => cb(id)),
  setTheme: (s: 'system'|'light'|'dark') => ipcRenderer.invoke('theme:set', s),
  onThemeChanged: (cb) => ipcRenderer.on('theme:changed', (_e, dark) => cb(dark)),
})
```

### 6.3 Tray (`tray.ts`)
- Template icon `build/assets/trayTemplate.png` (16×16 black+alpha) + `@2x` (32×32). `icon.setTemplateImage(true)`. Keep a module-level `tray` ref (GC kills the icon otherwise).
- UX: **left-click toggles the window, right-click pops the menu** (so don't call `setContextMenu`; use `tray.on('click', toggle)` + `tray.on('right-click', () => tray.popUpContextMenu(menu))`).
- Menu (rebuilt on daemon-connection change to enable/disable items):
  - `● Connected` / `○ Connecting…` (disabled header)
  - `Show Switchboard`
  - `Restart daemon` (confirmation-gated; disabled while a restart is in flight)
  - `Quit client (keep terminals running)` → `app.quit()`
  - `Quit & stop all terminals` → `shutdown` then quit

### 6.4 Notifications (`notifications.ts`)
- Raised by **main** via Electron `Notification`. Triggered by daemon `status` frames bridged to main.
- Fire only on "needs you" edges: `working→blocked` ("Claude needs a decision"), `working→idle` ("Claude is done"), and `→exited` only if `exitCode !== 0`. Never on `idle→working` / `blocked→working`.
- Gate: don't notify for the session currently focused in a visible window. Coalesce per session (ignore repeats within 5 s).
- `n.on('click', …)` → `showAndFocus(win)` + `win.webContents.send('focus-session', id)`. **Click-to-focus only fires reliably in a code-signed build** — must be tested in a signed build, not `electron .`.
- If the client window is closed but the daemon runs, transitions are queued in the daemon and replayed on reconnect (v1). The hook script may optionally `osascript -e 'display notification'` as a closed-client backstop.

### 6.5 Global shortcut (`hotkey.ts`)
- Default **`CommandOrControl+F3`** (as required). Always check `register()`'s boolean (it silently fails if the combo is taken — F3 is Mission Control on modern Macs). Fallback chain + in-app rebind banner:
```ts
const FALLBACKS = ['CommandOrControl+F3', 'CommandOrControl+Shift+F3', 'CommandOrControl+Alt+Space']
```
- `will-quit` → `globalShortcut.unregisterAll()`.
- `toggleWindow`: if visible+focused → `hide()`, else `showAndFocus`. `showAndFocus` does `restore()` if minimized, `show()`, `app.dock?.show()`, then **`app.focus({steal:true})` before `win.focus()`** (window-only focus does not foreground the app on macOS).

### 6.6 Single-instance (`index.ts`)
```ts
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_e, argv) => { const w = getWindow(); w ? showAndFocus(w) : createWindow() })
  app.whenReady().then(bootstrap)
}
```
Acquired before `whenReady`. A CLI folder path passed to a second launch arrives in `argv` (handle to start a session). Prevents double-connecting to the daemon.

### 6.7 Window config + dark theme (`window.ts`, `theme.ts`)
```ts
new BrowserWindow({
  width: 1440, height: 900, minWidth: 900, minHeight: 600,
  show: false,                                   // show on 'ready-to-show' → no white flash
  backgroundColor: nativeTheme.shouldUseDarkColors ? '#16181d' : '#ffffff',
  titleBarStyle: 'hiddenInset',                  // keep traffic lights, hide bar → edge-to-edge dashboard
  trafficLightPosition: { x: 16, y: 18 },
  webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true,
                    preload: path.join(__dirname, '../preload/index.js') },
})
win.once('ready-to-show', () => win.show())
```
- `window-all-closed`: on macOS **do not quit** (tray app); intercept `win.on('close')` to `hide()` instead of destroy (fast reopen) unless `isQuitting`. `activate` re-shows/creates.
- Dark theme: `nativeTheme.themeSource` (`system` default; user override). Renderer uses CSS `prefers-color-scheme`; main forwards `nativeTheme.on('updated')` → `theme:changed`. Custom top bar is `-webkit-app-region: drag` with `no-drag` children; leave ~80px clear on the left for traffic lights. **No `vibrancy`** behind terminal tiles (washes out xterm contrast); solid dark base.
- Cold start <5s: `show:false`→`ready-to-show` with matching `backgroundColor`; never `await` the daemon before first paint; lazy-import heavy modules at point of use; keep ASAR on (only node-pty unpacked); lazy-mount xterm instances (don't construct all tiles' Terminals on first paint — instantiate as tiles enter the viewport); do **not** preemptively `disableHardwareAcceleration` (it hurts xterm).

---

## 7. Build order / milestones + riskiest items

### Milestones (each independently runnable)

1. **Skeleton + native pipeline.** electron-vite project, the config in §4.1, scripts in §4.2, `postinstall` rebuild. Verify `npm run dev` opens a window and `npm run dist` produces a signed DMG with `node-pty` unpacked (`codesign -dv` the `.node`). *Exit:* empty window in dev and packaged.
2. **Daemon + protocol, headless.** `daemon/index.ts` binds `daemon.sock`, frame codec, `create`/`write`/`resize`/`close`/`list`/`subscribe`/`exit`, ring buffer + replay, backpressure. Test with a CLI harness (no UI). *Exit:* spawn a zsh, stream bytes, reconnect replays scrollback.
3. **connectOrSpawn + lifecycle.** Detached spawn, flock arbitration, daemon-as-arbiter, reconnect/backoff. *Exit:* kill client → terminals survive; relaunch → re-attaches; double-launch → one daemon.
4. **Single live terminal in renderer.** `TerminalView` + `TerminalManager`, full key passthrough, fit→resize→PTY, copy/paste. *Exit:* type in a focused xterm wired through main↔daemon; `/new` types literally.
5. **Overview grid + focus + re-parent + per-tile zoom.** DOM tiles, WebGL on focus, re-parent same instance, zoom with atlas-clear (no ghosting), IntersectionObserver pause. *Exit:* 10 tiles live, focus/blur preserves buffer, independent zoom crisp.
6. **New-session bar + folder picker** (in-app + native sheet + auto-start + cancel). *Exit:* create a session at a chosen folder, auto-focus.
7. **Status detection.** Tier 2 parser + state machine; Tier 1 hooks socket + installer for `~/.claude/settings.json` + `switchboard-hook`. Badges. *Exit:* working/idle/blocked/exited reflect a real Claude session.
8. **macOS shell.** Tray, hotkey (with fallback/rebind), single-instance, notifications on "needs you" edges, dark theme, hidden-inset titlebar, hide-on-close. *Exit:* full UX, signed build, click-to-focus notification works.
9. **Polish/perf.** Cold-start measurement (<5s), 30-tile stress, zoom/font persistence, color/name persistence, error states.

### Riskiest items + mitigations

| Risk | Mitigation |
|---|---|
| **node-pty ABI / prebuild coverage for Electron 41 arm64+x64.** | Don't rely on prebuilds — `@electron/rebuild` from source in `postinstall` + CI; require Xcode CLT. Per-arch CI runners for universal. Fallback fork: `@homebridge/node-pty-prebuilt-multiarch` (verify API parity + ABI before adopting). |
| **WebGL ghosting after font/zoom change.** | `clearTextureAtlas()` + `refresh(0, rows-1)` after every `fontSize` change; WebGL only on the focused term; dispose-and-recreate addon as flagged nuclear fallback. Verify on the target Chromium (issue #3280 has regressed before). |
| **WebGL context exhaustion in the grid.** | DOM renderer for all tiles; WebGL reserved for one focused term; dispose GL on blur. |
| **Detached daemon not actually surviving / holding the parent.** | `detached:true` + `stdio` to a log fd (never a pipe) + `child.unref()`. Test client-kill survival explicitly in milestone 3. |
| **`ELECTRON_RUN_AS_NODE` leak (both directions).** | `delete` it at the top of the GUI entry; scrub it + `SWITCHBOARD_DAEMON` from every PTY env. |
| **Backpressure OOM on chatty sessions.** | `socket.write()===false` → `pty.pause()`; `'drain'` → `pty.resume()`; capped ring. |
| **Replay corrupting xterm state.** | Ring drops whole chunks only; client prepends `\x1b[!p\x1b[2J\x1b[H` after `term.reset()` before writing the snapshot. |
| **Status false transitions (dynamic spinner verbs, drifting prompts).** | Never match the verb; anchor on `esc to interrupt` + token counter; BLOCKED-sticky rule; hooks authoritative; markers user-editable with try/catch compile. Self-corrects within one idle cycle. |
| **Notification click-to-focus needs code signing.** | Test in signed builds in CI; document that unsigned dev builds won't fire `click`. |
| **Hotkey F3 collides with Mission Control.** | Check `register()` boolean; fallback chain; in-app rebind banner. |
| **Cold start >5s with many tiles.** | Don't await daemon before paint; lazy-mount xterm per-tile; ASAR; defer heavy requires. Measure in milestone 9. |
| **React orphaning the xterm DOM node.** | `TerminalManager` owns instances outside React; components render only empty host divs; re-parent imperatively. |

---

## 8. Open questions for the user

1. **Electron version final call.** This design pins **41.2.1** (the more-corroborated stable). One specialist cited 42.4.1. If you want 42.x, we must verify a node-pty rebuild against it in CI before committing — confirm which line you want to ship on.
2. **Mac App Store / sandbox?** If yes, the Unix sockets must move from `~/.switchboard/` into the app-group container path. This changes socket-path resolution throughout the daemon and client. Default assumption: **non-sandboxed Developer-ID distribution.** Confirm.
3. **Claude session ↔ terminal-session correlation.** v1 injects `SWITCHBOARD_SESSION=<uuid>` into the PTY env and has the hook script echo it back; fallback is `cwd` matching. Is it acceptable to install/modify `~/.claude/settings.json` (to register the Notification/Stop/SessionEnd hooks) on the user's behalf, with consent? If not, status detection runs Tier 2 only.
4. **Hooks installation consent + global vs per-project.** Should Switchboard write hooks to the global `~/.claude/settings.json`, or per-project `.claude/settings.json`? Global is simpler and covers all sessions.
5. **Scrollback budget.** Default 512 KB/session raw ring. At a target of (say) 30–50 tiles that's ~16–25 MB. Acceptable, or do you want a lower cap / a "deep scrollback" opt-in per tile?
6. **Closed-client notifications.** v1 queues transitions in the daemon and replays on reconnect (no toasts while the UI is closed, aside from the optional hook-script `osascript` backstop). Do you want a persistent menu-bar agent that can raise notifications even when the main window/app is fully closed? That's a larger addition.
7. **Tile uniformity.** Overview uses "fit-by-dimensions" (each tile shows the real terminal at a small font, possibly different cols/rows per tile). Do you instead want every tile to show a uniform logical grid (e.g. 80×24, font scaled to fit)? The former is the default.
8. **Default shell / Claude launch.** Should a new session launch the user's `$SHELL` (and the user types `claude`), or auto-run `claude` in the chosen folder? Auto-running `claude` makes status detection and the "needs you" notifications immediately useful.