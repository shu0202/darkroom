import { useState } from 'react'
import type { FolderEntry, FolderListing, MediaEntry } from '../../../shared/types'
import { thumbUrl } from '../lib/format'
import { stockFor } from '../lib/stocks'
import Canister from './Canister'
import { LabelChips } from './Labels'

interface Props {
  listing: FolderListing
  size: number
  onOpenFolder(path: string): void
  onOpenFile(index: number): void
  onEditLabels(folder: FolderEntry, at: { x: number; y: number }): void
}

export default function Grid({ listing, size, onOpenFolder, onOpenFile, onEditLabels }: Props): React.JSX.Element {
  if (!listing.folders.length && !listing.files.length) {
    return <div className="empty">This folder has no photos or subfolders.</div>
  }

  return (
    <main className="grid" style={{ '--thumb': `${size}px` } as React.CSSProperties}>
      {listing.folders.map((f) => {
        const stock = stockFor(f.labels)
        return (
          <button
            key={f.path}
            className="tile folder"
            title={`${f.name}\nRight-click to edit labels`}
            onClick={() => onOpenFolder(f.path)}
            onContextMenu={(e) => {
              e.preventDefault()
              onEditLabels(f, { x: e.clientX, y: e.clientY })
            }}
          >
            {stock ? (
              <div className="frame film">
                <Canister stock={stock} />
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
        <button key={f.path} className="tile" onClick={() => onOpenFile(i)} title={f.name}>
          <div className="frame">
            <Thumb file={f} />
            {f.kind === 'raw' && <span className="badge">{f.ext.toUpperCase()}</span>}
          </div>
          <span className="name">{f.name}</span>
        </button>
      ))}
    </main>
  )
}

function Thumb({ file }: { file: MediaEntry }): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  if (failed) return <span className="muted small">No preview</span>
  return <img src={thumbUrl(file)} loading="lazy" decoding="async" alt="" onError={() => setFailed(true)} />
}

function FolderIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="44%" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  )
}
