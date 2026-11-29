import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

// Collapsible panel sections of the edit view; the open / closed state is kept per viewer

interface FloatPos {
  x: number
  y: number
}

/** Where a section can float: `host` holds it while floating, dropping it on `dock` docks it again. */
interface Detach {
  host: HTMLElement | null
  dock: HTMLElement | null
}

/** Pointer travel before a press on the head becomes a drag, so a plain click still opens and closes it */
const DRAG_SLOP = 4
const FLOAT_WIDTH = 260

export function Section({
  title,
  onReset,
  actions,
  detach,
  hidden,
  onDock,
  children
}: {
  title: string
  onReset?: () => void
  /** More buttons in the head, before Reset (for example Auto) */
  actions?: React.ReactNode
  /** Lets the section be dragged out of the panel and moved around the editor */
  detach?: Detach
  /** Not shown in the panel; a floating section still shows */
  hidden?: boolean
  /** Called when a floating section is docked again */
  onDock?: () => void
  children: React.ReactNode
}): React.JSX.Element | null {
  const [open, setOpen] = useState(() => !closedSections().has(title))
  const [pos, setPos] = useState<FloatPos | null>(() => (detach ? floatingSections()[title] ?? null : null))
  const [overDock, setOverDock] = useState(false)
  const dragged = useRef(false)

  const toggle = (): void => {
    // The click that ends a drag must not also open or close the section
    if (dragged.current) {
      dragged.current = false
      return
    }
    const closed = closedSections()
    if (open) closed.add(title)
    else closed.delete(title)
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify([...closed]))
    } catch {
      // Storage is a convenience; the toggle still works without it
    }
    setOpen(!open)
  }

  const place = (next: FloatPos | null): void => {
    if (!next) onDock?.()
    setPos(next)
    const all = floatingSections()
    if (next) all[title] = next
    else delete all[title]
    try {
      localStorage.setItem(FLOATING_KEY, JSON.stringify(all))
    } catch {
      // As above
    }
  }

  // Show the panel as the drop target while a floating section is over it
  const dock = detach?.dock
  useEffect(() => {
    dock?.classList.toggle('dock-target', overDock)
  }, [dock, overDock])

  // Window listeners, not pointer capture: the section moves between the panel and the host while it is dragged
  const startDrag = (e: React.PointerEvent<HTMLElement>): void => {
    if (!detach?.host || e.button !== 0 || (e.target as HTMLElement).closest('.no-drag')) return
    const host = detach.host
    const box = e.currentTarget.closest('section')!.getBoundingClientRect()
    const grab = { x: e.clientX - box.left, y: e.clientY - box.top }
    const start = { x: e.clientX, y: e.clientY }
    let moved = false
    let last: FloatPos | null = null
    let over = false
    const onMove = (ev: PointerEvent): void => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_SLOP) return
      moved = true
      const r = host.getBoundingClientRect()
      last = {
        x: Math.round(Math.min(r.width - FLOAT_WIDTH, Math.max(0, ev.clientX - r.left - grab.x))),
        y: Math.round(Math.min(r.height - 40, Math.max(0, ev.clientY - r.top - grab.y)))
      }
      const d = detach.dock?.getBoundingClientRect()
      over = !!d && ev.clientX >= d.left && ev.clientX <= d.right && ev.clientY >= d.top && ev.clientY <= d.bottom
      setPos(last)
      setOverDock(over)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (!moved) return
      dragged.current = true
      // The click event may not follow (pointer up elsewhere), so do not keep swallowing clicks
      window.setTimeout(() => (dragged.current = false), 0)
      setOverDock(false)
      place(over ? null : last)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const floating = detach?.host && pos
  const section = (
    <section
      className={['edit-section', !open && 'closed', floating && 'floating'].filter(Boolean).join(' ')}
      style={floating ? { left: `min(${pos.x}px, calc(100% - ${FLOAT_WIDTH}px))`, top: `min(${pos.y}px, calc(100% - 40px))`, width: FLOAT_WIDTH } : undefined}
    >
      <div className={detach ? 'edit-section-head draggable' : 'edit-section-head'} onPointerDown={startDrag}>
        <h3>
          <button className="section-toggle" onClick={toggle} aria-expanded={open}>
            <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <path d="M2.5 4.5 6 8l3.5-3.5" />
            </svg>
            {title}
          </button>
        </h3>
        {actions}
        {/* Always rendered so the head keeps its height; hidden when the group is default */}
        <button
          className={onReset ? 'link small no-drag' : 'link small no-drag concealed'}
          onClick={onReset}
          disabled={!onReset}
          tabIndex={onReset ? undefined : -1}
          aria-hidden={!onReset}
        >
          Reset
        </button>
        {detach && (
          <button
            className="icon no-drag dock-button"
            onClick={() => place(floating ? null : { x: 24, y: 64 })}
            aria-label={floating ? `Dock ${title} in the panel` : `Float ${title}`}
            title={floating ? 'Put back in the panel (or drag it onto the panel)' : 'Float this panel (or drag it out)'}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
              {floating ? (
                <path d="M2.5 3.5h11v9h-11zM9.5 3.5v9" />
              ) : (
                <path d="M6.5 3.5h-4v9h9v-4M9 2.5h4.5V7M13.5 2.5 8 8" />
              )}
            </svg>
          </button>
        )}
      </div>
      {open && <div className="edit-section-body">{children}</div>}
    </section>
  )
  if (!floating) return hidden ? null : section
  return (
    <>
      {!hidden && <p className="muted small float-note">{title} floats over the photo. Drag it back here, or use its dock button.</p>}
      {createPortal(section, detach.host!)}
    </>
  )
}

/** A collapsible group inside a section (like Curve, Color Mixer and Color Grading in Lightroom) */
export function SubSection({
  title,
  onReset,
  children
}: {
  title: string
  onReset?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const id = `sub:${title}`
  const [open, setOpen] = useState(() => !closedSections().has(id))
  const toggle = (): void => {
    const closed = closedSections()
    if (open) closed.add(id)
    else closed.delete(id)
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify([...closed]))
    } catch {
      // Storage is a convenience; the toggle still works without it
    }
    setOpen(!open)
  }
  return (
    <div className={open ? 'sub-section' : 'sub-section closed'}>
      <div className="sub-section-head">
        <button className="sub-toggle" onClick={toggle} aria-expanded={open}>
          <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
            <path d="M2.5 4.5 6 8l3.5-3.5" />
          </svg>
          {title}
        </button>
        {onReset && (
          <button className="link small" onClick={onReset}>
            Reset
          </button>
        )}
      </div>
      {open && <div className="sub-section-body">{children}</div>}
    </div>
  )
}

const SECTIONS_KEY = 'darkroom.editor.closedSections'
const FLOATING_KEY = 'darkroom.editor.floatingSections'

/** Titles of the sections the user collapsed; kept per viewer in localStorage. */
function closedSections(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter((t): t is string => typeof t === 'string') : [])
  } catch {
    return new Set()
  }
}

/** Positions of the sections the user dragged out of the panel, by title. */
function floatingSections(): Record<string, FloatPos> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(FLOATING_KEY) ?? '{}')
    const out: Record<string, FloatPos> = {}
    if (raw && typeof raw === 'object')
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const p = v as Partial<FloatPos> | null
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) out[k] = { x: p.x!, y: p.y! }
      }
    return out
  } catch {
    return {}
  }
}

