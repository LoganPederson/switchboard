import { terminalManager } from './terminal/TerminalManager'
import { useStore } from './store'

/** Wire the preload event streams into the store + TerminalManager. Call once at startup. */
export function initDaemonClient(): void {
  const st = useStore.getState

  window.sb.onData((id, bytes) => terminalManager.write(id, bytes))
  window.sb.onReplay((m) => {
    if (m.phase === 'begin') terminalManager.softReset(m.id)
  })
  window.sb.onSessions((list) => st().setSessions(list))
  window.sb.onCreated((s) => st().upsert(s))
  window.sb.onStatus((m) => st().setStatus(m.id, m.status))
  window.sb.onExit((m) => st().setExit(m.id, m.code))
  window.sb.onClosed((id) => {
    terminalManager.dispose(id)
    st().remove(id)
  })
  window.sb.onRenamed((m) => st().applyRename(m.id, m.name, m.color))
  window.sb.onConnected((c) => st().setConnected(c))

  // Notification / hotkey click -> jump to that session.
  window.sbApp.onFocusSession((id) => st().openFocus(id))

  // Favorites: live updates + initial load.
  window.sbFav.onFavorites((list) => st().setFavorites(list))
  void window.sbFav.list().then((list) => st().setFavorites(list))

  // initial load (covers sessions that already existed before this client connected)
  void window.sb.listSessions().then((list) => st().setSessions(list))
}
