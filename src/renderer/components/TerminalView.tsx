import { useEffect, useRef } from 'react'
import { terminalManager } from '../terminal/TerminalManager'
import { useStore, FOCUS_FONT } from '../store'

function zoomBy(id: string, delta: number): void {
  const st = useStore.getState()
  if (st.view !== 'focus') return
  st.setZoom(id, st.getZoom(id) + delta)
}

// Default is passthrough (return true) — this is what guarantees typing "/new" inside
// Claude just types "/new" and never triggers app behavior. Only explicit modifier
// chords below are swallowed.
function handleKey(id: string, e: KeyboardEvent): boolean {
  if (e.type !== 'keydown') return true
  const mod = e.metaKey || e.ctrlKey

  // Copy: Cmd+C only when there's a selection -> copy it (xterm has no built-in copy,
  // and its selection isn't a DOM selection so the menu's Copy role can't see it).
  // When there's NO selection, return true so Cmd+C still reaches the shell normally.
  if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'c') {
    if (terminalManager.hasSelection(id)) {
      window.sbApp.clipboardWrite(terminalManager.selection(id))
      return false
    }
    return true
  }
  // Paste: intentionally NOT handled here. xterm pastes natively from the 'paste'
  // event (driven by the Edit > Paste role); handling it here too caused a DOUBLE paste.
  // Per-tile zoom (focus view only): Cmd +/-/0.
  if (e.metaKey && (e.key === '=' || e.key === '+')) {
    zoomBy(id, 1)
    return false
  }
  if (e.metaKey && (e.key === '-' || e.key === '_')) {
    zoomBy(id, -1)
    return false
  }
  if (e.metaKey && e.key === '0') {
    if (useStore.getState().view === 'focus') useStore.getState().setZoom(id, FOCUS_FONT)
    return false
  }
  // Focus-view navigation chords.
  if (mod && e.shiftKey && e.key === 'ArrowRight') {
    useStore.getState().cycle(1)
    return false
  }
  if (mod && e.shiftKey && e.key === 'ArrowLeft') {
    useStore.getState().cycle(-1)
    return false
  }
  if (e.metaKey && (e.key === 'ArrowUp' || e.key === 'Escape')) {
    useStore.getState().setView('overview')
    return false
  }
  return true
}

export function TerminalView({
  id,
  fontSize,
  focused,
  webgl,
}: {
  id: string
  fontSize: number
  focused?: boolean
  webgl?: boolean
}): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = terminalManager.ensure(id, fontSize, {
      onData: (data) => window.sb.write(id, data),
      onResize: (cols, rows) => window.sb.resize(id, cols, rows),
    })
    term.attachCustomKeyEventHandler((e) => handleKey(id, e))
    terminalManager.reparent(id, host)
    window.sb.subscribe(id)

    const ro = new ResizeObserver(() => terminalManager.fit(id))
    ro.observe(host)

    // Cmd+scroll zoom (focus view only); guarded so tiles ignore it.
    const onWheel = (ev: WheelEvent): void => {
      if (!ev.metaKey) return
      ev.preventDefault()
      zoomBy(id, ev.deltaY < 0 ? 1 : -1)
    }
    host.addEventListener('wheel', onWheel, { passive: false })

    return () => {
      ro.disconnect()
      host.removeEventListener('wheel', onWheel)
      // Leaving this view: drop the GPU context (only the focused term may hold one).
      terminalManager.enableWebgl(id, false)
      // keep the terminal instance alive across unmounts
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => {
    requestAnimationFrame(() => terminalManager.enableWebgl(id, !!webgl))
  }, [id, webgl])

  useEffect(() => {
    terminalManager.setFontSize(id, fontSize)
  }, [id, fontSize])

  useEffect(() => {
    if (focused) terminalManager.focus(id)
  }, [id, focused])

  return <div className="term-host" ref={hostRef} />
}
