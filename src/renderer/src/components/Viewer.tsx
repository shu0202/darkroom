import { useEffect, useRef, useState } from 'react'
import type { GeoLocation } from '../../../shared/edits'
import type { MediaEntry, PhotoMeta } from '../../../shared/types'
import { formatBytes, formatShutter, previewUrl, thumbUrl } from '../lib/format'
import { usePanZoom } from '../lib/zoom'
import ExportDialog from './ExportDialog'
import PhotoLocation from './PhotoLocation'
import Spinner from './Spinner'

interface Props {
  files: MediaEntry[]
  index: number
  onIndex(index: number): void
  onClose(): void
  onEdit(): void
  /** Switches to the Map view at this photo */
  onShowOnMap?(file: MediaEntry): void
  /** A photo's location was changed in the info panel */
  onLocationChange?(path: string, location: GeoLocation | null | undefined): void
}

export default function Viewer({ files, index, onIndex, onClose, onEdit, onShowOnMap, onLocationChange }: Props): React.JSX.Element {
  const file = files[index]
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [meta, setMeta] = useState<PhotoMeta | null>(null)
  const [exporting, setExporting] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const zoom = usePanZoom(stageRef, imgRef, file.path)

  useEffect(() => window.api.onZoom(zoom.command), [zoom.command])

  useEffect(() => {
    setLoaded(false)
    setFailed(false)
    setMeta(null)
    let alive = true
    window.api
      .getMeta(file.path)
      .then((m) => alive && setMeta(m))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [file.path])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // The export dialog handles its own keys
      if (exporting) return
      // Typing in a field (the Location search) is not a shortcut
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable]')) return
      if ((e.key === 'e' || e.key === 'E') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        setExporting(true)
      } else if (e.key === 'Escape') onClose()
      else if ((e.key === 'e' || e.key === 'E') && !e.metaKey && !e.ctrlKey) onEdit()
      else if (e.key === 'ArrowRight' && index < files.length - 1) onIndex(index + 1)
      else if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, files.length, onIndex, onClose, onEdit, exporting])

  // Warm the cache for the next photo so arrow keys feel instant
  const next = files[index + 1]
  useEffect(() => {
    if (!next || !loaded) return
    const img = new Image()
    img.src = previewUrl(next)
  }, [next, loaded])

  const rows: [string, string | undefined][] = [
    ['Size', meta?.width && meta.height ? `${meta.width} × ${meta.height}` : undefined],
    ['File', `${file.ext.toUpperCase()} · ${formatBytes(file.size)}`],
    ['Camera', [meta?.make, meta?.model].filter(Boolean).join(' ') || undefined],
    ['Lens', meta?.lens],
    ['Exposure', [
      formatShutter(meta?.exposureTime),
      meta?.fNumber && `f/${meta.fNumber}`,
      meta?.iso && `ISO ${meta.iso}`,
      meta?.focalLength && `${Math.round(meta.focalLength)} mm`
    ].filter(Boolean).join('  ') || undefined],
    ['Taken', meta?.takenAt && new Date(meta.takenAt).toLocaleString()]
  ]

  return (
    <div className="viewer" role="dialog" aria-label={file.name}>
      <div
        ref={stageRef}
        className="stage"
        onClick={() => {
          if (!zoom.wasPan()) onClose()
        }}
      >
        {!loaded && !failed && <img className="placeholder" src={thumbUrl(file)} alt="" />}
        {failed ? (
          <p className="muted">This file has no preview the app can read yet.</p>
        ) : (
          <img
            key={file.path}
            ref={imgRef}
            className={[
              'photo',
              !loaded && 'loading',
              zoom.zoomed && 'zoomed',
              zoom.panning && 'panning'
            ]
              .filter(Boolean)
              .join(' ')}
            style={zoom.style}
            src={previewUrl(file)}
            alt={file.name}
            draggable={false}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
            onClick={(e) => e.stopPropagation()}
            {...zoom.handlers}
          />
        )}
        {!loaded && !failed && <Spinner label={file.edited ? 'Loading edits…' : 'Loading photo…'} />}
        {loaded && zoom.actual !== null && (
          <div className="zoom-bar" onClick={(e) => e.stopPropagation()}>
            <button className="icon" aria-label="Zoom out" disabled={!zoom.zoomed} onClick={() => zoom.command('out')}>
              −
            </button>
            <button className="icon pct" title="Actual size" onClick={() => zoom.command('actual')}>
              {Math.round(zoom.actual * 100)}%
            </button>
            <button className="icon" aria-label="Zoom in" onClick={() => zoom.command('in')}>
              +
            </button>
            <button className="icon" disabled={!zoom.zoomed} onClick={() => zoom.command('fit')}>
              Fit
            </button>
          </div>
        )}
      </div>

      <aside className="info">
        <div className="info-head">
          <h2 title={file.name}>{file.name}</h2>
          <button className="primary" onClick={onEdit} title="Edit this photo (E)">
            Edit
          </button>
          <button onClick={() => setExporting(true)} title={`Export (${navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl+'}E)`}>
            Export…
          </button>
          <button className="icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <p className="muted small">
          {index + 1} of {files.length}
        </p>
        <dl>
          {rows
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
        <PhotoLocation file={file} onShowOnMap={onShowOnMap} onLocationChange={onLocationChange} />
        <div className="nav">
          <button disabled={index === 0} onClick={() => onIndex(index - 1)}>
            ← Previous
          </button>
          <button disabled={index === files.length - 1} onClick={() => onIndex(index + 1)}>
            Next →
          </button>
        </div>
      </aside>
      {exporting && <ExportDialog file={file} onClose={() => setExporting(false)} />}
    </div>
  )
}
