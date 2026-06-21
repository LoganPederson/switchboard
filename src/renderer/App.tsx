import { useEffect, useState } from 'react'
import { useStore } from './store'
import { OverviewGrid } from './components/OverviewGrid'
import { FocusView } from './components/FocusView'
import { FolderPicker } from './components/FolderPicker'
import { SettingsModal } from './components/SettingsModal'

const params = new URLSearchParams(location.search)
const E2E = params.get('e2e') === '1'
const SHOT = params.get('shot')
let e2eStarted = false

export default function App(): React.JSX.Element {
  const order = useStore((s) => s.order)
  const view = useStore((s) => s.view)
  const focusedId = useStore((s) => s.focusedId)
  const connected = useStore((s) => s.connected)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  // Screenshot hook: open the picker for headless capture.
  useEffect(() => {
    if (SHOT === 'picker') setPickerOpen(true)
  }, [])

  // E2E smoke: once connected, auto-create a session and run a marker command so a
  // headless run can assert the full renderer<->daemon<->pty round-trip.
  useEffect(() => {
    if (!E2E || !connected || e2eStarted) return
    e2eStarted = true
    void (async () => {
      const home = await window.sbFs.homeDir()
      const names = ['alpha', 'beta', 'gamma']
      const colors = ['#7aa2f7', '#9ece6a', '#bb9af7']
      const ids: string[] = []
      for (let i = 0; i < 3; i++) {
        const id = await window.sb.createSession({ name: names[i], color: colors[i], cwd: home })
        ids.push(id)
        setTimeout(() => window.sb.write(id, `echo TILE_${names[i]}_OK; ls\r`), 500 + i * 150)
      }
      let seen = false
      window.sb.onData((did, bytes) => {
        if (did === ids[0] && !seen && new TextDecoder().decode(bytes).includes('TILE_alpha_OK')) {
          seen = true
          console.log('E2E_DATA_OK')
        }
      })
      console.log('GRID_READY n=' + ids.length)
      // switch to focus after a beat so a second screenshot shows the focus view
      setTimeout(() => useStore.getState().openFocus(ids[1]), 7000)
    })()
  }, [connected])

  const inFocus = view === 'focus' && !!focusedId

  return (
    <div className="app">
      <div className="topbar">
        <span
          className={`conn ${connected ? 'on' : 'off'}`}
          title={connected ? 'daemon connected' : 'connecting…'}
        />
        <span className="brand">Switchboard</span>
        {inFocus ? (
          <button className="btn" onClick={() => useStore.getState().setView('overview')}>
            ▦ Overview
          </button>
        ) : (
          <button className="btn" onClick={() => setPickerOpen(true)}>
            ＋ New
          </button>
        )}
        <span className="count">
          {order.length} session{order.length === 1 ? '' : 's'}
        </span>
        <button className="iconbtn topbar__gear" title="Settings" onClick={() => setSettingsOpen(true)}>
          ⚙
        </button>
      </div>
      <div className="stage">{inFocus ? <FocusView /> : <OverviewGrid />}</div>
      {pickerOpen && <FolderPicker onClose={() => setPickerOpen(false)} />}
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
