import { globalShortcut } from 'electron'

// Primary is ⌥S (Option+S): user-chosen, easy two-key reach, and free on their setup —
// ⌘Space is Spotlight, ⌥Space is Raycast, and F-keys collided with Mission Control / Show
// Desktop, so all of those are out. Fallbacks register in order only if the primary is taken.
const FALLBACKS = ['Alt+S', 'Control+Alt+S', 'Alt+Shift+S']

/**
 * Register a global show/hide hotkey. Returns the accelerator that actually registered
 * (or null if every candidate was taken), so the UI can surface a rebind hint.
 */
export function installHotkey(toggle: () => void): string | null {
  for (const accel of FALLBACKS) {
    try {
      if (globalShortcut.register(accel, toggle)) return accel
    } catch {
      /* try next */
    }
  }
  return null
}

export function uninstallHotkeys(): void {
  globalShortcut.unregisterAll()
}
