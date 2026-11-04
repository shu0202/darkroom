import { useEffect, useRef } from 'react'
import type { EditParams } from '../../../shared/edits'

export interface Snapshot {
  id: number
  name: string
  params: EditParams
  /** Small JPEG data URL of the edited photo when the snapshot was taken */
  thumb?: string
}

interface Props {
  /** Top row: the photo as it opened */
  original: { name: string; thumb: string; params: EditParams }
  snapshots: Snapshot[]
  history: string[]
  index: number
  onGoTo(index: number): void
  /** Makes a snapshot (or the original) the current state, as a new undo step named `label` */
  onApply(params: EditParams, label: string): void
  onSnapshot(): void
  onDeleteSnapshot(id: number): void
}

/** Snapshots above, undo steps below, like Photoshop's History panel. Click a row to go back to it. */
export default function HistoryPanel({
  original,
  snapshots,
  history,
  index,
  onGoTo,
  onApply,
  onSnapshot,
  onDeleteSnapshot
}: Props): React.JSX.Element {
  const listRef = useRef<HTMLOListElement>(null)
  const currentRef = useRef<HTMLLIElement>(null)

  // Keep the current step visible by scrolling the list only, never the panel around it
  useEffect(() => {
    const list = listRef.current
    const item = currentRef.current
    if (!list || !item) return
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight
  }, [index, history.length])

  return (
    <div className="history">
      <ol className="history-list" ref={listRef}>
        <li>
          <button className="history-row" onClick={() => onApply(original.params, original.name)} title="Go back to the photo as it opened">
            <img className="history-thumb" src={original.thumb} alt="" draggable={false} />
            <span className="history-label">{original.name}</span>
          </button>
        </li>
        {snapshots.map((s) => (
          <li key={s.id} className="history-snap">
            <button className="history-row" onClick={() => onApply(s.params, s.name)}>
              {s.thumb ? <img className="history-thumb" src={s.thumb} alt="" draggable={false} /> : <span className="history-thumb" />}
              <span className="history-label">{s.name}</span>
            </button>
            <button className="icon history-delete" aria-label={`Delete ${s.name}`} title="Delete snapshot" onClick={() => onDeleteSnapshot(s.id)}>
              ×
            </button>
          </li>
        ))}
        <li className="history-divider" role="separator" />
        {history.map((label, i) => (
          <li key={i} ref={i === index ? currentRef : undefined}>
            <button
              className={['history-row', 'step', i === index && 'current', i > index && 'undone'].filter(Boolean).join(' ')}
              aria-current={i === index ? 'step' : undefined}
              onClick={() => onGoTo(i)}
            >
              <span className="history-label">{label}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="history-foot">
        <button className="icon" onClick={onSnapshot} aria-label="New snapshot" title="New snapshot of the current state">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
            <path d="M4 8h3l1.5-2h7L17 8h3v11H4z" strokeLinejoin="round" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
        </button>
      </div>
    </div>
  )
}
