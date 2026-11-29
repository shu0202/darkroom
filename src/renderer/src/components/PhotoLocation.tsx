import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { GeoLocation } from '../../../shared/edits'
import { addStyleLayers, readMapStyle } from '../lib/mapStyle'
import type { MediaEntry, PhotoGeo, Place, SavedLocation } from '../../../shared/types'

const MAP_ZOOM = 14

const coords = (p: GeoLocation): string =>
  `${Math.abs(p.lat).toFixed(4)}° ${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lon).toFixed(4)}° ${p.lon >= 0 ? 'E' : 'W'}`

/** A small map that only shows a place (no panning or zooming) */
function MiniMap({ at }: { at: GeoLocation }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const pinRef = useRef<L.CircleMarker | null>(null)

  useEffect(() => {
    const map = L.map(box.current!, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      touchZoom: false
    })
    mapRef.current = map
    let live = true
    let removeTiles = (): void => undefined
    void window.api.getMapServices().then((s) => {
      if (live) removeTiles = addStyleLayers(map, readMapStyle(), s.tileKey)
    })
    return () => {
      live = false
      removeTiles()
      map.remove()
      mapRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    map.setView([at.lat, at.lon], MAP_ZOOM)
    pinRef.current?.remove()
    pinRef.current = L.circleMarker([at.lat, at.lon], {
      radius: 8,
      color: '#fff',
      weight: 3,
      fillColor: '#4f9cff',
      fillOpacity: 1,
      interactive: false
    }).addTo(map)
  }, [at.lat, at.lon])

  return <div className="photo-loc-map" ref={box} aria-hidden="true" />
}

interface Option {
  key: string
  group: 'Recent' | 'Saved locations' | 'OpenStreetMap'
  place: Place
  /** Kept out of the recent list (it is a saved location already) */
  saved?: boolean
}

const errorText = (err: unknown): string => {
  if (!navigator.onLine) return 'Search is not available offline.'
  const msg = err instanceof Error ? err.message : String(err)
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

/**
 * The "Add a location" field: saved and recent places filter as you type (no network);
 * Enter searches OpenStreetMap Nominatim (or the search service set in Map Services…).
 */
function LocationSearch({
  autoFocus,
  onPick,
  onCancel
}: {
  autoFocus?: boolean
  onPick(option: Option): void
  onCancel?(): void
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState<SavedLocation[]>([])
  const [recent, setRecent] = useState<Place[]>([])
  const [remote, setRemote] = useState<Place[] | null>(null)
  const [searched, setSearched] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hi, setHi] = useState(-1)

  const loadLocal = (): void => {
    void window.api.listLocations().then(setSaved, () => setSaved([]))
    void window.api.recentPlaces().then(setRecent, () => setRecent([]))
  }

  useEffect(() => {
    if (autoFocus) input.current?.focus()
  }, [autoFocus])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [open])

  const q = query.trim().toLowerCase()
  const match = (p: { name: string; detail?: string }): boolean =>
    !q || p.name.toLowerCase().includes(q) || !!p.detail?.toLowerCase().includes(q)
  const options: Option[] = [
    ...recent.filter(match).map((p, i) => ({ key: `r${i}`, group: 'Recent' as const, place: p })),
    ...saved
      .map((l) => ({ name: l.name, detail: l.private ? 'Saved location · Private' : 'Saved location', lat: l.lat, lon: l.lon }))
      .filter(match)
      .map((p, i) => ({ key: `s${i}`, group: 'Saved locations' as const, place: p, saved: true })),
    ...(remote && searched === query.trim()
      ? remote.map((p, i) => ({ key: `o${i}`, group: 'OpenStreetMap' as const, place: p }))
      : [])
  ]

  const pick = (o: Option): void => {
    setOpen(false)
    setQuery('')
    setRemote(null)
    setSearched('')
    setHi(-1)
    onPick(o)
  }

  const search = (text: string): void => {
    setBusy(true)
    setError(null)
    window.api
      .searchPlaces(text)
      .then(
        (list) => {
          setSearched(text)
          setRemote(list)
          // Highlight the first search result
          const local = options.filter((o) => o.group !== 'OpenStreetMap').length
          setHi(list.length ? local : -1)
        },
        (err: unknown) => setError(errorText(err))
      )
      .finally(() => setBusy(false))
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      // First Esc clears the text, the next one closes the field
      if (query || remote || error) {
        setQuery('')
        setRemote(null)
        setSearched('')
        setError(null)
        setHi(-1)
      } else {
        setOpen(false)
        input.current?.blur()
        onCancel?.()
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      if (!options.length) return
      setHi((h) => (e.key === 'ArrowDown' ? (h + 1) % options.length : (h <= 0 ? options.length : h) - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const text = query.trim()
      if (hi >= 0 && options[hi]) pick(options[hi])
      else if (text && text !== searched && !busy) search(text)
      else if (options.length) pick(options[0])
    }
  }

  let lastGroup = ''
  return (
    <div className="photo-loc-search" ref={box}>
      <input
        ref={input}
        type="text"
        value={query}
        placeholder="Add a location"
        aria-label="Add a location"
        aria-expanded={open}
        spellCheck={false}
        onFocus={() => {
          loadLocal()
          setOpen(true)
        }}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
          setError(null)
          setHi(-1)
        }}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div className="photo-loc-results" role="listbox" aria-label="Places">
          {options.map((o, i) => {
            const head = o.group !== lastGroup ? <span className="photo-loc-group">{o.group}</span> : null
            lastGroup = o.group
            return (
              <div key={o.key} style={{ display: 'contents' }}>
                {head}
                <button
                  type="button"
                  role="option"
                  aria-selected={i === hi}
                  className={i === hi ? 'active' : undefined}
                  onPointerEnter={() => setHi(i)}
                  onClick={() => pick(o)}
                >
                  <span>{o.place.name}</span>
                  {o.place.detail && <span className="muted small">{o.place.detail}</span>}
                </button>
              </div>
            )
          })}
          {busy && <span className="photo-loc-note">Searching…</span>}
          {error && <span className="photo-loc-note error">{error}</span>}
          {!busy && !error && remote && searched === query.trim() && !remote.length && (
            <span className="photo-loc-note">No places found for “{searched}”.</span>
          )}
          {!busy && !error && query.trim() && searched !== query.trim() && (
            <span className="photo-loc-note">Press Enter to search OpenStreetMap</span>
          )}
          {!query.trim() && !options.length && (
            <span className="photo-loc-note">Type a place and press Enter to search.</span>
          )}
        </div>
      )}
    </div>
  )
}

