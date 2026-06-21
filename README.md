# Switchboard

A zoomed-out **dashboard for many Claude Code terminal sessions** on macOS. See every
session at a glance as a grid of live tiles, click one to focus it full-size, and never
lose your terminals when you close the app — they run in a background daemon.

> Built with Electron + React + xterm.js + node-pty. Inspired by "mission control"–style
> dashboards.

![Switchboard — an overview grid of live Claude Code session tiles](docs/screenshot.png)

## Why it exists

When you run several Claude Code sessions at once, a normal terminal app makes you
hunt through tabs. Switchboard gives you:

- **A live overview grid** — every session rendered as a real terminal tile (name, color,
  status), updating in real time.
- **Click to focus** — one tile expands to the full window; click ▦ or ⌘↑ to go back.
- **Full keyboard pass-through** — everything you type reaches the shell/Claude untouched.
  Typing `/new` inside a Claude session just works; it does **not** create a tile.
- **Sessions that survive the app** — a detached daemon owns the PTYs, so quitting the
  Electron client leaves every terminal running. Reopen and reattach with full scrollback.
- **Status at a glance** — each tile shows `working` / `needs you` / `idle` / `exited`,
  with native notifications on the "needs you" / "done" edges.
- **Per-tile zoom** — independent font size per session, persisted, with no ghosting.
- **Favorites** — star a session (★) to save its folder, name, and color; favorited tiles
  reopen automatically on a cold start, so your go-to project sessions are always there.

## Install (Apple Silicon)

Switchboard is an unsigned hobby build (no Apple notarization), so macOS Gatekeeper warns on
first launch — you trust it the way you'd trust any code you build yourself.

1. Download the latest **`Switchboard-<version>-arm64.dmg`** from the
   [Releases](https://github.com/LoganPederson/switchboard/releases) page.
2. Open the `.dmg` and drag **Switchboard** into **Applications**.
3. On first launch, **right-click the app → Open** (once) to get past the "unidentified
   developer" prompt — or run
   `xattr -dr com.apple.quarantine /Applications/Switchboard.app`.

Prefer to build it yourself? See [Develop](#develop) and [Package](#package) below.

## Architecture

```
┌─────────────────────────────┐         Unix socket          ┌──────────────────────────┐
│  Electron client            │  ~/.switchboard/daemon.sock  │  Daemon (headless node)  │
│  ├─ main (window, tray,     │ <──────────────────────────> │  ├─ owns all node-pty    │
│  │   hotkey, notifications) │   framed protocol (len+type; │  │   PTYs (its children) │
│  ├─ preload (contextBridge) │   CONTROL json / DATA bytes) │  ├─ 512KB scrollback ring│
│  └─ renderer (React+xterm)  │                              │  └─ status state machine │
└─────────────────────────────┘                              └──────────────────────────┘
```

- **Daemon** — spawned **detached** (via the Electron binary run as Node,
  `ELECTRON_RUN_AS_NODE=1`) so it outlives the client. It owns every terminal, buffers
  recent output for replay, and tracks status. Closing the client just drops the socket.
- **Client** — connects to the daemon (spawning it race-free if absent), relays PTY I/O to
  the renderer, and renders the dashboard. Terminals are kept as live xterm instances
  **outside React** and reparented between the overview tile and the focus stage.

See `DESIGN.md` for the full design and `DECISIONS.md` for the resolved trade-offs.

## Develop

```bash
npm install            # also rebuilds node-pty against Electron's ABI (postinstall)
npm run dev            # electron-vite dev (HMR)
npm run typecheck      # tsc --noEmit
npm run build          # bundle main/daemon/preload/renderer into out/
```

## Package

```bash
npm run pack           # build + electron-builder --dir  (unsigned .app in dist/)
npm run dist           # build + electron-builder        (dmg)
```

Only `node-pty` is a runtime dependency (kept external and unpacked from the asar);
everything else is bundled. For a signed/notarized build, set a Developer ID identity.

## Tests

```bash
node scripts/daemon-test.cjs          # protocol: stream, survive client restart, replay
node scripts/daemon-survive-test.cjs run  &&  ... check <id>   # detached survival
npm run build && ./node_modules/.bin/esbuild src/daemon/status-detector.ts \
  --bundle --format=cjs --platform=node --outfile=/tmp/sb-detector.cjs \
  && node scripts/detector-unit.cjs   # status state machine (deterministic, 11 cases)
node scripts/hooks-test.cjs           # Tier-1 hooks drive status via hooks.sock
npm run smoke:pty                     # node-pty loads under Electron ABI
```

## Status detection

- **Tier 2 (default, zero-config)** — parses terminal output. Models the on-screen state
  (resets on clear/alt-screen) and detects the spinner by recency, so a stale `esc to
  interrupt` can't out-vote a later prompt. Heuristic — "mostly right".
- **Tier 1 (opt-in, precise)** — Settings → *Install hook* adds a forwarder to
  `~/.claude/settings.json` (with confirmation + backup) that reports `Notification` /
  `Stop` / `UserPromptSubmit` events to the daemon. Authoritative when installed.

## Keyboard

| Shortcut | Action |
|---|---|
| `⌘⇧→` / `⌘⇧←` | next / previous session (focus view) |
| `⌘↑` / `⌘Esc` | back to overview |
| `⌘ +` / `⌘ -` / `⌘ 0` | zoom focused tile in / out / reset |
| `⌘`-scroll | zoom focused tile |
| `⌘C` / `⌘V` | copy selection / paste |
| `⌥S` (global) | show / hide Switchboard |

Everything else passes straight through to the terminal.

## Tray (menu bar)

Show Switchboard · Restart daemon (closes all terminals, confirmed) · Quit client
(keep terminals running) · Quit & stop all terminals.
