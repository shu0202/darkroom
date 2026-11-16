import { useEffect, useMemo, useState } from 'react'
import { defaultParams, type EditParams } from '../../../shared/edits'
import {
  baseDifference,
  detectBase,
  measureLevels,
  medianLevels,
  withRoll,
  type Negative,
  type Rgb,
  type RollSettings,
  type ScanImage
} from '../../../shared/negative'
import type { MediaEntry } from '../../../shared/types'
import { proxyUrl, rawUrl } from '../lib/format'
import { EditPipeline } from '../lib/gl/pipeline'
import { loadSource } from '../lib/gl/source'
import { scanPreview } from '../lib/negative'

interface Props {
  /** The roll's folder */
  dir: string
  /** The photos of the folder: the frames of the roll */
  files: MediaEntry[]
  /** The frame open in the editor: the reference */
  current: MediaEntry
  /** The editor's live edits of the current frame */
  params: EditParams
  roll: RollSettings | null
  onClose(): void
  /** Gives the current frame the roll's settings (one undo step in the editor) */
  onApplyCurrent(roll: RollSettings): void
  onRollSaved(roll: RollSettings | null): void
  /** A frame's sidecar was written (the grid shows its new render) */
  onSaved(path: string, edited: boolean): void
  /** CSS colour of a scan colour as the screen shows it */
  swatch(rgb: Rgb): string
}

/** One frame of the roll, read once when the sheet opens */
interface Frame {
  file: MediaEntry
  scan: ScanImage | null
  params: EditParams
  /** The clear film colour found automatically, to spot frames from another roll */
  autoBase: Rgb | null
  error?: string
}

/** A film base that differs more than this (per channel) is marked */
const OUTLIER = 0.05
/** Long edge of the small scans the sheet measures and draws */
const SCAN_EDGE = 256

/**
 * The roll sheet: every frame of the folder, its state against the roll, and Sync, which gives
 * them one film base and one set of levels so colours match from frame to frame.
 */