interface Props {
  file: MediaEntry
  /** Switches to the Map view at this photo */
  onShowOnMap?(file: MediaEntry): void
  /** Called after the photo's sidecar location changes (set, removed, restored or undone) */
  onLocationChange?(path: string, location: GeoLocation | null | undefined): void
}

/**
 * The Location section of the Viewer's info panel: a small map, the coordinates and where they
 * come from, Show on Map, Copy and Remove (with Undo for the last change).
 */
export default function PhotoLocation({ file, onShowOnMap, onLocationChange }: Props): React.JSX.Element | null {
  const [geo, setGeo] = useState<PhotoGeo | null>(null)
  const [undo, setUndo] = useState<{ text: string; location: GeoLocation | null | undefined } | null>(null)
  const [copied, setCopied] = useState(false)
  const [changing, setChanging] = useState(false)

  const load = (): (() => void) => {
    let live = true
    void window.api.photoGeo(file.path).then(
      (g) => live && setGeo(g),
      () => live && setGeo(null)
    )
    return () => {
      live = false
    }
  }
  useEffect(() => {
    setGeo(null)
    setUndo(null)
    setCopied(false)
    setChanging(false)
    return load()
  }, [file.path])

  /** The sidecar value now: a place, null (hidden), or undefined (EXIF) */
  const sidecarValue = (g: PhotoGeo): GeoLocation | null | undefined =>
    g.source === 'manual' ? g.location : g.location === null && g.exif ? null : undefined

  const set = async (location: GeoLocation | null | undefined, text: string): Promise<void> => {
    if (!geo) return
    const before = sidecarValue(geo)
    await window.api.setLocations([{ path: file.path, location }])
    onLocationChange?.(file.path, location)
    setUndo({ text, location: before })
    load()
  }

  const pickPlace = (o: Option): void => {
    setChanging(false)
    void set({ lat: o.place.lat, lon: o.place.lon }, `Location set to ${o.place.name}`)
    if (!o.saved) void window.api.addRecentPlace(o.place).catch(() => undefined)
  }

  if (!geo) return null
  const at = geo.location

  return (
    <section className="photo-loc" aria-label="Location">
      <div className="photo-loc-head">
        <h3>Location</h3>
        {geo.source && <span className="photo-loc-source">{geo.source === 'exif' ? 'From camera' : 'Set by you'}</span>}
      </div>
      {at ? (
        <>
          <MiniMap at={at} />
          <span className="photo-loc-credit">{readMapStyle().credits.map((c) => c.text).join(' · ')}</span>
          <span className="photo-loc-coords">{coords(at)}</span>
          {changing && <LocationSearch autoFocus onPick={pickPlace} onCancel={() => setChanging(false)} />}
          <div className="photo-loc-actions">
            <button onClick={() => setChanging((c) => !c)}>{changing ? 'Cancel' : 'Change'}</button>
            {onShowOnMap && <button onClick={() => onShowOnMap(file)}>Show on Map</button>}
            <button
              onClick={() => {
                void navigator.clipboard.writeText(`${at.lat.toFixed(6)}, ${at.lon.toFixed(6)}`)
                setCopied(true)
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button className="photo-loc-remove" onClick={() => void set(null, 'Location removed')}>
              Remove
            </button>
          </div>
          {geo.source === 'manual' && geo.exif && (
            <button className="link small photo-loc-link" onClick={() => void set(undefined, 'Camera location restored')}>
              Use the camera's location
            </button>
          )}
        </>
      ) : (
        <>
          <LocationSearch onPick={pickPlace} />
          {onShowOnMap && (
            <span className="muted small">Or drag the photo onto the map in the Map view.</span>
          )}
          {geo.exif && (
            <button className="link small photo-loc-link" onClick={() => void set(undefined, 'Camera location restored')}>
              Use the camera's location
            </button>
          )}
        </>
      )}
      {undo && (
        <span className="photo-loc-undo small">
          {undo.text} ·{' '}
          <button
            className="link small"
            onClick={() => {
              void window.api.setLocations([{ path: file.path, location: undo.location }]).then(() => {
                onLocationChange?.(file.path, undo.location)
                setUndo(null)
                load()
              })
            }}
          >
            Undo
          </button>
        </span>
      )}
    </section>
  )
}
