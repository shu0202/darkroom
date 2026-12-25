import { useState } from 'react'
import {
  defaultAdjust,
  type DrawnKind,
  MAX_BRUSHES,
  MAX_COMPONENTS,
  MAX_MASKS,
  newId,
  type LocalAdjust,
  type Mask,
  type MaskComponent,
  type MaskMode
} from '../../../shared/masks'
import type { BrushSettings, MaskCreate } from './MaskOverlay'
import Slider from './Slider'

interface Props {
  masks: Mask[]
  selected: string | null
  component: string | null
  create: MaskCreate | null
  overlay: boolean
  brush: BrushSettings
  /** The app looks for the subject of the photo */
  subjectBusy: boolean
  /** Why the last Subject could not be added */
  subjectNote: string | null
  /** Live change of the mask list (a slider drag) */
  onChange(list: Mask[]): void
  /** A finished change, as one undo step */
  onCommit(list?: Mask[], label?: string): void
  onSelect(mask: string | null, component: string | null): void
  onCreate(create: MaskCreate | null): void
  /** Finds the subject and adds it to the selected mask, or (mode null) as a new mask */
  onSubject(mode: MaskMode | null): void
  onOverlay(on: boolean): void
  onBrush(b: BrushSettings): void
}

const KIND_NAME: Record<MaskComponent['kind'], string> = { brush: 'Brush', linear: 'Linear Gradient', radial: 'Radial Gradient', subject: 'Subject' }

const signed = (v: number): string => (v > 0 ? `+${v}` : `${v}`)

