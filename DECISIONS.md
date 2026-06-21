# Switchboard — Decisions

Resolutions to the open questions from `DESIGN.md §8`, plus the locked version matrix.
These are defaults chosen for a personal, non-sandboxed macOS build; all are reversible.

## Version matrix (verified to exist on npm, 2026-06)

| Package | Version | Notes |
|---|---|---|
| electron | 42.4.1 | latest stable; node-pty ABI handled by `@electron/rebuild` |
| electron-vite | 5.0.0 | peer vite `^5\|\|^6\|\|^7` |
| vite | 7.3.5 | electron-vite peer cap is 7 (not 8) |
| @vitejs/plugin-react | 5.2.0 | peer vite includes `^7` (plugin-react 6 requires vite 8) |
| node-pty | 1.1.0 | **only** runtime `dependency`; external + asar-unpacked |
| @xterm/xterm | 6.0.0 | scoped package; unscoped `xterm` is forbidden |
| @xterm/addon-fit | 0.11.0 | |
| @xterm/addon-webgl | 0.19.0 | focused terminal only |
| @xterm/addon-serialize | 0.14.0 | reconnect-replay escape hatch (not used in v1) |
| react / react-dom | 19.2.7 | |
| zustand | 5.0.14 | renderer store (bundled) |
| strip-ansi | 7.2.0 | ESM; bundled into daemon |
| proper-lockfile | 4.1.2 | connectOrSpawn arbitration (bundled into main) |
| typescript | 6.0.3 | typecheck only (esbuild transpiles) |

Only `node-pty` is externalized; every other dep is bundled, so the packaged app
needs nothing in `node_modules` except the unpacked node-pty `.node`.

## Open-question resolutions

1. **Electron version** → ship on **42.4.1** (latest stable).
2. **Sandbox / Mac App Store** → **No**. Developer-ID style, non-sandboxed. Sockets live in `~/.switchboard/`.
3. **Claude status hooks / `~/.claude/settings.json`** → **Tier-2 PTY parsing is the zero-config default.** Tier-1 hooks (deterministic) are **opt-in** via an in-app toggle that asks for confirmation before writing the hook to `~/.claude/settings.json`.
4. **Hooks global vs per-project** → **global** (`~/.claude/settings.json`) when opted in.
5. **Scrollback budget** → **512 KB/session** raw ring (whole-chunk eviction). Per-tile "deep scrollback" opt-in deferred.
6. **Closed-client notifications** → v1 **queues transitions in the daemon and replays on reconnect**. Optional hook-script `osascript` backstop later. No always-on menu-bar agent in v1.
7. **Tile uniformity** → **fit-by-dimensions** (each tile shows the live terminal at a small font sized to the tile).
8. **New session: shell vs claude** → launches the user's **login interactive `$SHELL`** in the chosen folder, with a **"Run `claude` on start" checkbox (default ON)** in the new-session dialog.

## Naming / hotkey

- App name: **Switchboard** (`com.switchboard.app`).
- Global show/hide hotkey default: **`CommandOrControl+F3`** with a fallback chain
  (`+Shift+F3`, `Cmd+Alt+Space`) and an in-app rebind banner if registration fails
  (F3 is Mission Control on many Macs).
