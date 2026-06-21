import { dialog, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { BIN_DIR, HOOK_SCRIPT_PATH } from '../shared/paths'

const CLAUDE_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json')

// Events we register. Notification -> blocked (needs you), Stop -> idle (done),
// UserPromptSubmit -> working. Kept minimal to avoid hook overhead in Claude.
const EVENTS = ['Notification', 'Stop', 'SubagentStop', 'UserPromptSubmit']

const HOOK_SCRIPT = `#!/usr/bin/env bash
# Switchboard Claude Code hook forwarder (installed by Switchboard).
# Reads the hook event JSON on stdin and forwards it (with the Switchboard session id)
# to the daemon's hooks socket. Never blocks Claude: exits fast, ignores all errors.
payload="$(cat | tr -d '\\n')"
sock="$HOME/.switchboard/hooks.sock"
[ -S "$sock" ] || exit 0
printf '{"sb":"%s","event":%s}\\n' "\${SWITCHBOARD_SESSION:-}" "$payload" | nc -N -U "$sock" 2>/dev/null
exit 0
`

interface HookEntry {
  type: string
  command: string
}
interface HookGroup {
  matcher?: string
  hooks: HookEntry[]
}
interface ClaudeSettings {
  hooks?: Record<string, HookGroup[]>
  [k: string]: unknown
}

function readSettings(): ClaudeSettings {
  try {
    return JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8')) as ClaudeSettings
  } catch {
    return {}
  }
}

function groupHasOurHook(g: HookGroup): boolean {
  return Array.isArray(g.hooks) && g.hooks.some((h) => h.command === HOOK_SCRIPT_PATH)
}

export function isInstalled(): boolean {
  const s = readSettings()
  if (!s.hooks) return false
  return EVENTS.some((ev) => (s.hooks?.[ev] ?? []).some(groupHasOurHook))
}

function writeHookScript(): void {
  fs.mkdirSync(BIN_DIR, { recursive: true })
  fs.writeFileSync(HOOK_SCRIPT_PATH, HOOK_SCRIPT, { mode: 0o755 })
  fs.chmodSync(HOOK_SCRIPT_PATH, 0o755)
}

export async function install(win: BrowserWindow | null): Promise<boolean> {
  const { response } = await dialog.showMessageBox(win ?? undefined!, {
    type: 'question',
    buttons: ['Cancel', 'Install hook'],
    defaultId: 1,
    cancelId: 0,
    title: 'Enable precise status detection',
    message: 'Install the Switchboard status hook into Claude Code?',
    detail:
      `This adds a small forwarder to ~/.claude/settings.json for the ` +
      `${EVENTS.join(', ')} events so Switchboard knows exactly when a session is ` +
      `working, needs you, or is done. A backup is written to settings.json.bak. ` +
      `You can remove it any time from Settings.`,
  })
  if (response !== 1) return false

  writeHookScript()

  const s = readSettings()
  // one-time backup
  try {
    if (fs.existsSync(CLAUDE_SETTINGS) && !fs.existsSync(`${CLAUDE_SETTINGS}.bak`)) {
      fs.copyFileSync(CLAUDE_SETTINGS, `${CLAUDE_SETTINGS}.bak`)
    }
  } catch {
    /* best effort */
  }

  s.hooks ??= {}
  for (const ev of EVENTS) {
    const arr = (s.hooks[ev] ??= [])
    if (!arr.some(groupHasOurHook)) {
      arr.push({ hooks: [{ type: 'command', command: HOOK_SCRIPT_PATH }] })
    }
  }

  fs.mkdirSync(path.dirname(CLAUDE_SETTINGS), { recursive: true })
  fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(s, null, 2) + '\n', 'utf8')
  return true
}

export function uninstall(): boolean {
  const s = readSettings()
  if (!s.hooks) return false
  for (const ev of EVENTS) {
    const arr = s.hooks[ev]
    if (!Array.isArray(arr)) continue
    s.hooks[ev] = arr
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => h.command !== HOOK_SCRIPT_PATH) }))
      .filter((g) => g.hooks.length > 0)
    if (s.hooks[ev].length === 0) delete s.hooks[ev]
  }
  if (Object.keys(s.hooks).length === 0) delete s.hooks
  fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(s, null, 2) + '\n', 'utf8')
  return true
}
