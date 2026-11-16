import { useEffect, useState } from 'react'
import { MAX_RADIUS_M, MIN_RADIUS_M } from '../../../shared/geo'
import type { SavedLocation } from '../../../shared/types'

/** "350 m", "1.2 km", "25 km" */
export function formatRadius(m: number): string {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`
  return m < 10_000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 1000)} km`
}

// The radius slider is logarithmic: 20 m … 200 km in equal steps of size
const SLIDER_STEPS = 1000
const toSlider = (m: number): number =>
  Math.round((Math.log(m / MIN_RADIUS_M) / Math.log(MAX_RADIUS_M / MIN_RADIUS_M)) * SLIDER_STEPS)
const fromSlider = (v: number): number => MIN_RADIUS_M * (MAX_RADIUS_M / MIN_RADIUS_M) ** (v / SLIDER_STEPS)

interface Props {
  locations: SavedLocation[]
  /** Photos here inside each location, by id */
  counts: Map<string, number>
  active: string | null
  onSelect(id: string | null): void
  onNew(): void
  onChange(loc: SavedLocation): void
  onMoveHere(loc: SavedLocation): void
  onDelete(loc: SavedLocation): void
  onClose(): void
}

function LockIcon(): React.JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="2" y="5" width="8" height="6" rx="1" />
      <path d="M4 5 V3.5 a2 2 0 0 1 4 0 V5" />
    </svg>
  )
}

/** Saved Locations panel of the Map view: named circles, a photo count each, private ones */
export default function SavedLocationsPanel(props: Props): React.JSX.Element {
  const { locations, counts, active } = props
  const current = locations.find((l) => l.id === active) ?? null
  // The name field keeps what the user types until Enter or leaving the field
  const [name, setName] = useState(current?.name ?? '')
  useEffect(() => setName(current?.name ?? ''), [current?.id, current?.name])

  const commitName = (): void => {
    if (current && name.trim() && name.trim() !== current.name) props.onChange({ ...current, name: name.trim() })
    else setName(current?.name ?? '')
  }

  return (
    <aside
      className="tracklog saved-locations"
      aria-label="Saved Locations"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="tracklog-head">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#4f9cff" strokeWidth="1.5" aria-hidden="true">
          <circle cx="8" cy="8" r="6" strokeDasharray="2.5 2" />
          <circle cx="8" cy="8" r="1.6" fill="#4f9cff" />
        </svg>
        <h2>Saved Locations</h2>
        <button className="link small" onClick={props.onNew} title="A new location at the centre of the map">
          + New
        </button>
        <button className="icon" aria-label="Close saved locations" title="Close" onClick={props.onClose}>
          ×
        </button>
      </div>

      {!locations.length && (
        <span className="muted small">
          Name the places you come back to. Click one to see its photos; mark home as private so its photos never get GPS
          data in exports.
        </span>
      )}

      <div className="saved-list" role="listbox" aria-label="Saved locations">
        {locations.map((l) => (
          <button
            key={l.id}
            role="option"
            aria-selected={l.id === active}
            className={l.id === active ? 'saved-row active' : 'saved-row'}
            onClick={() => props.onSelect(l.id === active ? null : l.id)}
          >
            <span className={l.private ? 'saved-ring private' : 'saved-ring'} aria-hidden="true" />
            <span className="saved-name">{l.name}</span>
            {l.private && (
              <span className="saved-private" title="Private: no GPS in exports">
                <LockIcon />
              </span>
            )}
            <span className="muted small">{counts.get(l.id) ?? 0}</span>
          </button>
        ))}
      </div>

      {current && (
        <div className="saved-edit">
          <label className="tracklog-field">
            <span className="tracklog-label">Name</span>
            <input
              className="saved-input"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => e.key === 'Enter' && commitName()}
            />
          </label>
          <label className="tracklog-field">
            <span className="tracklog-label">
              Radius <span className="muted">{formatRadius(current.radius)}</span>
            </span>
            <input
              type="range"
              min={0}
              max={SLIDER_STEPS}
              value={toSlider(current.radius)}
              style={{ '--lo': -1, '--hi': toSlider(current.radius) / SLIDER_STEPS } as React.CSSProperties}
              onChange={(e) => props.onChange({ ...current, radius: Math.round(fromSlider(Number(e.target.value))) })}
              aria-label="Radius"
            />
          </label>
          <label className="saved-check">
            <input type="checkbox" checked={current.private} onChange={(e) => props.onChange({ ...current, private: e.target.checked })} />
            <span>
              Private
              <span className="muted small"> · photos taken here never get GPS data in exports</span>
            </span>
          </label>
          <span className="muted small">Drag the dot in the middle of the circle to move it.</span>
          <div className="saved-actions">
            <button onClick={() => props.onMoveHere(current)}>Move to Map Centre</button>
            <button className="saved-delete" onClick={() => props.onDelete(current)}>
              Delete
            </button>
          </div>
        </div>
      )}
    </aside>
  )
}
