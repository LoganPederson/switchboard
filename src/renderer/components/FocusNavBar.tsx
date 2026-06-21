import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { StatusBadge } from './StatusBadge'
import { SessionDropdown } from './SessionDropdown'

export function FocusNavBar({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const session = useStore((s) => s.sessions[sessionId])
  const cycle = useStore((s) => s.cycle)
  const setView = useStore((s) => s.setView)
  const isFav = useStore((s) => (session ? s.favorites.some((f) => f.cwd === session.cwd && f.name === session.name) : false))
  const favorite = useStore((s) => s.favorite)
  const unfavorite = useStore((s) => s.unfavorite)
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  if (!session) return null

  return (
    <div className="focusbar">
      <button className="iconbtn" title="Overview (⌘↑)" onClick={() => setView('overview')}>
        ▦
      </button>
      <div className="focusbar__center" ref={wrapRef}>
        <button className="navarrow" title="Previous (⌘⇧←)" onClick={() => cycle(-1)}>
          ‹
        </button>
        <button className="focusbar__name" onClick={() => setOpen((v) => !v)}>
          <span className="tile__dot" style={{ background: session.color }} />
          <span className="focusbar__nametext">{session.name}</span>
          <span className="caret">▾</span>
        </button>
        <button className="navarrow" title="Next (⌘⇧→)" onClick={() => cycle(1)}>
          ›
        </button>
        {open && <SessionDropdown onPick={() => setOpen(false)} />}
      </div>
      <StatusBadge status={session.status} exitCode={session.exitCode} />
      <button
        className={`iconbtn focusbar__fav ${isFav ? 'is-fav' : ''}`}
        title={isFav ? 'Favorited — reopens on cold start. Click to remove.' : 'Favorite — reopen this project tile on cold start'}
        onClick={() =>
          isFav ? unfavorite(session.cwd, session.name) : favorite(session.cwd, session.name, session.color)
        }
      >
        {isFav ? '★' : '☆'}
      </button>
      <span className="focusbar__cwd" title={session.cwd}>
        {session.cwd}
      </span>
    </div>
  )
}
