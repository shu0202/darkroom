import { useEffect, useState } from 'react'
import { EXPORT_TEMPLATES, type ExportOptions, type ExportTemplate, type MediaEntry } from '../../../shared/types'
import { thumbUrl } from '../lib/format'

interface Props {
  file: MediaEntry
  onClose(): void
  /** Runs before the export starts; the editor saves pending edits here */
  beforeExport?(): Promise<void>
  /** Image of the photo as it is now, for the template preview; the saved thumbnail when absent */
  capturePreview?(): string | undefined
}

const SIZES: { label: string; value: number | null }[] = [
  { label: 'Full size', value: null },
  { label: '4096 px', value: 4096 },
  { label: '3000 px', value: 3000 },
  { label: '2048 px', value: 2048 },
  { label: '1600 px', value: 1600 },
  { label: '1080 px', value: 1080 }
]

const OPTIONS_KEY = 'darkroom.export.options'
const DEFAULTS: ExportOptions = {
  format: 'jpeg',
  quality: 90,
  longEdge: null,
  folder: null,
  metadata: true,
  location: false,
  template: 'none'
}

function savedOptions(): ExportOptions {
  try {
    const raw = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? '{}') as Partial<ExportOptions>
    // A picked folder needs a new pick after a restart, so it is not remembered; the location is
    // off at every start, so it is never shared by accident
    const template = raw.template && raw.template in EXPORT_TEMPLATES ? raw.template : 'none'
    return { ...DEFAULTS, ...raw, template, folder: null, location: false }
  } catch {
    return DEFAULTS
  }
}

type State =
  | { step: 'options' }
  | { step: 'running'; progress: number }
  | { step: 'done'; path: string }
  | { step: 'error'; message: string }

const nameOf = (p: string): string => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p

