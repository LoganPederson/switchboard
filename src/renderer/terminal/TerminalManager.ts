import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'

// ESC built from char code so no raw control byte is embedded in source.
const ESC = String.fromCharCode(27)
// soft reset + clear + home: neutralizes any clipped escape at the head of a replay
const SOFT_RESET = `${ESC}[!p${ESC}[2J${ESC}[H`

export interface TermIO {
  onData: (data: string) => void
  onResize: (cols: number, rows: number) => void
}

const THEME = {
  background: '#16181d',
  foreground: '#c8ccd4',
  cursor: '#c8ccd4',
  cursorAccent: '#16181d',
  selectionBackground: '#283457',
  black: '#1a1b26',
  red: '#f7768e',
  green: '#9ece6a',
  yellow: '#e0af68',
  blue: '#7aa2f7',
  magenta: '#bb9af7',
  cyan: '#7dcfff',
  white: '#a9b1d6',
  brightBlack: '#414868',
  brightRed: '#f7768e',
  brightGreen: '#9ece6a',
  brightYellow: '#e0af68',
  brightBlue: '#7aa2f7',
  brightMagenta: '#bb9af7',
  brightCyan: '#7dcfff',
  brightWhite: '#c0caf5',
}

interface Entry {
  term: Terminal
  fit: FitAddon
  webgl: WebglAddon | null
  opened: boolean
}

/**
 * Owns every live xterm instance OUTSIDE React, so re-renders never recreate or
 * orphan a terminal. Components render empty host <div>s; the manager imperatively
 * reparents the right terminal element into whichever host is active.
 */
class TerminalManager {
  private entries = new Map<string, Entry>()
  private io = new Map<string, TermIO>()
  private pending = new Map<string, Uint8Array[]>()

  has(id: string): boolean {
    return this.entries.has(id)
  }

  ensure(id: string, fontSize: number, io: TermIO): Terminal {
    this.io.set(id, io)
    const existing = this.entries.get(id)
    if (existing) return existing.term

    const term = new Terminal({
      fontSize,
      fontFamily: 'Menlo, "SF Mono", Monaco, "Cascadia Mono", monospace',
      theme: THEME,
      cursorBlink: true,
      scrollback: 2000,
      allowProposedApi: true,
      macOptionIsMeta: true,
      scrollSensitivity: 3,
      fontWeight: '400',
      fontWeightBold: '600',
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.onData((d) => this.io.get(id)?.onData(d))
    term.onResize(({ cols, rows }) => this.io.get(id)?.onResize(cols, rows))

    this.entries.set(id, { term, fit, webgl: null, opened: false })

    const buf = this.pending.get(id)
    if (buf) {
      for (const b of buf) term.write(b)
      this.pending.delete(id)
    }
    return term
  }

  /** Move the SAME terminal element into a new host (preserves buffer + scroll). */
  reparent(id: string, host: HTMLElement): void {
    const e = this.entries.get(id)
    if (!e) return
    if (!e.opened) {
      e.term.open(host)
      e.opened = true
    } else if (e.term.element && e.term.element.parentElement !== host) {
      host.appendChild(e.term.element)
    }
    requestAnimationFrame(() => this.fit(id))
  }

  fit(id: string): void {
    const e = this.entries.get(id)
    if (!e || !e.opened) return
    const el = e.term.element
    if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
      try {
        e.fit.fit()
      } catch {
        /* transient zero-size during layout */
      }
    }
  }

  /** WebGL only for the focused terminal; DOM renderer for everything else. */
  enableWebgl(id: string, on: boolean): void {
    const e = this.entries.get(id)
    if (!e || !e.opened) return
    if (on && !e.webgl) {
      try {
        const addon = new WebglAddon()
        addon.onContextLoss(() => {
          addon.dispose()
          e.webgl = null
        })
        e.term.loadAddon(addon)
        e.webgl = addon
        e.term.refresh(0, e.term.rows - 1)
      } catch {
        e.webgl = null // GPU unavailable -> stay on DOM renderer
      }
    } else if (!on && e.webgl) {
      try {
        e.webgl.dispose()
      } catch {
        /* noop */
      }
      e.webgl = null
      e.term.refresh(0, e.term.rows - 1)
    }
  }

  /**
   * Per-tile zoom (focus view). Applied immediately so zoom feels instant.
   *
   * The ghost problem: Claude Code (Ink) renders in the MAIN buffer and redraws on every
   * SIGWINCH WITHOUT a full clear. fit() shrinks rows on zoom-IN, which synchronously scrolls
   * the old frame's top into scrollback; since Claude never clears, those stale rows stack as
   * ghost copies (verified: 5 zoom-in steps -> 5 box frames). Reflow can't avoid this while
   * keeping scrollback, so — matching the Windows build's accepted trade-off — we DROP scrollback
   * on zoom-in: trimming the buffer discards the rows the shrink just pushed up while leaving the
   * visible viewport frame untouched (no flicker, unlike term.clear() which blanks the frame).
   * Only on an actual row-shrink — zoom-OUT/no-op pushes nothing, so history is kept there.
   * (Claude's own async redraw repaints the viewport in place and doesn't scroll, so it adds no
   * scrollback ghost; verified with a fast-burst async-timing harness that the synchronous trim
   * is sufficient — no trailing trim needed.)
   *
   * Trim target is 1, NEVER 0: scrollback 0 makes maxLength === rows, pinning the buffer
   * permanently full, so the next redraw's CircularList recycle path dereferences an undefined
   * line and crashes the parser (verified). 1 leaves a spare slot. We clamp the restore to >=1
   * so a stray 0 can never re-arm that crash.
   *
   * WebGL glyphs are re-rasterized at the new size with clearTextureAtlas() (cheap, no GPU
   * context churn — the old dispose+recreate-per-step is what flooded "too many WebGL contexts").
   */
  setFontSize(id: string, size: number): void {
    const e = this.entries.get(id)
    if (!e) return
    if (e.term.options.fontSize === size) return

    const prevRows = e.term.rows
    e.term.options.fontSize = size
    this.fit(id) // synchronous local reflow; fires onResize -> pty.resize -> Claude redraws (async)

    if (e.term.rows < prevRows) {
      const prev = e.term.options.scrollback ?? 2000
      e.term.options.scrollback = 1
      e.term.options.scrollback = Math.max(1, prev)
    }

    try {
      e.term.clearTextureAtlas()
    } catch {
      /* no active atlas (DOM renderer) */
    }
    e.term.refresh(0, e.term.rows - 1)
  }

  write(id: string, bytes: Uint8Array): void {
    const e = this.entries.get(id)
    if (e) {
      e.term.write(bytes)
    } else {
      const b = this.pending.get(id) ?? []
      b.push(bytes)
      this.pending.set(id, b)
    }
  }

  softReset(id: string): void {
    const e = this.entries.get(id)
    if (!e) return
    e.term.reset()
    e.term.write(SOFT_RESET)
  }

  focus(id: string): void {
    this.entries.get(id)?.term.focus()
  }

  selection(id: string): string {
    return this.entries.get(id)?.term.getSelection() ?? ''
  }
  hasSelection(id: string): boolean {
    return this.entries.get(id)?.term.hasSelection() ?? false
  }
  paste(id: string, text: string): void {
    this.entries.get(id)?.term.paste(text)
  }

  dispose(id: string): void {
    const e = this.entries.get(id)
    if (!e) return
    try {
      e.webgl?.dispose()
      e.term.dispose()
    } catch {
      /* noop */
    }
    this.entries.delete(id)
    this.io.delete(id)
    this.pending.delete(id)
  }
}

export const terminalManager = new TerminalManager()
