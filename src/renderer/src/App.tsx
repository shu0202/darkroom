import { useCallback, useEffect, useState } from 'react'
import { defaultParams } from '../../shared/edits'
import type { Preset } from '../../shared/presets'
import type { FolderEntry, FolderListing, MoveResult } from '../../shared/types'
import Grid from './components/Grid'
import { LabelChips, LabelPopover } from './components/Labels'
import Editor from './components/Editor'
import Viewer from './components/Viewer'
import { useFolderDrop } from './lib/drag'

const shortcut = navigator.userAgent.includes('Mac') ? '⌘O' : 'Ctrl+O'

interface LabelTarget {
  path: string
  name: string
  at: { x: number; y: number }
}

interface MoveNotice {
  text: string
  /** Undoes the action: moves the photos back, or puts back the edits a preset replaced */
  undo?(): void
}

const NOTICE_MS = 10_000
const MIN_THUMB = 100
const MAX_THUMB = 360
const DEFAULT_THUMB = 180
const photos = (n: number): string => `${n} photo${n === 1 ? '' : 's'}`
const nameOf = (dir: string): string => dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir

export default function App(): React.JSX.Element {
  const [listing, setListing] = useState<FolderListing | null>(null)
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const [editing, setEditing] = useState(false)
  const [thumbSize, setThumbSize] = useState(DEFAULT_THUMB)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [knownLabels, setKnownLabels] = useState<string[]>([])
  const [labelTarget, setLabelTarget] = useState<LabelTarget | null>(null)
  const [notice, setNotice] = useState<MoveNotice | null>(null)

  const load = useCallback(async (task: () => Promise<FolderListing | null>) => {
    setError(null)
    try {
      const next = await task()
      if (next) {
        setListing(next)
        setOpenIndex(null)
        setEditing(false)
        setLabelTarget(null)
        setNotice(null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void load(() => window.api.restoreLastFolder()).finally(() => setReady(true))
    window.api.allLabels().then(setKnownLabels, () => undefined)
  }, [load])

  // File menu actions arrive from the main process
  useEffect(() => {
    const offOpened = window.api.onFolderOpened((next) => void load(async () => next))
    const offClosed = window.api.onFolderClosed(() => {
      setListing(null)
      setOpenIndex(null)
      setEditing(false)
      setLabelTarget(null)
      setError(null)
      setNotice(null)
    })
    return () => {
      offOpened()
      offClosed()
    }
  }, [load])

  // Outside the viewer, View → Zoom changes the thumbnail size
  useEffect(() => {
    if (openIndex !== null) return
    return window.api.onZoom((cmd) =>
      setThumbSize((size) =>
        cmd === 'in' ? Math.min(MAX_THUMB, size + 40) : cmd === 'out' ? Math.max(MIN_THUMB, size - 40) : DEFAULT_THUMB
      )
    )
  }, [openIndex])

  useEffect(() => {
    document.title = listing ? `${listing.trail.at(-1)?.name} — Darkroom` : 'Darkroom'
  }, [listing])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(t)
  }, [notice])

  const openFolder = (): void => void load(() => window.api.openFolder())
  const openEditor = useCallback(() => setEditing(true), [])

  // Keeps the grid's "edited" badge and the edited thumbnails in step with the sidecar files
  const markEdited = useCallback(
    (path: string, edited: boolean) =>
      setListing((l) => {
        // Every save gets a new time, so the grid and the viewer load the new render
        if (!l || !l.files.some((f) => f.path === path)) return l
        return { ...l, files: l.files.map((f) => (f.path === path ? { ...f, edited, editedAt: Date.now() } : f)) }
      }),
    []
  )
  const goTo = (dir: string): void => void load(() => window.api.listFolder(dir))

  // Batch apply from the grid; Undo writes back what each photo had before
  const applyPresetTo = async (paths: string[], preset: Preset, amount: number): Promise<void> => {
    try {
      const done = await window.api.applyPreset(preset.id, paths, amount)
      done.forEach((d) => markEdited(d.path, d.edited))
      setNotice({
        text: `Applied “${preset.name}”${amount !== 100 ? ` at ${amount} %` : ''} to ${photos(done.length)}`,
        undo: () =>
          void (async () => {
            setNotice(null)
            for (const d of done) markEdited(d.path, await window.api.saveEdit(d.path, d.before ?? defaultParams()))
          })().catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      })
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))
    }
  }

  // Photos are only dragged out of the folder on screen, so that is where Undo puts them back
  const moveFiles = async (paths: string[], dest: string, undoTo?: string): Promise<void> => {
    if (!listing) return
    const here = listing.path
    let result: MoveResult
    try {
      result = await window.api.moveFiles(paths, dest)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    await load(() => window.api.listFolder(here))
    const { moved, skipped } = result
    if (skipped.length) {
      const reasons = [...new Set(skipped.map((s) => s.reason))].join(' · ')
      setError(`${photos(skipped.length)} not moved: ${reasons}`)
    }
    if (!moved.length) return
    if (undoTo) {
      setNotice({ text: `Moved ${photos(moved.length)} back` })
    } else {
      const back = moved.map((m) => m.to)
      setNotice({
        text: `Moved ${photos(moved.length)} to ${nameOf(dest)}`,
        undo: () => void moveFiles(back, here, here)
      })
    }
  }
  const dropOnFolder = (paths: string[], dest: string): void => void moveFiles(paths, dest)
  const trailDrop = useFolderDrop(dropOnFolder)

  const applyLabels = (dir: string, labels: string[]): void =>
    setListing((l) =>
      l && {
        ...l,
        labels: l.path === dir ? labels : l.labels,
        folders: l.folders.map((f) => (f.path === dir ? { ...f, labels } : f))
      }
    )

  const saveLabels = async (dir: string, labels: string[]): Promise<void> => {
    applyLabels(dir, labels)
    try {
      applyLabels(dir, await window.api.setLabels(dir, labels))
      setKnownLabels(await window.api.allLabels())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const editLabels = (folder: FolderEntry, at: LabelTarget['at']): void =>
    setLabelTarget({ path: folder.path, name: folder.name, at })
  const closeLabels = useCallback(() => setLabelTarget(null), [])

  const labelsOf = (dir: string): string[] =>
    listing?.path === dir
      ? listing.labels
      : (listing?.folders.find((f) => f.path === dir)?.labels ?? [])

  return (
    <div className="app">
      {listing && (
        <header className="toolbar">
          <nav className="trail" aria-label="Folder path">
            {listing.trail.map((t, i) => (
              <span key={t.path}>
                {i > 0 && <span className="sep">/</span>}
                <button
                  className={trailDrop.over === t.path ? 'link drop-target' : 'link'}
                  disabled={i === listing.trail.length - 1}
                  onClick={() => goTo(t.path)}
                  {...trailDrop.dropProps(t.path)}
                >
                  {t.name}
                </button>
              </span>
            ))}
          </nav>
          <LabelChips labels={listing.labels} />
          <button
            className="icon small label-edit"
            title="Edit labels of this folder"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              editLabels({ path: listing.path, name: listing.trail.at(-1)?.name ?? listing.path }, {
                x: r.left,
                y: r.bottom + 4
              })
            }}
          >
            {listing.labels.length ? 'Edit' : '+ Label'}
          </button>
          <div className="spacer" />
          <span className="muted">
            {listing.files.length} photo{listing.files.length === 1 ? '' : 's'}
          </span>
          <input
            type="range"
            min={MIN_THUMB}
            max={MAX_THUMB}
            value={thumbSize}
            // Fill from the left edge (-1 passes the knob inset) to the value
            style={{ '--lo': -1, '--hi': (thumbSize - MIN_THUMB) / (MAX_THUMB - MIN_THUMB) } as React.CSSProperties}
            onChange={(e) => setThumbSize(Number(e.target.value))}
            aria-label="Thumbnail size"
          />
        </header>
      )}

      {error && <div className="error">{error}</div>}
      {notice && (
        <div className="notice" role="status">
          <span>{notice.text}</span>
          {notice.undo && (
            <button className="link" onClick={notice.undo}>
              Undo
            </button>
          )}
          <button className="icon" aria-label="Dismiss" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      )}

      {listing ? (
        <Grid
          key={`grid:${listing.path}`}
          listing={listing}
          size={thumbSize}
          onOpenFolder={goTo}
          onOpenFile={setOpenIndex}
          onEditLabels={editLabels}
          onMoveFiles={dropOnFolder}
          onApplyPreset={(paths, preset, amount) => void applyPresetTo(paths, preset, amount)}
        />
      ) : (
        ready && (
          <div className="empty">
            <p>Choose a folder with photos to start.</p>
            <button className="primary" onClick={openFolder}>
              Open Folder…
            </button>
            <p className="muted small">or use File → Open Folder… ({shortcut})</p>
          </div>
        )
      )}

      {labelTarget && (
        <LabelPopover
          key={`labels:${labelTarget.path}`}
          title={labelTarget.name}
          labels={labelsOf(labelTarget.path)}
          known={knownLabels}
          at={labelTarget.at}
          onChange={(labels) => void saveLabels(labelTarget.path, labels)}
          onClose={closeLabels}
        />
      )}

      {listing && openIndex !== null && listing.files[openIndex] && (editing ? (
        <Editor
          file={listing.files[openIndex]}
          onClose={() => setEditing(false)}
          onSaved={markEdited}
        />
      ) : (
        <Viewer
          files={listing.files}
          index={openIndex}
          onIndex={setOpenIndex}
          onClose={() => setOpenIndex(null)}
          onEdit={openEditor}
        />
      ))}
    </div>
  )
}