export default function ExportDialog({ file, onClose, beforeExport, capturePreview }: Props): React.JSX.Element {
  const [opts, setOpts] = useState<ExportOptions>(savedOptions)
  const [state, setState] = useState<State>({ step: 'options' })
  const running = state.step === 'running'
  const template = opts.template !== 'none' ? EXPORT_TEMPLATES[opts.template] : null
  const [preview, setPreview] = useState<string | null>(null)

  // The editor's canvas shows unsaved edits too; wait two frames, so it has drawn after a tool change
  useEffect(() => {
    if (!capturePreview) return
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => setPreview(capturePreview() ?? null))
    })
    return () => cancelAnimationFrame(raf)
  }, [capturePreview])

  useEffect(() => {
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify({ ...opts, folder: null }))
    } catch {
      // Remembering the options is a convenience only
    }
  }, [opts])

  useEffect(
    () =>
      window.api.onExportProgress((p) => {
        if (p.path === file.path) setState((s) => (s.step === 'running' ? { step: 'running', progress: p.progress } : s))
      }),
    [file.path]
  )

  // Capture phase: Esc closes this dialog, not the viewer or editor below it
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (!running) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [running, onClose])

  const run = async (): Promise<void> => {
    setState({ step: 'running', progress: 0 })
    try {
      await beforeExport?.()
      setState({ step: 'done', path: await window.api.exportPhoto(file.path, opts) })
    } catch (err) {
      setState({ step: 'error', message: err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err) })
    }
  }

  const choose = async (): Promise<void> => {
    const folder = await window.api.chooseExportFolder()
    if (folder) setOpts((o) => ({ ...o, folder }))
  }

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !running && onClose()}>
      <div className="export-dialog" role="dialog" aria-label={`Export ${file.name}`}>
        <h2>Export {file.name}</h2>

        {state.step === 'done' ? (
          <>
            <p>
              Saved as <strong>{nameOf(state.path)}</strong>
            </p>
            <p className="muted small export-path">{state.path}</p>
            <div className="export-actions">
              <button onClick={() => void window.api.revealExport(state.path)}>Show in Finder</button>
              <span className="spacer" />
              <button className="primary" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <fieldset disabled={running}>
              <label className="export-row">
                <span>Format</span>
                <select value={opts.format} onChange={(e) => setOpts({ ...opts, format: e.target.value as ExportOptions['format'] })}>
                  <option value="jpeg">JPEG</option>
                  <option value="png">PNG</option>
                  <option value="png16">PNG, 16-bit</option>
                  <option value="tiff16">TIFF, 16-bit</option>
                  <option value="pdf">PDF</option>
                </select>
              </label>
              {(opts.format === 'jpeg' || opts.format === 'pdf') && (
                <label className="export-row">
                  <span>Quality</span>
                  <input
                    type="range"
                    min={50}
                    max={100}
                    value={opts.quality}
                    onChange={(e) => setOpts({ ...opts, quality: Number(e.target.value) })}
                  />
                  <span className="export-value">{opts.quality}</span>
                </label>
              )}
              <label className="export-row">
                <span>Template</span>
                <select value={opts.template} onChange={(e) => setOpts({ ...opts, template: e.target.value as ExportTemplate })}>
                  <option value="none">None</option>
                  {Object.entries(EXPORT_TEMPLATES).map(([key, t]) => (
                    <option key={key} value={key}>
                      {t.label} ({t.width} × {t.height})
                    </option>
                  ))}
                </select>
              </label>
              {template ? (
                <div className="export-template">
                  <div className="export-template-canvas" style={{ aspectRatio: `${template.width} / ${template.height}` }}>
                    <img src={preview ?? thumbUrl(file)} alt="" draggable={false} />
                  </div>
                </div>
              ) : (
                <label className="export-row">
                  <span>Size</span>
                  <select
                    value={String(opts.longEdge)}
                    onChange={(e) => setOpts({ ...opts, longEdge: e.target.value === 'null' ? null : Number(e.target.value) })}
                  >
                    {SIZES.map((s) => (
                      <option key={s.label} value={String(s.value)}>
                        {s.value ? `Long edge ${s.label}` : s.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="export-row">
                <span>Folder</span>
                <span className="export-folder" title={opts.folder ?? undefined}>
                  {opts.folder ? nameOf(opts.folder) : '“Exports” next to the photo'}
                </span>
                {opts.folder && (
                  <button className="link small" onClick={() => setOpts({ ...opts, folder: null })}>
                    Reset
                  </button>
                )}
                <button onClick={() => void choose()}>Choose…</button>
              </div>
              {opts.format === 'pdf' ? (
                <p className="muted small export-note">One page with the photo, sized for print at 300 ppi, with the sRGB profile.</p>
              ) : (
                <>
                  <label className="export-row export-check" title="Camera, lens, date and exposure settings">
                    <span>Info</span>
                    <input type="checkbox" checked={opts.metadata} onChange={(e) => setOpts({ ...opts, metadata: e.target.checked })} />
                    <span className="export-check-label">Include camera data (EXIF)</span>
                  </label>
                  <label
                    className="export-row export-check"
                    title="The location the Map view shows. Photos inside a private saved location never get one."
                  >
                    <span />
                    <input type="checkbox" checked={opts.location} onChange={(e) => setOpts({ ...opts, location: e.target.checked })} />
                    <span className="export-check-label">Include location (GPS)</span>
                  </label>
                </>
              )}
            </fieldset>

            {state.step === 'running' && (
              <div className="export-progress" role="progressbar" aria-valuenow={Math.round(state.progress * 100)}>
                <div style={{ width: `${Math.round(state.progress * 100)}%` }} />
              </div>
            )}
            {state.step === 'error' && <p className="error-text small">{state.message}</p>}

            <div className="export-actions">
              <span className="muted small">Existing files are never replaced.</span>
              <span className="spacer" />
              <button onClick={onClose} disabled={running}>
                Cancel
              </button>
              <button className="primary" onClick={() => void run()} disabled={running}>
                {running ? 'Exporting…' : 'Export'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
