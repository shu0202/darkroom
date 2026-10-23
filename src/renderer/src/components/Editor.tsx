import { useCallback, useEffect, useRef, useState } from 'react'
import { defaultParams, sameParams, type ColorWheel, type EditParams } from '../../../shared/edits'
import type { MediaEntry } from '../../../shared/types'
import { proxyUrl } from '../lib/format'
import CurveEditor from './CurveEditor'
import { EditPipeline, type Histogram } from '../lib/gl/pipeline'
import { setHistoryHandler } from '../lib/history'
import { useEdits, type SaveStatus } from '../lib/useEdits'
import { usePanZoom } from '../lib/zoom'

const mod = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl'

interface Props {
  file: MediaEntry
  onClose(): void
  onSaved(path: string, edited: boolean): void
}

type Range = keyof EditParams['colorBalance']

/** Pause after the last change before the histogram is counted again */
const HISTOGRAM_DELAY_MS = 120

const signed = (v: number): string => (v > 0 ? `+${v}` : `${v}`)

export default function Editor({ file, onClose, onSaved }: Props): React.JSX.Element {
  const holderRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pipelineRef = useRef<EditPipeline | null>(null)
  const [ready, setReady] = useState(false)
  const [glError, setGlError] = useState<string | null>(null)
  const [compare, setCompare] = useState(false)
  const [histogram, setHistogram] = useState<Histogram | null>(null)
  const edits = useEdits(file.path, (edited) => onSaved(file.path, edited))
  const { params, set, commit, undo, redo, flush } = edits
  const src = proxyUrl(file)
  const zoom = usePanZoom(holderRef, canvasRef, file.path)

  useEffect(() => window.api.onZoom(zoom.command), [zoom.command])

  // The canvas is created here, not in JSX, so each pipeline owns a fresh WebGL context
  useEffect(() => {
    const holder = holderRef.current!
    const canvas = document.createElement('canvas')
    canvas.className = 'edit-canvas'
    holder.appendChild(canvas)
    canvasRef.current = canvas
    let pipeline: EditPipeline | null = null
    let alive = true
    try {
      pipeline = new EditPipeline(canvas)
      pipelineRef.current = pipeline
    } catch (err) {
      setGlError(err instanceof Error ? err.message : String(err))
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = src
    img
      .decode()
      .then(() => {
        if (!alive || !pipeline) return
        pipeline.setSource(img)
        setReady(true)
      })
      .catch(() => alive && setGlError('This photo cannot be loaded into the editor.'))
    return () => {
      alive = false
      setReady(false)
      pipelineRef.current = null
      pipeline?.dispose()
      canvas.remove()
      canvasRef.current = null
    }
  }, [src])

  // The canvas is not in JSX, so the zoom transform and cursor state are applied here
  const { transform, transition } = zoom.style
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.style.transform = transform ?? ''
    canvas.style.transition = transition ?? ''
    canvas.classList.toggle('zoomed', zoom.zoomed)
    canvas.classList.toggle('panning', zoom.panning)
  }, [transform, transition, zoom.zoomed, zoom.panning, ready])

  // Coalesce renders to one per frame
  const frame = useRef<number | null>(null)
  useEffect(() => {
    if (!ready) return
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      frame.current = null
      pipelineRef.current?.render(compare ? defaultParams() : params)
    })
    // The histogram needs a GPU read-back, so it follows the edits a moment later, not every frame
    if (compare) return
    const t = window.setTimeout(() => {
      const h = pipelineRef.current?.render(params, 'tone')
      if (h) setHistogram(h)
    }, HISTOGRAM_DELAY_MS)
    return () => clearTimeout(t)
  }, [params, compare, ready])

  const close = useCallback(() => {
    void flush().finally(onClose)
  }, [flush, onClose])

  useEffect(() => setHistoryHandler((cmd) => (cmd === 'undo' ? undo() : redo())), [undo, redo])

  useEffect(() => {
    // Capture phase, so the viewer and grid below never see these keys
    const onDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      } else if (e.key === '\\' && !e.repeat) {
        e.stopPropagation()
        setCompare(true)
      }
    }
    const onUp = (e: KeyboardEvent): void => {
      if (e.key === '\\') setCompare(false)
    }
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
    }
  }, [close])

  const change = <G extends 'whiteBalance' | 'tone' | 'color'>(group: G, key: keyof EditParams[G], value: number): void =>
    set({ ...params, [group]: { ...params[group], [key]: value } })

  const changeWheel = (range: Range, key: keyof ColorWheel, value: number): void =>
    set({ ...params, colorBalance: { ...params.colorBalance, [range]: { ...params.colorBalance[range], [key]: value } } })

  const resetGroup = (group: keyof EditParams): void => commit({ ...params, [group]: defaultParams()[group] })

  const slider = <G extends 'whiteBalance' | 'tone' | 'color'>(
    group: G,
    key: keyof EditParams[G] & string,
    label: string,
    opts: { min: number; max: number; step?: number; format?(v: number): string; track?: string }
  ): React.JSX.Element => (
    <Slider
      key={`${group}.${key}`}
      label={label}
      value={params[group][key] as number}
      {...opts}
      onChange={(v) => change(group, key, v)}
      onCommit={() => commit()}
      onReset={() => commit({ ...params, [group]: { ...params[group], [key]: 0 } })}
    />
  )

  const isDefaultGroup = (g: keyof EditParams): boolean => JSON.stringify(params[g]) === JSON.stringify(defaultParams()[g])

  return (
    <div className="editor" role="dialog" aria-label={`Edit ${file.name}`}>
      <header className="editor-bar">
        <button onClick={close} title="Back to the viewer (Esc)">
          ← Back
        </button>
        <h2 title={file.name}>{file.name}</h2>
        <SaveBadge status={edits.status} error={edits.error} />
        <div className="spacer" />
        <button disabled={!edits.canUndo} onClick={undo} title={`Undo (${mod}Z)`}>
          Undo
        </button>
        <button disabled={!edits.canRedo} onClick={redo} title={`Redo (${mod}⇧Z)`}>
          Redo
        </button>
        <button
          className={compare ? 'active' : undefined}
          onPointerDown={() => setCompare(true)}
          onPointerUp={() => setCompare(false)}
          onPointerLeave={() => setCompare(false)}
          title="Hold to see the original (or hold \)"
        >
          Before
        </button>
        <button
          disabled={sameParams(params, defaultParams())}
          onClick={() => commit(defaultParams())}
          title="Reset all edits (you can undo this)"
        >
          Reset all
        </button>
      </header>

      <div className="editor-body">
        <div className="edit-stage" ref={holderRef} {...(ready ? zoom.handlers : {})}>
          {!ready && !glError && <p className="muted edit-msg">Loading…</p>}
          {glError && <p className="error edit-msg">{glError}</p>}
          {compare && ready && <span className="compare-tag">Before</span>}
          {ready && zoom.actual !== null && (
            <div className="zoom-bar" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <button className="icon" aria-label="Zoom out" disabled={!zoom.zoomed} onClick={() => zoom.command('out')}>
                −
              </button>
              <button className="icon pct" title={`Actual size (${mod}0)`} onClick={() => zoom.command('actual')}>
                {Math.round(zoom.actual * 100)}%
              </button>
              <button className="icon" aria-label="Zoom in" onClick={() => zoom.command('in')}>
                +
              </button>
              <button className="icon" disabled={!zoom.zoomed} title={`Zoom to fit (${mod}9)`} onClick={() => zoom.command('fit')}>
                Fit
              </button>
            </div>
          )}
        </div>

        <aside className="edit-panel">
          <Section title="White Balance" onReset={isDefaultGroup('whiteBalance') ? undefined : () => resetGroup('whiteBalance')}>
            {slider('whiteBalance', 'temperature', 'Temperature', { min: -100, max: 100, format: signed, track: 'temp' })}
            {slider('whiteBalance', 'tint', 'Tint', { min: -100, max: 100, format: signed, track: 'tint' })}
          </Section>

          <Section title="Tone" onReset={isDefaultGroup('tone') ? undefined : () => resetGroup('tone')}>
            {slider('tone', 'exposure', 'Exposure', {
              min: -5,
              max: 5,
              step: 0.05,
              format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} EV`
            })}
            {slider('tone', 'contrast', 'Contrast', { min: -100, max: 100, format: signed })}
            {slider('tone', 'brightness', 'Brightness', { min: -100, max: 100, format: signed })}
          </Section>

          <Section title="Curves" onReset={isDefaultGroup('curves') ? undefined : () => resetGroup('curves')}>
            <CurveEditor
              curves={params.curves}
              histogram={histogram}
              onChange={(curves) => set({ ...params, curves })}
              onCommit={(curves) => commit(curves ? { ...params, curves } : undefined)}
            />
          </Section>

          <Section title="Color" onReset={isDefaultGroup('color') ? undefined : () => resetGroup('color')}>
            {slider('color', 'vibrance', 'Vibrance', { min: -100, max: 100, format: signed })}
            {slider('color', 'saturation', 'Saturation', { min: -100, max: 100, format: signed })}
          </Section>

          <Section title="Color Balance" onReset={isDefaultGroup('colorBalance') ? undefined : () => resetGroup('colorBalance')}>
            {(['shadows', 'midtones', 'highlights'] as const).map((range) => {
              const w = params.colorBalance[range]
              return (
                <div className="wheel" key={range}>
                  <div className="wheel-head">
                    <span className="swatch" style={{ background: w.amount ? `hsl(${w.hue} 80% 55%)` : 'transparent' }} />
                    {range[0].toUpperCase() + range.slice(1)}
                  </div>
                  <Slider
                    label="Hue"
                    value={w.hue}
                    min={0}
                    max={360}
                    format={(v) => `${Math.round(v)}°`}
                    track="hue"
                    onChange={(v) => changeWheel(range, 'hue', v)}
                    onCommit={() => commit()}
                    onReset={() => commit({ ...params, colorBalance: { ...params.colorBalance, [range]: { ...w, hue: 0 } } })}
                  />
                  <Slider
                    label="Amount"
                    value={w.amount}
                    min={0}
                    max={100}
                    onChange={(v) => changeWheel(range, 'amount', v)}
                    onCommit={() => commit()}
                    onReset={() => commit({ ...params, colorBalance: { ...params.colorBalance, [range]: { ...w, amount: 0 } } })}
                  />
                </div>
              )
            })}
          </Section>
        </aside>
      </div>
    </div>
  )
}

function Section({
  title,
  onReset,
  children
}: {
  title: string
  onReset?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(() => !closedSections().has(title))
  const toggle = (): void => {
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
  return (
    <section className={open ? 'edit-section' : 'edit-section closed'}>
      <div className="edit-section-head">
        <h3>
          <button className="section-toggle" onClick={toggle} aria-expanded={open}>
            <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <path d="M2.5 4.5 6 8l3.5-3.5" />
            </svg>
            {title}
          </button>
        </h3>
        {/* Always rendered so the head keeps its height; hidden when the group is default */}
        <button
          className={onReset ? 'link small' : 'link small concealed'}
          onClick={onReset}
          disabled={!onReset}
          tabIndex={onReset ? undefined : -1}
          aria-hidden={!onReset}
        >
          Reset
        </button>
      </div>
      {open && <div className="edit-section-body">{children}</div>}
    </section>
  )
}

const SECTIONS_KEY = 'darkroom.editor.closedSections'

/** Titles of the sections the user collapsed; kept per viewer in localStorage. */
function closedSections(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter((t): t is string => typeof t === 'string') : [])
  } catch {
    return new Set()
  }
}

interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  format?(v: number): string
  /** Background of the track: 'temp', 'tint' or 'hue' */
  track?: string
  onChange(v: number): void
  onCommit(): void
  onReset(): void
}

function Slider({ label, value, min, max, step = 1, format, track, onChange, onCommit, onReset }: SliderProps): React.JSX.Element {
  // The fill runs from zero (or the nearest end) to the value, as fractions of the track
  const at = (v: number): number => (Math.min(max, Math.max(min, v)) - min) / (max - min)
  const zero = at(0)
  const pos = at(value)
  const lo = Math.min(zero, pos)
  // -1 pushes the fill past the thumb inset, so a 0–100 slider fills from the very left edge
  const fill = { '--lo': lo === 0 ? -1 : lo, '--hi': Math.max(zero, pos) } as React.CSSProperties
  return (
    <label className="slider" onDoubleClick={onReset}>
      <span className="slider-row">
        <span>{label}</span>
        <span className="slider-value">{format ? format(value) : Math.round(value)}</span>
      </span>
      <input
        type="range"
        className={track ? `track-${track}` : undefined}
        style={track ? undefined : fill}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
      />
    </label>
  )
}

function SaveBadge({ status, error }: { status: SaveStatus; error: string | null }): React.JSX.Element | null {
  if (status === 'loading') return null
  if (status === 'error') return <span className="save-badge error-text" title={error ?? undefined}>Not saved</span>
  return <span className="save-badge muted">{status === 'saving' ? 'Saving…' : 'Saved'}</span>
}
