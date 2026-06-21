import type { Status } from '../../shared/protocol'

const LABEL: Record<Status, string> = {
  working: 'working',
  idle: 'idle',
  blocked: 'needs you',
  exited: 'exited',
}

export function StatusBadge({
  status,
  exitCode,
}: {
  status: Status
  exitCode?: number | null
}): React.JSX.Element {
  const text =
    status === 'exited' && exitCode != null && exitCode !== 0
      ? `exited ${exitCode}`
      : LABEL[status]
  return <span className={`badge badge--${status}`}>{text}</span>
}