/** Lightroom's local sliders that Darkroom has: Tone and Color */
const ADJUST_ROWS: { key: keyof LocalAdjust; label: string; min: number; max: number; step?: number; track?: string; format?(v: number): string }[] = [
  { key: 'temperature', label: 'Temperature', min: -100, max: 100, track: 'temp', format: signed },
  { key: 'tint', label: 'Tint', min: -100, max: 100, track: 'tint', format: signed },
  { key: 'exposure', label: 'Exposure', min: -4, max: 4, step: 0.05, format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} EV` },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, format: signed },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, format: signed },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, format: signed },
  { key: 'whites', label: 'Whites', min: -100, max: 100, format: signed },
  { key: 'blacks', label: 'Blacks', min: -100, max: 100, format: signed },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100, format: signed }
]

function KindIcon({ kind }: { kind: MaskComponent['kind'] }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
      {kind === 'brush' && <path d="M14.5 4.5l5 5-8 8H6.5v-5zM4 20h5" />}
      {kind === 'subject' && (
        <>
          <circle cx="12" cy="9.5" r="3" />
          <path d="M6.5 19c.6-3.2 2.7-4.8 5.5-4.8s4.9 1.6 5.5 4.8" />
          <path d="M4 8V4h4M16 4h4v4M4 16v4M20 16v4" />
        </>
      )}
      {kind === 'linear' && <path d="M4 7h16M4 12h16M4 17h16" strokeDasharray={undefined} />}
      {kind === 'radial' && (
        <>
          <ellipse cx="12" cy="12" rx="8" ry="6" />
          <ellipse cx="12" cy="12" rx="4" ry="3" strokeDasharray="2 2" />
        </>
      )}
    </svg>
  )
}

/** The Masks tool, like Lightroom's Masking panel: masks, their components, and their adjustments */
export default function MasksPanel(p: Props): React.JSX.Element {
  const { masks, selected, component, create, overlay, brush, subjectBusy, subjectNote } = p
  const mask = masks.find((m) => m.id === selected) ?? null
  const comp = mask?.components.find((c) => c.id === component) ?? null
  const [renaming, setRenaming] = useState<string | null>(null)

  const replace = (m: Mask): Mask[] => masks.map((x) => (x.id === m.id ? m : x))
  const brushes = mask?.components.filter((c) => c.kind === 'brush').length ?? 0
  // One Subject per mask: it is the same shape every time
  const hasSubject = !!mask?.components.some((c) => c.kind === 'subject')
  const full = !!mask && mask.components.length >= MAX_COMPONENTS

  const newMask = (kind: DrawnKind): void => {
    const m: Mask = { id: newId(), name: `Mask ${masks.length + 1}`, visible: true, amount: 100, components: [], adjust: defaultAdjust() }
    // The mask counts once its first component is drawn on the photo
    p.onChange([...masks, m])
    p.onSelect(m.id, null)
    p.onCreate({ kind, mode: 'add' })
  }

  const addTo = (kind: DrawnKind, mode: MaskMode): void => {
    p.onSelect(selected, null)
    p.onCreate({ kind, mode })
  }

  const ToolButtons = ({ mode, label }: { mode: MaskMode | null; label: string }): React.JSX.Element => (
    <div className="mask-new">
      <span className="muted small">{label}</span>
      {(['brush', 'linear', 'radial'] as const).map((k) => {
        const active = create?.kind === k && (mode === null ? !mask?.components.length : create.mode === mode)
        const disabled = mode !== null && (full || (k === 'brush' && brushes >= MAX_BRUSHES))
        return (
          <button
            key={k}
            className={active ? 'mask-tool active' : 'mask-tool'}
            disabled={disabled || (mode === null && masks.length >= MAX_MASKS)}
            title={`${KIND_NAME[k]}${mode === null ? ' (new mask)' : mode === 'add' ? ' (add)' : ' (subtract)'}`}
            onClick={() => (mode === null ? newMask(k) : addTo(k, mode))}
          >
            <KindIcon kind={k} />
          </button>
        )
      })}
      <button
        className="mask-tool"
        disabled={subjectBusy || (mode === null ? masks.length >= MAX_MASKS : full || hasSubject)}
        title={`Subject${mode === null ? ' (new mask)' : mode === 'add' ? ' (add)' : ' (subtract)'}: finds the main people, animals or things`}
        onClick={() => p.onSubject(mode)}
      >
        <KindIcon kind="subject" />
      </button>
    </div>
  )

  return (
    <div className="masks">
      <ToolButtons mode={null} label="New mask" />
      {subjectBusy && <p className="muted small mask-empty">Finding the subject…</p>}
      {subjectNote && !subjectBusy && <p className="small mask-empty">{subjectNote}</p>}

      {masks.length > 0 && (
        <ul className="mask-list">
          {masks.map((m) => (
            <li key={m.id} className={m.id === selected ? 'mask-row selected' : 'mask-row'}>
              <button
                className="icon mask-eye"
                aria-label={m.visible ? `Hide ${m.name}` : `Show ${m.name}`}
                title={m.visible ? 'Hide this mask' : 'Show this mask'}
                onClick={() => p.onCommit(replace({ ...m, visible: !m.visible }), m.visible ? 'Hide Mask' : 'Show Mask')}
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                  <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
                  {m.visible ? <circle cx="12" cy="12" r="2.8" /> : <path d="M4 20 20 4" />}
                </svg>
              </button>
              {renaming === m.id ? (
                <input
                  className="mask-name-input"
                  defaultValue={m.name}
                  autoFocus
                  aria-label="Mask name"
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => {
                    setRenaming(null)
                    const name = e.target.value.trim()
                    if (name && name !== m.name) p.onCommit(replace({ ...m, name: name.slice(0, 40) }), 'Rename Mask')
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') {
                      e.currentTarget.value = m.name
                      e.currentTarget.blur()
                    }
                  }}
                />
              ) : (
                <button className="mask-name" onClick={() => p.onSelect(m.id, m.components[0]?.id ?? null)} onDoubleClick={() => setRenaming(m.id)} title="Click to select · double-click to rename">
                  {m.name}
                  {!m.components.length && <span className="muted"> · draw on the photo</span>}
                </button>
              )}
              <button
                className="icon mask-delete"
                aria-label={`Delete ${m.name}`}
                title="Delete mask"
                onClick={() => {
                  const list = masks.filter((x) => x.id !== m.id)
                  p.onCommit(list, 'Delete Mask')
                  if (m.id === selected) {
                    p.onSelect(null, null)
                    p.onCreate(null)
                  }
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {!masks.length && <p className="muted small mask-empty">Pick a tool, then drag on the photo. A brush paints where you drag. Subject finds the main people, animals or things for you.</p>}

      {mask && (
        <>
          <div className="sub-label">Components</div>
          <ul className="mask-components">
            {mask.components.map((c, i) => {
              const n = mask.components.slice(0, i + 1).filter((x) => x.kind === c.kind).length
              return (
                <li key={c.id} className={c.id === component ? 'mask-comp selected' : 'mask-comp'}>
                  <button
                    className="mask-comp-name"
                    onClick={() => {
                      p.onSelect(mask.id, c.id)
                      p.onCreate(null)
                    }}
                  >
                    <KindIcon kind={c.kind} />
                    <span>
                      {c.mode === 'subtract' ? '− ' : ''}
                      {KIND_NAME[c.kind]} {n}
                    </span>
                  </button>
                  <label className="mask-invert" title="Invert this component (outside instead of inside)">
                    <input
                      type="checkbox"
                      checked={c.invert}
                      onChange={() => p.onCommit(replace({ ...mask, components: mask.components.map((x) => (x.id === c.id ? { ...x, invert: !x.invert } : x)) }), 'Invert')}
                    />
                    Invert
                  </label>
                  <button
                    className="icon mask-delete"
                    aria-label="Delete component"
                    title="Delete component"
                    onClick={() => {
                      p.onCommit(replace({ ...mask, components: mask.components.filter((x) => x.id !== c.id) }), 'Delete Component')
                      if (c.id === component) p.onSelect(mask.id, null)
                    }}
                  >
                    ×
                  </button>
                </li>
              )
            })}
          </ul>
          <ToolButtons mode="add" label="Add" />
          <ToolButtons mode="subtract" label="Subtract" />

          <label className="mask-overlay-toggle">
            <input type="checkbox" checked={overlay} onChange={(e) => p.onOverlay(e.target.checked)} />
            Show Overlay <span className="muted small">(O)</span>
          </label>

          {(create?.kind === 'brush' || comp?.kind === 'brush') && (
            <div className="mask-brush-settings">
              <div className="sub-label">Brush</div>
              <Slider
                label="Size"
                value={Math.round(brush.size * 1000) / 10}
                min={0.5}
                max={30}
                step={0.5}
                format={(v) => `${v} %`}
                title="Diameter, as a percentage of the photo's long edge ( [ and ] change it)"
                onChange={(v) => p.onBrush({ ...brush, size: v / 100 })}
                onCommit={() => {}}
                onReset={() => p.onBrush({ ...brush, size: 0.05 })}
              />
              <Slider label="Feather" value={brush.feather} min={0} max={100} onChange={(v) => p.onBrush({ ...brush, feather: v })} onCommit={() => {}} onReset={() => p.onBrush({ ...brush, feather: 50 })} />
              <Slider label="Flow" value={brush.flow} min={1} max={100} onChange={(v) => p.onBrush({ ...brush, flow: v })} onCommit={() => {}} onReset={() => p.onBrush({ ...brush, flow: 100 })} />
              <p className="muted small">Hold Alt (⌥) to erase.</p>
            </div>
          )}

          {comp?.kind === 'radial' && (
            <Slider
              label="Feather"
              value={comp.feather}
              min={0}
              max={100}
              title="How much of the ellipse fades out"
              onChange={(v) => p.onChange(replace({ ...mask, components: mask.components.map((x) => (x.id === comp.id ? { ...comp, feather: v } : x)) }))}
              onCommit={() => p.onCommit(undefined, 'Feather')}
              onReset={() => p.onCommit(replace({ ...mask, components: mask.components.map((x) => (x.id === comp.id ? { ...comp, feather: 50 } : x)) }), 'Feather')}
            />
          )}

          <div className="sub-label">Adjustments</div>
          <Slider
            label="Amount"
            value={mask.amount}
            min={0}
            max={200}
            format={(v) => `${v} %`}
            title="Scales every adjustment of this mask"
            onChange={(v) => p.onChange(replace({ ...mask, amount: v }))}
            onCommit={() => p.onCommit(undefined, 'Mask Amount')}
            onReset={() => p.onCommit(replace({ ...mask, amount: 100 }), 'Mask Amount')}
          />
          {ADJUST_ROWS.map((r) => (
            <Slider
              key={r.key}
              label={r.label}
              value={mask.adjust[r.key]}
              min={r.min}
              max={r.max}
              step={r.step}
              track={r.track}
              format={r.format}
              onChange={(v) => p.onChange(replace({ ...mask, adjust: { ...mask.adjust, [r.key]: v } }))}
              onCommit={() => p.onCommit(undefined, `Mask ${r.label}`)}
              onReset={() => p.onCommit(replace({ ...mask, adjust: { ...mask.adjust, [r.key]: 0 } }), `Mask ${r.label}`)}
            />
          ))}
        </>
      )}
    </div>
  )
}
