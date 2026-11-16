import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { GeoLocation } from '../../../shared/edits'
import type { MediaEntry, PhotoGeo } from '../../../shared/types'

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
    void window.api.getMapServices().then((s) => {
      if (live) L.tileLayer(`tile://${s.tileKey}/{z}/{x}/{y}.png`, { maxZoom: 19, className: 'map-tiles' }).addTo(map)
    })
    return () => {
      live = false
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

interface Props {
  file: MediaEntry
  /** Switches to the Map view at this photo */
  onShowOnMap?(file: MediaEntry): void
}

/**
 * The Location section of the Viewer's info panel: a small map, the coordinates and where they
 * come from, Show on Map, Copy and Remove (with Undo for the last change).
 */
export default function PhotoLocation({ file, onShowOnMap }: Props): React.JSX.Element | null {
  const [geo, setGeo] = useState<PhotoGeo | null>(null)
  const [undo, setUndo] = useState<{ text: string; location: GeoLocation | null | undefined } | null>(null)
  const [copied, setCopied] = useState(false)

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
    return load()
  }, [file.path])

  /** The sidecar value now: a place, null (hidden), or undefined (EXIF) */
  const sidecarValue = (g: PhotoGeo): GeoLocation | null | undefined =>
    g.source === 'manual' ? g.location : g.location === null && g.exif ? null : undefined

  const set = async (location: GeoLocation | null | undefined, text: string): Promise<void> => {
    if (!geo) return
    const before = sidecarValue(geo)
    await window.api.setLocations([{ path: file.path, location }])
    setUndo({ text, location: before })
    load()
  }

  if (!geo) return null
  const at = geo.location

  return (
    <section className="photo-loc" aria-label="Location">
      <div className="photo-loc-head">
        <h3>Location</h3>
        {geo.source && <span className="photo-loc-source">{geo.source === 'exif' ? 'From camera' : 'Set on the map'}</span>}
      </div>
      {at ? (
        <>
          <MiniMap at={at} />
          <span className="photo-loc-credit">© OpenStreetMap contributors</span>
          <span className="photo-loc-coords">{coords(at)}</span>
          <div className="photo-loc-actions">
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
          <span className="muted small">
            No location.{onShowOnMap ? ' Drag the photo onto the map in the Map view to set one.' : ''}
          </span>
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
