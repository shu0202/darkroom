import { useCallback, useEffect, useState } from 'react'
import type { FolderEntry, FolderListing } from '../../shared/types'
import Grid from './components/Grid'
import { LabelChips, LabelPopover } from './components/Labels'
import Viewer from './components/Viewer'

const shortcut = navigator.userAgent.includes('Mac') ? '⌘O' : 'Ctrl+O'

interface LabelTarget {
  path: string
  name: string
  at: { x: number; y: number }
}

export default function App(): React.JSX.Element {
  const [listing, setListing] = useState<FolderListing | null>(null)
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const [thumbSize, setThumbSize] = useState(180)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [knownLabels, setKnownLabels] = useState<string[]>([])
  const [labelTarget, setLabelTarget] = useState<LabelTarget | null>(null)

  const load = useCallback(async (task: () => Promise<FolderListing | null>) => {
    setError(null)
    try {
      const next = await task()
      if (next) {
        setListing(next)
        setOpenIndex(null)
        setLabelTarget(null)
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
      setLabelTarget(null)
      setError(null)
    })
    return () => {
      offOpened()
      offClosed()
    }
  }, [load])

  useEffect(() => {
    document.title = listing ? `${listing.trail.at(-1)?.name} — Darkroom` : 'Darkroom'
  }, [listing])

  const openFolder = (): void => void load(() => window.api.openFolder())
  const goTo = (dir: string): void => void load(() => window.api.listFolder(dir))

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
                  className="link"
                  disabled={i === listing.trail.length - 1}
                  onClick={() => goTo(t.path)}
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
            min={100}
            max={360}
            value={thumbSize}
            onChange={(e) => setThumbSize(Number(e.target.value))}
            aria-label="Thumbnail size"
          />
        </header>
      )}

      {error && <div className="error">{error}</div>}

      {listing ? (
        <Grid
          listing={listing}
          size={thumbSize}
          onOpenFolder={goTo}
          onOpenFile={setOpenIndex}
          onEditLabels={editLabels}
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
          key={labelTarget.path}
          title={labelTarget.name}
          labels={labelsOf(labelTarget.path)}
          known={knownLabels}
          at={labelTarget.at}
          onChange={(labels) => void saveLabels(labelTarget.path, labels)}
          onClose={closeLabels}
        />
      )}

      {listing && openIndex !== null && (
        <Viewer
          files={listing.files}
          index={openIndex}
          onIndex={setOpenIndex}
          onClose={() => setOpenIndex(null)}
        />
      )}
    </div>
  )
}
