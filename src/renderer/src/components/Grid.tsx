import { useEffect, useState } from 'react'
import type { Preset } from '../../../shared/presets'
import type { FolderEntry, FolderListing, MediaEntry } from '../../../shared/types'
import { startFileDrag, useFolderDrop } from '../lib/drag'
import { thumbUrl } from '../lib/format'
import { usePresets } from '../lib/presets'
import { stockFor } from '../lib/stocks'
import FilmArt from './FilmBox'
import { LabelChips } from './Labels'
import Spinner from './Spinner'

const mod = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl'

interface Props {
  listing: FolderListing
  size: number
  onOpenFolder(path: string): void
  onOpenFile(index: number): void
  onEditLabels(folder: FolderEntry, at: { x: number; y: number }): void
  onMoveFiles(paths: string[], dest: string): void
  /** Applies a preset to the saved edits of the selected photos, at `amount` percent */
  onApplyPreset(paths: string[], preset: Preset, amount: number): void
}

export default function Grid({
  listing,
  size,
  onOpenFolder,
  onOpenFile,
  onEditLabels,
  onMoveFiles,
  onApplyPreset
}: Props): React.JSX.Element {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const [dragging, setDragging] = useState<ReadonlySet<string>>(new Set())
  const { over, dropProps } = useFolderDrop(onMoveFiles)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setSelected(new Set())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!listing.folders.length && !listing.files.length) {
    return <div className="empty">This folder has no photos or subfolders.</div>
  }

  // ⌘/Ctrl-click adds or removes one photo, Shift-click selects a range, a plain click opens the photo
  const clickFile = (e: React.MouseEvent, i: number): void => {
    const path = listing.files[i].path
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(selected)
      if (!next.delete(path)) next.add(path)
      setSelected(next)
      setAnchor(i)
    } else if (e.shiftKey) {
      const from = Math.min(anchor ?? i, i)
      const to = Math.max(anchor ?? i, i)
      setSelected(new Set(listing.files.slice(from, to + 1).map((f) => f.path)))
    } else {
      setSelected(new Set())
      onOpenFile(i)
    }
  }

  // Dragging a selected photo takes the whole selection with it
  const dragFile = (e: React.DragEvent, f: MediaEntry): void => {
    const paths = selected.has(f.path)
      ? listing.files.filter((x) => selected.has(x.path)).map((x) => x.path)
      : [f.path]
    startFileDrag(e, paths)
    setDragging(new Set(paths))
  }

  const selectedPaths = listing.files.filter((f) => selected.has(f.path)).map((f) => f.path)

  return (
    <main className="grid" style={{ '--thumb': `${size}px` } as React.CSSProperties}>
      {selectedPaths.length > 0 && (
        <SelectionBar
          count={selectedPaths.length}
          onApply={(preset, amount) => onApplyPreset(selectedPaths, preset, amount)}
          onClear={() => setSelected(new Set())}
        />
      )}
      {listing.folders.map((f) => {
        const stock = stockFor(f.labels)
        return (
          <button
            key={f.path}
            className={over === f.path ? 'tile folder drop-target' : 'tile folder'}
            title={`${f.name}\nRight-click to edit labels · Drop photos here to move them`}
            onClick={() => onOpenFolder(f.path)}
            onContextMenu={(e) => {
              e.preventDefault()
              onEditLabels(f, { x: e.clientX, y: e.clientY })
            }}
            {...dropProps(f.path)}
          >
            {stock ? (
              <div className="frame film">
                <FilmArt stock={stock} />
              </div>
            ) : (
              <div className="frame">
                <FolderIcon />
              </div>
            )}
            <span className="name">{f.name}</span>
            <LabelChips labels={f.labels} />
          </button>
        )
      })}
      {listing.files.map((f, i) => (
        <button
          key={f.path}
          className={['tile', selected.has(f.path) && 'selected', dragging.has(f.path) && 'dragging']
            .filter(Boolean)
            .join(' ')}
          title={`${f.name}\nDrag onto a folder to move · ${mod}-click or Shift-click to select more`}
          aria-pressed={selected.has(f.path)}
          draggable
          onClick={(e) => clickFile(e, i)}
          onContextMenu={(e) => {
            e.preventDefault()
            void window.api.showFileMenu(f.path)
          }}
          onDragStart={(e) => dragFile(e, f)}
          onDragEnd={() => setDragging(new Set())}
        >
          <div className="frame">
            <Thumb file={f} />
            {f.kind === 'raw' && <span className="badge">{f.ext.toUpperCase()}</span>}
            {f.edited && (
              <span className="badge edited" title="Edited">
                ✎
              </span>
            )}
          </div>
          <span className="name">{f.name}</span>
        </button>
      ))}
    </main>
  )
}

/** The presets as the editor lists them: Favorites, each group, then the presets without a group */
function presetMenu(presets: Preset[]): [string, Preset[]][] {
  const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  const out: [string, Preset[]][] = []
  const fav = presets.filter((p) => p.favorite)
  if (fav.length) out.push(['Favorites', fav])
  const groups = [...new Set(presets.map((p) => p.group).filter((g): g is string => !!g))].sort(byName)
  for (const g of groups) out.push([g, presets.filter((p) => p.group === g)])
  const rest = presets.filter((p) => !p.group)
  if (rest.length) out.push(['User Presets', rest])
  return out
}

/** Shown while photos are selected: apply a preset to all of them at once */
function SelectionBar({
  count,
  onApply,
  onClear
}: {
  count: number
  onApply(p: Preset, amount: number): void
  onClear(): void
}): React.JSX.Element {
  const { presets } = usePresets()
  // As the editor's Amount slider: 0 = no change, 100 = the preset as saved, 200 = twice its change
  const [amount, setAmount] = useState(100)
  return (
    <div className="selection-bar" role="toolbar" aria-label="Selected photos">
      <span>
        {count} photo{count === 1 ? '' : 's'} selected
      </span>
      <select
        value=""
        disabled={!presets.length}
        aria-label="Apply a preset to the selected photos"
        onChange={(e) => {
          const preset = presets.find((p) => p.id === e.target.value)
          if (preset) onApply(preset, amount)
        }}
      >
        <option value="" disabled>
          {presets.length ? 'Apply Preset…' : 'No presets yet'}
        </option>
        {presetMenu(presets).map(([title, list]) => (
          <optgroup key={title} label={title}>
            {list.map((p) => (
              <option key={`${title}/${p.id}`} value={p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <label className="selection-amount" title="Amount: how strongly the preset is applied (double-click: 100)" onDoubleClick={() => setAmount(100)}>
        <span>Amount</span>
        <input type="range" min={0} max={200} step={5} value={amount} onChange={(e) => setAmount(Number(e.target.value))} aria-label="Preset amount" />
        <span className="selection-amount-value">{amount}</span>
      </label>
      <button className="icon" aria-label="Clear the selection" title="Clear the selection (Esc)" onClick={onClear}>
        ×
      </button>
    </div>
  )
}

function Thumb({ file }: { file: MediaEntry }): React.JSX.Element {
  const url = thumbUrl(file)
  const [failed, setFailed] = useState(false)
  // The URL, not a flag: new edits change it, and the sign shows again until the new image is there
  const [loaded, setLoaded] = useState<string | null>(null)
  if (failed) return <span className="muted small">No preview</span>
  return (
    <>
      <img
        src={url}
        loading="lazy"
        decoding="async"
        alt=""
        draggable={false}
        onLoad={() => setLoaded(url)}
        onError={() => setFailed(true)}
      />
      {loaded !== url && <Spinner />}
    </>
  )
}

function FolderIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="44%" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  )
}
