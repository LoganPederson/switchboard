import { useEffect, useState } from 'react'

export function SettingsModal({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [installed, setInstalled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)

  async function refresh(): Promise<void> {
    setInstalled(await window.sbApp.hooksStatus())
  }

  useEffect(() => {
    void refresh()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function toggle(): Promise<void> {
    setBusy(true)
    try {
      if (installed) await window.sbApp.hooksUninstall()
      else await window.sbApp.hooksInstall()
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal__backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal__head">Settings</div>

        <div className="settings__section">
          <div className="settings__title">Precise status detection (Claude hooks)</div>
          <div className="settings__desc">
            Installs a small Claude Code hook so Switchboard knows exactly when a session is{' '}
            <em>working</em>, <em>needs you</em>, or is <em>done</em>. Without it, status is inferred
            heuristically from terminal output. Modifies <code>~/.claude/settings.json</code> (a
            backup is kept); you’ll be asked to confirm.
          </div>
          <div className="settings__row">
            <span className={`badge ${installed ? 'badge--working' : 'badge--idle'}`}>
              {installed === null ? 'checking…' : installed ? 'installed' : 'not installed'}
            </span>
            <button
              className="btn btn--primary"
              disabled={busy || installed === null}
              onClick={() => void toggle()}
            >
              {installed ? 'Remove hook' : 'Install hook'}
            </button>
          </div>
        </div>

        <div className="modal__foot">
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
