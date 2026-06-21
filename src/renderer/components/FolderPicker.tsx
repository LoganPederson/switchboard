import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { TILE_PALETTE } from '../../shared/protocol'
import type { DirEntry } from '../../shared/ipc'

function basename(p: string): string {
  if (!p) return ''
  const parts = p.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || p
}

export function FolderPicker({ onClose }: { onClose: () => void }): React.JSX.Element {
  const order = useStore((s) => s.order)
  const [name, setName] = useState('')
  const [touchedName, setTouchedName] = useState(false)
  const [color, setColor] = useState(TILE_PALETTE[order.length % TILE_PALETTE.length])
  const [runClaude, setRunClaude] = useState(true)
  const [cwd, setCwd] = useState('')
  const [parent, setParent] = useState<string | null>(null)
  const [entries, setEntries] = useState<DirEntry[]>([])
  const [busy, setBusy] = useState(false)

  async function load(dir?: string): Promise<void> {
    const res = await window.sbFs.listDirs(dir ?? '')
    setCwd(res.cwd)
    setParent(res.parent)
    setEntries(res.entries)
    if (!touchedName) setName(basename(res.cwd))
  }

  useEffect(() => {
    void window.sbFs.defaultDir().then((d) => load(d))
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function start(folder: string): Promise<void> {
    if (busy) return
    setBusy(true)
    const finalName = name.trim() || basename(folder)
    try {
      const id = await window.sb.createSession({ name: finalName, color, cwd: folder, runClaude })
      useStore.getState().openFocus(id)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  async function browseNative(): Promise<void> {
    const picked = await window.sbFs.pickDirNative()
    if (picked) await start(picked) // auto-start on native selection
  }

  return (
    <div className="modal__backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal__head">New session</div>

        <div className="modal__row">
          <label className="modal__label">Name</label>
          <input
            className="modal__input"
            value={name}
            placeholder={basename(cwd)}
            autoFocus
            onChange={(e) => {
              setTouchedName(true)
              setName(e.target.value)
            }}
          />
        </div>

        <div className="modal__row">
          <label className="modal__label">Color</label>
          <div className="swatches">
            {TILE_PALETTE.map((c) => (
              <button
                key={c}
                className={`swatch ${c === color ? 'sel' : ''}`}
                style={{ background: c }}
                onClick={() => setColor(c)}
                title={c}
              />
            ))}
          </div>
        </div>

        <div className="modal__row modal__row--folder">
          <label className="modal__label">Folder</label>
          <div className="picker">
            <div className="picker__path">
              <button
                className="iconbtn"
                disabled={!parent}
                onClick={() => parent && load(parent)}
                title="Up one level"
              >
                ↑
              </button>
              <span className="picker__cwd" title={cwd}>
                {cwd}
              </span>
            </div>
            <div className="picker__list">
              {entries.length === 0 && <div className="picker__empty">No subfolders here</div>}
              {entries.map((e) => (
                <div key={e.path} className="picker__item">
                  <button className="picker__name" onClick={() => void load(e.path)} title="Open folder">
                    <span className="picker__ico">▸</span>
                    {e.name}
                  </button>
                  <button className="picker__start" onClick={() => void start(e.path)} title={`Start in ${e.name}`}>
                    Start here
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        <label className="modal__check">
          <input
            type="checkbox"
            checked={runClaude}
            onChange={(e) => setRunClaude(e.target.checked)}
          />
          Run <code>claude</code> on start
        </label>

        <div className="modal__foot">
          <button className="btn" onClick={() => void browseNative()}>
            Browse in Finder…
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn--primary" disabled={busy} onClick={() => void start(cwd)}>
            Start in {basename(cwd) || 'folder'}
          </button>
        </div>
      </div>
    </div>
  )
}
