import { useEffect, useState } from 'react'
import { formatOffset, parseOffset, type Track } from '../lib/gpx'

/** Choices for the largest time between a photo and the nearest track point */
export const MAX_GAPS_MIN = [1, 5, 15, 60]

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })

/** "12 Oct 2026 · 09:12 – 17:48 UTC" */
function span(t: Track): string {
  const [a, b] = [new Date(t.start), new Date(t.end)]
  const day = dateFmt.format(a) === dateFmt.format(b) ? dateFmt.format(a) : `${dateFmt.format(a)} – ${dateFmt.format(b)}`
  return `${day} · ${timeFmt.format(a)} – ${timeFmt.format(b)} UTC`
}

const photosText = (n: number): string => `${n} photo${n === 1 ? '' : 's'}`

export interface MatchSummary {
  /** Photos the panel works on: the filmstrip selection, else every photo */
  target: number
  selection: boolean
  /** Will get a location */
  taggable: number
  /** On the tracks, but they have a location already and Replace is off */
  kept: number
  tooFar: number
  noTime: number
}

interface Props {
  tracks: Track[]
  loading: boolean
  note: string | null
  offset: number | null
  maxGapMin: number
  replace: boolean
  summary: MatchSummary | null
  onLoad(): void
  onRemove(id: string): void
  onShow(track: Track): void
  onOffset(min: number): void
  onGuess(): void
  onMaxGap(min: number): void
  onReplace(on: boolean): void
  onApply(): void
  onClose(): void
}

/** Tracklog panel of the Map view: GPX files, the camera clock's offset, and Auto-tag */
export default function TracklogPanel(props: Props): React.JSX.Element {
  const { tracks, offset, summary } = props
  // The offset field keeps what the user types until it is a valid offset
  const [draft, setDraft] = useState(offset === null ? '' : formatOffset(offset))
  useEffect(() => setDraft(offset === null ? '' : formatOffset(offset)), [offset])

  const commit = (): void => {
    const min = parseOffset(draft)
    if (min === null) setDraft(offset === null ? '' : formatOffset(offset))
    else props.onOffset(min)
  }
  const step = (by: number): void => {
    if (offset !== null) props.onOffset(Math.max(-12 * 60, Math.min(14 * 60, offset + by)))
  }

  return (
    <aside
      className="tracklog"
      aria-label="Tracklog"
      // Leaflet would take these as clicks and drags on the map
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="tracklog-head">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#f0a640" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M2 13 C 5 9, 6 11, 8 7 S 12 3, 14 3" />
          <circle cx="2" cy="13" r="1.5" />
          <circle cx="14" cy="3" r="1.5" />
        </svg>
        <h2>Tracklog</h2>
        <button className="icon" aria-label="Close tracklog panel" title="Close" onClick={props.onClose}>
          ×
        </button>
      </div>

      {tracks.map((t) => (
        <div className="tracklog-file" key={t.id}>
          <button className="tracklog-file-name" title="Show on the map" onClick={() => props.onShow(t)}>
            <strong>{t.name}</strong>
            <span className="muted small">
              {span(t)} · {t.km.toFixed(1)} km · {t.points.toLocaleString()} points
            </span>
          </button>
          <button className="icon" aria-label={`Remove ${t.name}`} title="Remove" onClick={() => props.onRemove(t.id)}>
            ×
          </button>
        </div>
      ))}
      <button onClick={props.onLoad} disabled={props.loading}>
        {props.loading ? 'Loading…' : tracks.length ? 'Load Another…' : 'Load Tracklog…'}
      </button>
      {props.note && <span className="tracklog-note">{props.note}</span>}
      {!tracks.length && (
        <span className="muted small">
          A .gpx file from a phone app, watch or GPS logger. Photos get the place where the track was at their capture time.
        </span>
      )}

      {tracks.length > 0 && (
        <>
          <div className="tracklog-field">
            <span className="tracklog-label">Camera clock</span>
            <div className="tracklog-offset">
              <span className="muted">UTC</span>
              <button aria-label="15 minutes earlier" title="−15 min" onClick={() => step(-15)}>
                −
              </button>
              <input
                aria-label="Camera clock offset from UTC (hours:minutes)"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commit()
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault()
                    step(e.key === 'ArrowUp' ? 15 : -15)
                  }
                }}
              />
              <button aria-label="15 minutes later" title="+15 min" onClick={() => step(15)}>
                +
              </button>
              <button className="link small" onClick={props.onGuess} title="Use the offset that matches the most photos">
                Guess
              </button>
            </div>
            <span className="muted small">
              The time zone the camera's clock was set to. A clock that was a few minutes wrong can be fixed here too. The
              pins on the map move while you change it.
            </span>
          </div>

          <label className="tracklog-field">
            <span className="tracklog-label">Max distance in time</span>
            <select value={props.maxGapMin} onChange={(e) => props.onMaxGap(Number(e.target.value))}>
              {MAX_GAPS_MIN.map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : '1 hour'}
                </option>
              ))}
            </select>
          </label>

          {summary && (
            <div className="tracklog-summary">
              <span>
                <strong>{summary.taggable}</strong> of {photosText(summary.target)}
                {summary.selection ? ' selected' : ''} {summary.taggable === 1 ? 'gets' : 'get'} a location.
              </span>
              {summary.kept > 0 && (
                <span className="small">
                  {photosText(summary.kept)} on the track already {summary.kept === 1 ? 'has a location and stays as it is' : 'have a location and stay as they are'}.
                </span>
              )}
              {summary.tooFar > 0 && (
                <span className="small">
                  {photosText(summary.tooFar)} {summary.tooFar === 1 ? 'is' : 'are'} more than {props.maxGapMin} min from the track.
                </span>
              )}
              {summary.noTime > 0 && (
                <span className="small">
                  {photosText(summary.noTime)} {summary.noTime === 1 ? 'has' : 'have'} no capture time.
                </span>
              )}
              <label className="small">
                <input type="checkbox" checked={props.replace} onChange={(e) => props.onReplace(e.target.checked)} /> Replace
                locations the photos already have
              </label>
            </div>
          )}

          <button className="primary" disabled={!summary?.taggable} onClick={props.onApply}>
            Auto-tag {summary ? photosText(summary.taggable) : 'photos'}
          </button>
          <span className="muted small">Select photos in the filmstrip to tag only those.</span>
        </>
      )}
    </aside>
  )
}
