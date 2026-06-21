import { useStore } from '../store'
import { StatusBadge } from './StatusBadge'

export function SessionDropdown({ onPick }: { onPick: () => void }): React.JSX.Element {
  const order = useStore((s) => s.order)
  const sessions = useStore((s) => s.sessions)
  const focus = useStore((s) => s.focus)
  const focusedId = useStore((s) => s.focusedId)

  return (
    <div className="dropdown">
      {order.map((id) => {
        const s = sessions[id]
        if (!s) return null
        return (
          <button
            key={id}
            className={`dropdown__item ${id === focusedId ? 'active' : ''}`}
            onClick={() => {
              focus(id)
              onPick()
            }}
          >
            <span className="tile__dot" style={{ background: s.color }} />
            <span className="dropdown__name">{s.name}</span>
            <StatusBadge status={s.status} exitCode={s.exitCode} />
          </button>
        )
      })}
    </div>
  )
}
