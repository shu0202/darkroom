import { useEffect, useRef, useState } from 'react'
import type { FolderEntry } from '../../../shared/types'
import type { FolderDropProps } from '../lib/drag'

/** At most this many items in the path: "…" and the last folders */
const MAX_ITEMS = 3

interface Props {
  trail: FolderEntry[]
  /** The folder under a dragged photo, to highlight it */
  over: string | null
  dropProps(dir: string): FolderDropProps
  onGo(dir: string): void
}

/**
 * The folder path in the toolbar. A deep path shows "… / parent / current"; "…" opens a menu with
 * the hidden folders. Every folder takes dropped photos, the hidden ones too.
 */
export default function Trail({ trail, over, dropProps, onGo }: Props): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const hidden = trail.length > MAX_ITEMS ? trail.slice(0, -(MAX_ITEMS - 1)) : []
  const shown = hidden.length ? trail.slice(-(MAX_ITEMS - 1)) : trail

  useEffect(() => {
    if (!open) return
    const close = (e: Event): void => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [open])

  const crumb = (t: FolderEntry, current: boolean): React.JSX.Element => (
    <button
      className={over === t.path ? 'link drop-target' : 'link'}
      disabled={current}
      title={t.path}
      onClick={() => onGo(t.path)}
      {...dropProps(t.path)}
    >
      {t.name}
    </button>
  )

  return (
    <nav className="trail" aria-label="Folder path">
      {hidden.length > 0 && (
        <div className="trail-more" ref={ref}>
          <button
            className={open ? 'link open' : 'link'}
            aria-expanded={open}
            aria-label={`Parent folders: ${hidden.map((t) => t.name).join(', ')}`}
            title={hidden.map((t) => t.name).join(' / ')}
            onClick={() => setOpen((o) => !o)}
          >
            …
          </button>
          {open && (
            <div className="trail-menu" role="menu">
              {hidden.map((t, i) => (
                <button
                  key={t.path}
                  role="menuitem"
                  className={over === t.path ? 'drop-target' : undefined}
                  style={{ paddingLeft: 10 + i * 12 }}
                  onClick={() => {
                    setOpen(false)
                    onGo(t.path)
                  }}
                  {...dropProps(t.path)}
                >
                  {t.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {shown.map((t, i) => (
        <span key={t.path}>
          {(i > 0 || hidden.length > 0) && <span className="sep">/</span>}
          {crumb(t, t === trail.at(-1))}
        </span>
      ))}
    </nav>
  )
}
