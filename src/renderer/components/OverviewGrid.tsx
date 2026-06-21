import { useStore } from '../store'
import { Tile } from './Tile'

export function OverviewGrid(): React.JSX.Element {
  const order = useStore((s) => s.order)
  const sessions = useStore((s) => s.sessions)

  if (order.length === 0) {
    return <div className="empty">No terminals yet — click “＋ New” above to start one.</div>
  }
  return (
    <div className="grid">
      {order.map((id) => {
        const s = sessions[id]
        return s ? <Tile key={id} session={s} /> : null
      })}
    </div>
  )
}
