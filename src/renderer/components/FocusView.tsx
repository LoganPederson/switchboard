import { useStore, FOCUS_FONT } from '../store'
import { TerminalView } from './TerminalView'
import { FocusNavBar } from './FocusNavBar'

export function FocusView(): React.JSX.Element | null {
  const focusedId = useStore((s) => s.focusedId)
  const fontSize = useStore((s) => (focusedId ? (s.zoom[focusedId] ?? FOCUS_FONT) : FOCUS_FONT))

  if (!focusedId) return null
  return (
    <div className="focus">
      <FocusNavBar sessionId={focusedId} />
      <div className="focus__stage">
        {/* key on focusedId so cycling remounts for the new session (old unmount disables its WebGL) */}
        <TerminalView key={focusedId} id={focusedId} fontSize={fontSize} focused webgl />
      </div>
    </div>
  )
}
