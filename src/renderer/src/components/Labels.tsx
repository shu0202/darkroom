import { useEffect, useRef, useState } from 'react'
import { STOCKS, stockFor, stockMatches, stockOf, type FilmStock } from '../lib/stocks'
import FilmArt from './FilmBox'

const POPOVER_WIDTH = 280

// The same label always gets the same color
function labelStyle(label: string): React.CSSProperties {
  let h = 0
  for (const c of label.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return { '--hue': h % 360 } as React.CSSProperties
}

const sameLabel = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/**
 * The labels as chips. With `max`, only the first `max` show, then a "+N" chip that lists all of
 * them on hover and calls `onMore` on click.
 */
export function LabelChips({
  labels,
  max,
  onMore
}: {
  labels?: string[]
  max?: number
  onMore?(e: React.MouseEvent<HTMLButtonElement>): void
}): React.JSX.Element | null {
  if (!labels?.length) return null
  const shown = max !== undefined ? labels.slice(0, max) : labels
  const more = labels.length - shown.length
  return (
    <span className="chips">
      {shown.map((l) => (
        <span key={l} className="chip" style={labelStyle(l)}>
          {l}
        </span>
      ))}
      {more > 0 && (
        <button className="chip more" title={labels.join(' · ')} aria-label={`${more} more: ${labels.slice(shown.length).join(', ')}`} onClick={onMore}>
          +{more}
        </button>
      )}
    </span>
  )
}

interface PopoverProps {
  title: string
  labels: string[]
  /** Labels used on other folders, offered as suggestions */
  known: string[]
  at: { x: number; y: number }
  onChange(labels: string[]): void
  onClose(): void
}

export function LabelPopover({ title, labels, known, at, onChange, onClose }: PopoverProps): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const add = (raw: string): void => {
    const label = raw.trim().replace(/\s+/g, ' ')
    setDraft('')
    if (label && !labels.some((l) => sameLabel(l, label))) onChange([...labels, label])
  }
  const remove = (label: string): void => onChange(labels.filter((l) => l !== label))

  // A folder has one film stock: picking one replaces the old stock label, picking it again clears it
  const current = stockFor(labels)
  const pickStock = (stock: FilmStock): void => {
    const rest = labels.filter((l) => !stockOf(l))
    onChange(stock.id === current?.id ? rest : [stock.label, ...rest])
  }

  // Typing filters the stocks too; the selected one stays visible
  const stocks = STOCKS.filter((s) => s.id === current?.id || stockMatches(s, draft))

  const query = draft.trim().toLowerCase()
  const suggestions = known
    .filter((k) => !labels.some((l) => sameLabel(l, k)) && k.toLowerCase().includes(query))
    .slice(0, 12)

  // Keep the popover inside the window
  const style = {
    left: Math.max(8, Math.min(at.x, window.innerWidth - POPOVER_WIDTH - 8)),
    top: Math.max(8, Math.min(at.y, window.innerHeight - 400)),
    width: POPOVER_WIDTH
  }

  return (
    <div ref={ref} className="popover" style={style} role="dialog" aria-label={`Labels for ${title}`}>
      <div className="muted small popover-head" title={title}>
        Labels · {title}
      </div>
      <div className="chips editable">
        {labels.map((l) => (
          <span key={l} className="chip" style={labelStyle(l)}>
            {l}
            <button className="icon" aria-label={`Remove ${l}`} onClick={() => remove(l)}>
              ×
            </button>
          </span>
        ))}
        <input
          autoFocus
          value={draft}
          maxLength={40}
          placeholder={labels.length ? 'Add…' : 'Add a label…'}
          aria-label="New label"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add(draft)
            } else if (e.key === 'Backspace' && !draft && labels.length) {
              remove(labels[labels.length - 1])
            }
          }}
        />
      </div>
      {suggestions.length > 0 && (
        <div className="chips">
          {suggestions.map((s) => (
            <button key={s} className="chip suggestion" style={labelStyle(s)} onClick={() => add(s)}>
              + {s}
            </button>
          ))}
        </div>
      )}
      <div className="muted small">Film stock</div>
      {stocks.length === 0 && <div className="muted small">No film stock matches “{draft.trim()}”</div>}
      <div className="stocks">
        {stocks.map((s) => (
          <button
            key={s.id}
            className={s.id === current?.id ? 'stock selected' : 'stock'}
            title={s.id === current?.id ? `${s.label} (click to remove)` : s.label}
            aria-pressed={s.id === current?.id}
            onClick={() => pickStock(s)}
          >
            <FilmArt stock={s} />
          </button>
        ))}
      </div>
    </div>
  )
}
