import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet.markercluster'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import type { FolderListing, GeoPhoto, MediaEntry } from '../../../shared/types'
import { thumbUrl } from '../lib/format'

const SUBFOLDERS_KEY = 'darkroom.map.subfolders'
const MIN_THUMB = 100
const MAX_THUMB = 360
/** Zoom for one photo, and the most that "fit all" zooms in */
const PHOTO_ZOOM = 16
const POPUP_THUMBS = 8

type Tab = 'view' | 'all' | 'none'

/** A photo that has a location */
type Located = GeoPhoto & { lat: number; lon: number }
const isLocated = (p: GeoPhoto): p is Located => p.lat !== undefined && p.lon !== undefined

interface Popup {
  photos: Located[]
  at: L.LatLng
  /** The cluster's area, for Zoom In; none for one photo */
  bounds?: L.LatLngBounds
}

interface Props {
  listing: FolderListing
  /** The thumbnail size slider in the toolbar (100–360); here it sets the filmstrip height */
  size: number
  onCount(count: { located: number; total: number } | null): void
  /** Opens the viewer on `files[index]` */
  onOpenFile(files: MediaEntry[], index: number): void
}

function readSubfolders(): boolean {
  try {
    return localStorage.getItem(SUBFOLDERS_KEY) !== '0'
  } catch {
    return true
  }
}

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })

/** "12 Oct 2026 · 14:02 – 16:40", or two dates when the photos span days */
function timeRange(photos: GeoPhoto[]): string | null {
  const times = photos
    .map((p) => (p.takenAt ? new Date(p.takenAt) : null))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime())
  if (!times.length) return null
  const [first, last] = [times[0], times[times.length - 1]]
  if (dateFmt.format(first) !== dateFmt.format(last)) return `${dateFmt.format(first)} – ${dateFmt.format(last)}`
  const t = timeFmt.format(first) === timeFmt.format(last) ? timeFmt.format(first) : `${timeFmt.format(first)} – ${timeFmt.format(last)}`
  return `${dateFmt.format(first)} · ${t}`
}

const coords = (p: Located): string =>
  `${Math.abs(p.lat).toFixed(4)}° ${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lon).toFixed(4)}° ${p.lon >= 0 ? 'E' : 'W'}`

function photoIcon(p: Located): L.DivIcon {
  const img = document.createElement('img')
  img.src = thumbUrl(p.file)
  img.alt = ''
  img.draggable = false
  return L.divIcon({ html: img, className: 'map-photo', iconSize: [36, 36] })
}

function clusterIcon(cluster: L.MarkerCluster): L.DivIcon {
  const n = cluster.getChildCount()
  const size = n < 10 ? 34 : n < 100 ? 40 : 48
  const el = document.createElement('span')
  el.textContent = String(n)
  return L.divIcon({ html: el, className: 'map-cluster', iconSize: [size, size] })
}

/**
 * The Map view: the photos of the open folder as pins on an OpenStreetMap map, grouped into
 * clusters, and a filmstrip of the photos in the visible area (or all, or those without a location).
 */