export default function RollSheet({ dir, files, current, params, roll, onClose, onApplyCurrent, onRollSaved, onSaved, swatch }: Props): React.JSX.Element {
  const [frames, setFrames] = useState<Frame[]>([])
  const [progress, setProgress] = useState(0)
  const [view, setView] = useState<'neg' | 'pos'>('pos')
  const [levelsFrom, setLevelsFrom] = useState<'reference' | 'median'>(roll?.levelsFrom ?? 'reference')
  // Frames left out of the sync keep their own film base ("own")
  const [own, setOwn] = useState<Set<string>>(new Set())
  const [syncing, setSyncing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ref = params.negative

  // Read every frame, one after another, on a GPU context of its own
  useEffect(() => {
    let alive = true
    const canvas = document.createElement('canvas')
    let pipeline: EditPipeline | null = null
    try {
      pipeline = new EditPipeline(canvas)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    const out: Frame[] = []
    const owned = new Set<string>()
    void (async () => {
      for (const file of files) {
        if (!alive) return
        let frame: Frame
        try {
          const p = file.path === current.path ? params : ((await window.api.loadEdit(file.path)) ?? defaultParams())
          const source = await loadSource(file.kind === 'raw' ? rawUrl(file) : proxyUrl(file))
          if (!alive) return
          pipeline.setSource(source)
          // The base is found at the editor's size (a thin border gets lost in a smaller scan); the
          // sheet keeps only the small scan, for its pictures and levels
          const big = ref.type !== 'slide' ? pipeline.analysisImage(512) : null
          const autoBase = big ? detectBase(big) : null
          const scan = pipeline.analysisImage(SCAN_EDGE)
          frame = { file, scan, params: p, autoBase }
          if (file.path !== current.path && p.negative.type !== 'none' && !p.negative.roll) owned.add(file.path)
        } catch (err) {
          frame = { file, scan: null, params: defaultParams(), autoBase: null, error: err instanceof Error ? err.message : String(err) }
          owned.add(file.path)
        }
        out.push(frame)
        if (!alive) return
        setFrames([...out])
        setOwn(new Set(owned))
        setProgress(out.length)
      }
    })()
    return () => {
      alive = false
      pipeline?.dispose()
    }
    // Read once when the sheet opens; the reference's own edits come from the editor
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const done = frames.length === files.length
  const synced = frames.filter((f) => !own.has(f.file.path))
  const reference = frames.find((f) => f.file.path === current.path)

  // The roll's settings as Sync would save them
  const next = useMemo((): RollSettings | null => {
    if (ref.type === 'none' || !ref.levels) return null
    let levels = ref.levels
    if (levelsFrom === 'median' && done) {
      const all = synced.filter((f) => f.scan).map((f) => measureLevels(f.scan!, ref))
      levels = medianLevels(all) ?? ref.levels
    }
    return {
      type: ref.type,
      base: ref.base,
      levels,
      blackClip: ref.blackClip,
      whiteClip: ref.whiteClip,
      border: ref.border,
      reference: current.name,
      levelsFrom
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, levelsFrom, done, own, frames.length])

  /** The negative group a frame gets from the sync; a frame with no conversion yet takes the reference's look */
  const synchronized = (f: Frame, r: RollSettings): Negative => {
    const mine = f.params.negative.type === 'none' ? { ...f.params.negative, profile: ref.profile, shadows: ref.shadows, highlights: ref.highlights } : f.params.negative
    return withRoll(mine, r)
  }

  const outlier = (f: Frame): string | null => {
    if (!f.autoBase || !reference?.autoBase || f === reference) return null
    const d = baseDifference(f.autoBase, reference.autoBase)
    const c = [0, 1, 2].reduce((a, b) => (Math.abs(d[b]) > Math.abs(d[a]) ? b : a), 0)
    if (Math.abs(d[c]) <= OUTLIER) return null
    return `${d[c] > 0 ? '+' : '−'}${Math.round(Math.abs(d[c]) * 100)} % ${'RGB'[c]}`
  }

  const previews = useMemo(
    () =>
      frames.map((f) => {
        if (!f.scan) return null
        if (view === 'neg') return scanPreview(f.scan, null, 220)
        const neg = !own.has(f.file.path) && next ? synchronized(f, next) : f.params.negative.type !== 'none' ? f.params.negative : null
        return scanPreview(f.scan, neg, 220)
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [frames, view, own, next]
  )

  const toggle = (f: Frame): void => {
    if (f.file.path === current.path || f.error) return
    // From the latest state, so quick clicks on several frames all count
    setOwn((prev) => {
      const set = new Set(prev)
      if (set.has(f.file.path)) set.delete(f.file.path)
      else set.add(f.file.path)
      return set
    })
  }

  const sync = async (): Promise<void> => {
    if (!next) return
    setError(null)
    try {
      setSyncing('Saving the roll…')
      onRollSaved(await window.api.saveRoll(dir, next))
      let n = 0
      for (const f of frames) {
        if (f.file.path === current.path || f.error) continue
        const p = f.params
        let negative: Negative
        if (!own.has(f.file.path)) negative = synchronized(f, next)
        // Left out: a frame that followed the roll keeps its settings as its own
        else if (p.negative.roll) negative = { ...p.negative, roll: false }
        else continue
        n++
        setSyncing(`Syncing frame ${n}…`)
        onSaved(f.file.path, await window.api.saveEdit(f.file.path, { ...p, negative }))
      }
      onApplyCurrent(next)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))
      setSyncing(null)
    }
  }

  const count = synced.length
  const anyOutlier = frames.find((f) => !own.has(f.file.path) && outlier(f))
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !syncing && onClose()}>
      <div className="roll-sheet" role="dialog" aria-label="Roll sync">
        <header className="roll-sheet-head">
          <div>
            <h2>Roll sync · {dir.split(/[\\/]/).pop()}</h2>
            <span className="muted small">
              {files.length} frames · {ref.type === 'bw' ? 'B&W negative' : ref.type === 'slide' ? 'slide' : 'color negative'}
              {!done && ` · reading frame ${Math.min(progress + 1, files.length)} of ${files.length}…`}
            </span>
          </div>
          <div className="mixer-mode" role="radiogroup" aria-label="Show">
            {(['neg', 'pos'] as const).map((v) => (
              <button key={v} role="radio" aria-checked={view === v} className={view === v ? 'mixer-mode-tab active' : 'mixer-mode-tab'} onClick={() => setView(v)}>
                {v === 'neg' ? 'Negatives' : 'Positives'}
              </button>
            ))}
          </div>
        </header>

        <div className="roll-sheet-body">
          <div className="roll-grid">
            {frames.map((f, i) => {
              const isRef = f.file.path === current.path
              const off = !own.has(f.file.path) ? outlier(f) : null
              const state = f.error ? 'error' : isRef ? 'ref' : off ? 'outlier' : own.has(f.file.path) ? 'own' : 'synced'
              const tag = f.error ? 'Not readable' : isRef ? 'Reference' : off ?? (own.has(f.file.path) ? 'Own base' : 'Synced')
              return (
                <button
                  key={f.file.path}
                  className={`roll-frame ${state}`}
                  onClick={() => toggle(f)}
                  disabled={isRef || !!f.error}
                  title={f.error ?? (isRef ? 'The frame open in the editor: the roll settings come from it' : own.has(f.file.path) ? 'Keeps its own film base. Click to sync it with the roll' : 'Gets the roll settings. Click to keep its own film base')}
                >
                  {previews[i] ? <img src={previews[i]!} alt="" /> : <span className="roll-frame-blank" />}
                  <span className="roll-frame-row">
                    <span className="roll-frame-name">{f.file.name}</span>
                    <span className="roll-frame-tag">{tag}</span>
                  </span>
                </button>
              )
            })}
            {Array.from({ length: files.length - frames.length }, (_, i) => (
              <span key={`wait${i}`} className="roll-frame waiting">
                <span className="roll-frame-blank" />
              </span>
            ))}
          </div>

          <aside className="roll-side">
            {ref.type !== 'slide' && (
              <div>
                <h3>Film base</h3>
                <div className="negative-base">
                  <span className="negative-swatch" style={{ background: ref.base ? swatch(ref.base) : undefined }} aria-hidden />
                  <span>
                    From {current.name}
                    {ref.base && <span className="negative-rgb muted">{ref.base.map((v) => v.toFixed(2)).join(' · ')}</span>}
                  </span>
                </div>
              </div>
            )}
            <fieldset>
              <h3>Levels from</h3>
              <label>
                <input type="radio" name="levels-from" checked={levelsFrom === 'median'} onChange={() => setLevelsFrom('median')} />
                All synced frames (median)
              </label>
              <label>
                <input type="radio" name="levels-from" checked={levelsFrom === 'reference'} onChange={() => setLevelsFrom('reference')} />
                {current.name} only
              </label>
            </fieldset>
            <ul className="roll-legend">
              <li className="synced">Synced: uses the roll settings</li>
              <li className="own">Own base: kept as it is</li>
              <li className="outlier">Base differs more than {OUTLIER * 100} %</li>
            </ul>
            {anyOutlier && (
              <p className="roll-warning small">
                {anyOutlier.file.name} has a different film base ({outlier(anyOutlier)}). It may be from another roll or scanned with other light. Click it to
                keep its own base.
              </p>
            )}
            {error && <p className="error-text small">{error}</p>}
          </aside>
        </div>

        <footer className="roll-sheet-foot">
          <span className="muted small">The roll settings are kept in the folder. Each frame keeps its own tone profile and color edits.</span>
          <button onClick={onClose} disabled={!!syncing}>
            Cancel
          </button>
          <button className="primary" onClick={() => void sync()} disabled={!done || !next || !!syncing}>
            {syncing ?? `Sync ${count} ${count === 1 ? 'frame' : 'frames'}`}
          </button>
        </footer>
      </div>
    </div>
  )
}
