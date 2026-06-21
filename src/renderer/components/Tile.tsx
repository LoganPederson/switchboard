import { useState } from 'react'
import { useStore, TILE_FONT } from '../store'
import { TerminalView } from './TerminalView'
import { StatusBadge } from './StatusBadge'
import type { SessionInfo } from '../../shared/protocol'

export function Tile({ session }: { session: SessionInfo }): React.JSX.Element {
  const openFocus = useStore((s) => s.openFocus)
  const isFav = useStore((s) => s.favorites.some((f) => f.cwd === session.cwd && f.name === session.name))
  const favorite = useStore((s) => s.favorite)
  const unfavorite = useStore((s) => s.unfavorite)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(session.name)

  function toggleFav(e: React.MouseEvent): void {
    e.stopPropagation()
    if (isFav) unfavorite(session.cwd, session.name)
    else favorite(session.cwd, session.name, session.color)
  }

  function commitName(): void {
    setEditing(false)
    const name = draft.trim()
    if (name && name !== session.name) void window.sb.rename(session.id, name, session.color)
    else setDraft(session.name)
  }

  return (
    <div className="tile" style={{ borderTopColor: session.color }}>
      <div className="tile__bar">
        <span className="tile__dot" style={{ background: session.color }} />
        {editing ? (
          <input
            className="tile__nameinput"
            value={draft}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName()
              if (e.key === 'Escape') {
                setDraft(session.name)
                setEditing(false)
              }
            }}
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <span
            className="tile__name"
            title="Double-click to rename"
            onDoubleClick={(e) => {
              e.stopPropagation()
              setDraft(session.name)
              setEditing(true)
            }}
          >
            {session.name}
          </span>
        )}
        <StatusBadge status={session.status} exitCode={session.exitCode} />
        <button
          className={`tile__fav ${isFav ? 'is-fav' : ''}`}
          title={isFav ? 'Favorited — reopens on cold start. Click to remove.' : 'Favorite — reopen this project tile on cold start'}
          onClick={toggleFav}
        >
          {isFav ? '★' : '☆'}
        </button>
        <button
          className="tile__close"
          title="Close session"
          onClick={() => void window.sb.closeSession(session.id)}
        >
          ×
        </button>
      </div>
      <div className="tile__body">
        <TerminalView id={session.id} fontSize={TILE_FONT} webgl={false} />
        {/* transparent click-catcher: overview tiles are previews; click focuses them */}
        <div
          className="tile__overlay"
          onClick={() => openFocus(session.id)}
          title="Open"
        />
      </div>
    </div>
  )
}