export default function MapView({ listing, size, onCount, onOpenFile }: Props): React.JSX.Element {
  const [subfolders, setSubfolders] = useState(readSubfolders)
  const [photos, setPhotos] = useState<GeoPhoto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('view')
  const [bounds, setBounds] = useState<L.LatLngBounds | null>(null)
  const [popup, setPopup] = useState<Popup | null>(null)
  const [popupPos, setPopupPos] = useState<L.Point | null>(null)
  const [active, setActive] = useState<string | null>(null)

  const box = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.MarkerClusterGroup | null>(null)
  const onCountRef = useRef(onCount)
  onCountRef.current = onCount

  // Reads the locations; again when the folder or the subfolder setting changes
  useEffect(() => {
    let live = true
    setPhotos(null)
    setError(null)
    setPopup(null)
    onCountRef.current(null)
    window.api.locatePhotos(listing.path, subfolders).then(
      (list) => {
        if (!live) return
        setPhotos(list)
        onCountRef.current({ located: list.filter(isLocated).length, total: list.length })
      },
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err))
    )
    try {
      localStorage.setItem(SUBFOLDERS_KEY, subfolders ? '1' : '0')
    } catch {
      // only a convenience
    }
    return () => {
      live = false
    }
  }, [listing.path, subfolders])

  // The map itself: made once, removed when the view closes
  useEffect(() => {
    const map = L.map(box.current!, {
      zoomControl: false,
      attributionControl: false,
      worldCopyJump: true,
      minZoom: 2,
      maxZoom: 19
    }).setView([20, 0], 2)
    L.tileLayer('tile://osm/{z}/{x}/{y}.png', { maxZoom: 19, className: 'map-tiles' }).addTo(map)
    // Links open in the browser: the window's open handler takes target="_blank"
    L.control
      .attribution({ prefix: false })
      .addAttribution('© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors')
      .addTo(map)

    const layer = L.markerClusterGroup({
      showCoverageOnHover: false,
      zoomToBoundsOnClick: false,
      spiderfyOnMaxZoom: false,
      maxClusterRadius: 56,
      iconCreateFunction: clusterIcon
    })
    layer.on('clusterclick', (e) => {
      const cluster = (e as L.LeafletEvent & { layer: L.MarkerCluster }).layer
      const list = cluster.getAllChildMarkers().map((m: L.Marker) => (m.options as { photo: Located }).photo)
      setPopup({ photos: list, at: cluster.getLatLng(), bounds: cluster.getBounds() })
    })
    layer.on('click', (e) => {
      const photo = ((e as L.LeafletMouseEvent & { layer: L.Marker }).layer.options as { photo: Located }).photo
      setPopup({ photos: [photo], at: L.latLng(photo.lat, photo.lon) })
    })
    map.addLayer(layer)

    const track = (): void => setBounds(map.getBounds())
    map.on('moveend', track)
    map.on('click', () => setPopup(null))
    mapRef.current = map
    layerRef.current = layer
    track()

    // The map must measure its box again when the window or the filmstrip changes size
    const resize = new ResizeObserver(() => map.invalidateSize())
    resize.observe(box.current!)
    return () => {
      resize.disconnect()
      map.remove()
      mapRef.current = null
      layerRef.current = null
    }
  }, [])

  const located = useMemo(() => (photos ?? []).filter(isLocated), [photos])

  // Pins for the photos, then the map fits them all
  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    layer.addLayers(
      located.map((p) => L.marker([p.lat, p.lon], { icon: photoIcon(p), photo: p, keyboard: false } as L.MarkerOptions))
    )
    if (located.length)
      map.fitBounds(L.latLngBounds(located.map((p) => [p.lat, p.lon])), { padding: [48, 48], maxZoom: PHOTO_ZOOM })
  }, [located])

  // The popup follows its place on the map while the map moves
  useEffect(() => {
    const map = mapRef.current
    if (!map || !popup) {
      setPopupPos(null)
      return
    }
    const place = (): void => setPopupPos(map.latLngToContainerPoint(popup.at))
    place()
    map.on('move zoom viewreset', place)
    return () => {
      map.off('move zoom viewreset', place)
    }
  }, [popup])

  useEffect(() => {
    if (!popup) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPopup(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [popup])

  const inView = useMemo(
    () => (bounds ? located.filter((p) => bounds.contains([p.lat, p.lon])) : located),
    [located, bounds]
  )
  const unlocated = useMemo(() => (photos ?? []).filter((p) => !isLocated(p)), [photos])
  const strip: GeoPhoto[] = tab === 'view' ? inView : tab === 'all' ? (photos ?? []) : unlocated

  const fitAll = (): void => {
    if (located.length)
      mapRef.current?.fitBounds(L.latLngBounds(located.map((p) => [p.lat, p.lon])), {
        padding: [48, 48],
        maxZoom: PHOTO_ZOOM
      })
  }

  const showOnMap = (p: GeoPhoto): void => {
    setActive(p.file.path)
    if (!isLocated(p) || !mapRef.current) return
    const map = mapRef.current
    map.setView([p.lat, p.lon], Math.max(map.getZoom(), PHOTO_ZOOM))
    setPopup({ photos: [p], at: L.latLng(p.lat, p.lon) })
  }

  const open = (list: GeoPhoto[], p: GeoPhoto): void =>
    onOpenFile(
      list.map((x) => x.file),
      list.indexOf(p)
    )

  // The toolbar slider (100–360) → filmstrip thumbnails 56–140 px high
  const thumbH = Math.round(56 + ((size - MIN_THUMB) / (MAX_THUMB - MIN_THUMB)) * 84)

  return (
    <div className="map-view">
      <section className="map-area" aria-label="Map">
        <div className="map" ref={box} />

        <label className="map-option">
          <input type="checkbox" checked={subfolders} onChange={(e) => setSubfolders(e.target.checked)} />
          Include subfolders
        </label>

        <div className="map-controls">
          <div className="map-zoom">
            <button className="icon" aria-label="Zoom in" title="Zoom in" onClick={() => mapRef.current?.zoomIn()}>
              <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <path d="M7 2 V12 M2 7 H12" />
              </svg>
            </button>
            <button className="icon" aria-label="Zoom out" title="Zoom out" onClick={() => mapRef.current?.zoomOut()}>
              <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <path d="M2 7 H12" />
              </svg>
            </button>
          </div>
          <button
            className="icon map-fit"
            aria-label="Show all photos"
            title="Show all photos"
            disabled={!located.length}
            onClick={fitAll}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M1 5 V1 H5 M11 1 H15 V5 M15 11 V15 H11 M5 15 H1 V11" />
            </svg>
          </button>
        </div>

        {(photos === null || error || !located.length) && (
          <div className="map-status" role="status">
            {error ?? (photos === null ? 'Reading locations…' : 'No photos here have a location.')}
          </div>
        )}

        {popup && popupPos && (
          <MapPopup popup={popup} pos={popupPos} onClose={() => setPopup(null)} onOpen={open} map={mapRef.current} />
        )}
      </section>

      <section className="filmstrip" aria-label="Filmstrip">
        <div className="filmstrip-head">
          <div className="filmstrip-tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'view'} onClick={() => setTab('view')}>
              In view · {inView.length}
            </button>
            <button role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
              All · {photos?.length ?? 0}
            </button>
            <button role="tab" aria-selected={tab === 'none'} onClick={() => setTab('none')}>
              No location · {unlocated.length}
            </button>
          </div>
          <span className="muted small">Click to show on the map · double-click to open</span>
        </div>
        <div className="filmstrip-row" style={{ '--strip-h': `${thumbH}px` } as React.CSSProperties}>
          {strip.map((p) => (
            <button
              key={p.file.path}
              className={active === p.file.path ? 'strip-thumb active' : 'strip-thumb'}
              title={`${p.file.name}${isLocated(p) ? '' : '\nNo location'}`}
              onClick={() => showOnMap(p)}
              onDoubleClick={() => open(strip, p)}
            >
              <img src={thumbUrl(p.file)} alt="" loading="lazy" draggable={false} />
              {!isLocated(p) && <span className="badge">No GPS</span>}
            </button>
          ))}
          {photos !== null && !strip.length && (
            <span className="muted filmstrip-empty">
              {tab === 'view' ? 'No photos in this part of the map.' : 'None.'}
            </span>
          )}
        </div>
      </section>
    </div>
  )
}

function MapPopup({
  popup,
  pos,
  map,
  onClose,
  onOpen
}: {
  popup: Popup
  pos: L.Point
  map: L.Map | null
  onClose(): void
  onOpen(list: GeoPhoto[], p: GeoPhoto): void
}): React.JSX.Element {
  const { photos } = popup
  const one = photos.length === 1 ? photos[0] : null
  const shown = photos.slice(0, POPUP_THUMBS)
  const rest = photos.length - shown.length
  const range = timeRange(photos)
  const canZoom = !!popup.bounds && !!map && map.getZoom() < map.getMaxZoom()

  return (
    <div
      className="map-popup"
      role="dialog"
      aria-label={one ? one.file.name : `${photos.length} photos`}
      style={{ left: pos.x, top: pos.y }}
      // Leaflet would take these as clicks and drags on the map
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="map-popup-head">
        <strong>{one ? one.file.name : `${photos.length} photos`}</strong>
        <button className="icon" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      {range && <span className="muted small">{range}</span>}
      {one ? (
        <button className="map-popup-photo" onClick={() => onOpen(photos, one)} title="Open">
          <img src={thumbUrl(one.file)} alt="" />
        </button>
      ) : (
        <div className="map-popup-grid">
          {shown.map((p, i) => (
            <button key={p.file.path} title={p.file.name} onClick={() => onOpen(photos, p)}>
              <img src={thumbUrl(p.file)} alt="" />
              {rest > 0 && i === shown.length - 1 && <span>+{rest + 1}</span>}
            </button>
          ))}
        </div>
      )}
      {one && <span className="muted small">{coords(one)}</span>}
      <div className="map-popup-actions">
        {one ? (
          <button className="primary" onClick={() => onOpen(photos, one)}>
            Open
          </button>
        ) : (
          <>
            <button className="primary" onClick={() => onOpen(photos, photos[0])}>
              Open
            </button>
            {canZoom && (
              <button
                onClick={() => {
                  map!.fitBounds(popup.bounds!, { padding: [48, 48] })
                  onClose()
                }}
              >
                Zoom In
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
