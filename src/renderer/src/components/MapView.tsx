import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet.markercluster'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import type { GeoLocation } from '../../../shared/edits'
import { MAX_RADIUS_M, MIN_RADIUS_M, metres } from '../../../shared/geo'
import type {
  FolderListing,
  GeoPhoto,
  LocationChange,
  MapServicesInfo,
  MediaEntry,
  Place as SearchPlace,
  SavedLocation
} from '../../../shared/types'
import { MIME, readFileDrag, startFileDrag } from '../lib/drag'
import { thumbUrl } from '../lib/format'
import { addStyleLayers, MAP_MAX_ZOOM, readMapStyle, saveMapStyle } from '../lib/mapStyle'
import { smoothWheelZoom } from '../lib/smoothWheelZoom'
import { MAP_STYLES } from '../../../shared/mapStyles'
import { guessOffset, matchPhotos, parseGpx, type Track } from '../lib/gpx'
import MapServicesDialog from './MapServicesDialog'
import SavedLocationsPanel, { formatRadius } from './SavedLocationsPanel'
import TracklogPanel, { type MatchSummary } from './TracklogPanel'

const SUBFOLDERS_KEY = 'darkroom.map.subfolders'
const MIN_THUMB = 100
const MAX_THUMB = 360
/** Zoom for one photo, and the most that "fit all" zooms in */
const PHOTO_ZOOM = 16
const POPUP_THUMBS = 8
const TRACK_COLOR = '#f0a640'
/** How long the full map data credit shows when the map opens */
const CREDIT_MS = 5000

/** 'loc' = the photos inside the selected saved location */
type Tab = 'view' | 'all' | 'none' | 'loc'

const SAVE_DELAY_MS = 300

/** A photo that has a location */
type Located = GeoPhoto & { lat: number; lon: number }
const isLocated = (p: GeoPhoto): p is Located => p.lat !== undefined && p.lon !== undefined

interface Popup {
  photos: Located[]
  at: L.LatLng
  /** The cluster's area, for Zoom In; none for one photo */
  bounds?: L.LatLngBounds
}

/** A pin's right-click menu */
interface PinMenu {
  photos: Located[]
  pos: L.Point
}

/** A location change: a place, null (no location), or undefined (back to the photo's EXIF GPS) */
type Place = GeoLocation | null | undefined

const photosText = (n: number): string => `${n} photo${n === 1 ? '' : 's'}`

interface Props {
  listing: FolderListing
  /** The thumbnail size slider in the toolbar (100–360); here it sets the filmstrip height */
  size: number
  onCount(count: { located: number; total: number } | null): void
  /** Opens the viewer on `files[index]` */
  onOpenFile(files: MediaEntry[], index: number): void
  /** Shows a notice with Undo in the app */
  onNotice(text: string, undo: () => void): void
  /** A photo to show when the photos are read (a new object each time it is asked) */
  focus?: { path: string } | null
  /** A location changed outside the map (in the viewer); a new object each time */
  changed?: LocationChange | null
}

function readSubfolders(): boolean {
  try {
    return localStorage.getItem(SUBFOLDERS_KEY) !== '0'
  } catch {
    return true
  }
}

// The filmstrip preview: its width, and the wait before the first one opens
const PEEK_W = 320
const PEEK_DELAY_MS = 300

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

/** A cluster shows its first photo in the dot, with the number of photos as a badge */
function clusterIcon(cluster: L.MarkerCluster): L.DivIcon {
  const n = cluster.getChildCount()
  const size = n < 10 ? 40 : n < 100 ? 44 : 48
  const first = (cluster.getAllChildMarkers()[0]?.options as { photo?: Located } | undefined)?.photo
  const el = document.createElement('span')
  el.className = 'map-cluster-inner'
  if (first) {
    const img = document.createElement('img')
    img.src = thumbUrl(first.file)
    img.alt = ''
    img.draggable = false
    el.append(img)
  }
  const count = document.createElement('span')
  count.className = 'map-cluster-count'
  count.textContent = String(n)
  el.append(count)
  return L.divIcon({ html: el, className: 'map-cluster', iconSize: [size, size] })
}

/**
 * The Map view: the photos of the open folder as pins on an OpenStreetMap map, grouped into
 * clusters, and a filmstrip of the photos in the visible area (or all, or those without a location).
 */
export default function MapView({ listing, size, onCount, onOpenFile, onNotice, focus, changed }: Props): React.JSX.Element {
  const [subfolders, setSubfolders] = useState(readSubfolders)
  const [photos, setPhotos] = useState<GeoPhoto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('view')
  const [bounds, setBounds] = useState<L.LatLngBounds | null>(null)
  const [popup, setPopup] = useState<Popup | null>(null)
  const [popupPos, setPopupPos] = useState<L.Point | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)
  const [menu, setMenu] = useState<PinMenu | null>(null)
  // The map data credit: shown in full when the map opens, then folded into a small (i) button
  const [creditOpen, setCreditOpen] = useState(true)
  const [services, setServices] = useState<MapServicesInfo | null>(null)
  const [servicesOpen, setServicesOpen] = useState(false)
  const [style, setStyle] = useState(readMapStyle)
  const [styleOpen, setStyleOpen] = useState(false)
  const styleMenu = useRef<HTMLDivElement>(null)
  // GPX tracklogs: kept while the Map view is open (also across folders), not saved
  const [trackOpen, setTrackOpen] = useState(false)
  const [tracks, setTracks] = useState<Track[]>([])
  const [trackLoading, setTrackLoading] = useState(false)
  const [trackNote, setTrackNote] = useState<string | null>(null)
  /** The camera clock's offset from UTC in minutes; null until a track is loaded */
  const [offset, setOffset] = useState<number | null>(null)
  const [maxGapMin, setMaxGapMin] = useState(5)
  const [replace, setReplace] = useState(false)
  // Saved locations (named circles)
  const [savedOpen, setSavedOpen] = useState(false)
  const [locations, setLocations] = useState<SavedLocation[]>([])
  const [activeLoc, setActiveLoc] = useState<string | null>(null)

  const box = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLDivElement>(null)
  // The bigger preview over the filmstrip while the pointer is on a thumbnail
  const [peek, setPeek] = useState<{ photo: GeoPhoto; x: number; bottom: number } | null>(null)
  const peekTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.MarkerClusterGroup | null>(null)
  const onCountRef = useRef(onCount)
  onCountRef.current = onCount
  // The map fits all pins once per load, not after every location change
  const fitPending = useRef(true)
  // The pin of the place found with the search bar
  const placeRef = useRef<L.Marker | null>(null)
  const trackLayerRef = useRef<L.LayerGroup | null>(null)
  const previewLayerRef = useRef<L.LayerGroup | null>(null)
  const locLayerRef = useRef<L.LayerGroup | null>(null)
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())

  // Reads the locations; again when the folder or the subfolder setting changes
  useEffect(() => {
    let live = true
    setPhotos(null)
    setError(null)
    setPopup(null)
    setSelected(new Set())
    fitPending.current = true
    window.api.locatePhotos(listing.path, subfolders).then(
      (list) => live && setPhotos(list),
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
      // Fractional zoom: the wheel and pinch ease in smoothly (smoothWheelZoom), not in steps
      scrollWheelZoom: false,
      zoomSnap: 0,
      zoomDelta: 0.5,
      minZoom: 2,
      maxZoom: MAP_MAX_ZOOM
    }).setView([20, 0], 2)
    const stopWheelZoom = smoothWheelZoom(map)

    const layer = L.markerClusterGroup({
      showCoverageOnHover: false,
      zoomToBoundsOnClick: false,
      spiderfyOnMaxZoom: false,
      maxClusterRadius: 56,
      iconCreateFunction: clusterIcon
    })
    // Right-click: a menu to remove the location of the photo, or of every photo in the cluster
    layer.on('clustercontextmenu', (e) => {
      const ev = e as L.LeafletMouseEvent & { layer: L.MarkerCluster }
      const list = ev.layer.getAllChildMarkers().map((m: L.Marker) => (m.options as { photo: Located }).photo)
      setPopup(null)
      setMenu({ photos: list, pos: ev.containerPoint })
    })
    layer.on('contextmenu', (e) => {
      const ev = e as L.LeafletMouseEvent & { layer: L.Marker }
      setPopup(null)
      setMenu({ photos: [(ev.layer.options as { photo: Located }).photo], pos: ev.containerPoint })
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
    // Saved locations and tracks under the pins; the Auto-tag preview over them
    locLayerRef.current = L.layerGroup().addTo(map)
    map.addLayer(layer)
    trackLayerRef.current = L.layerGroup().addTo(map)
    previewLayerRef.current = L.layerGroup().addTo(map)

    const track = (): void => setBounds(map.getBounds())
    map.on('moveend', track)
    map.on('click movestart', () => {
      setPopup(null)
      setMenu(null)
      setCreditOpen(false)
    })
    const foldCredit = setTimeout(() => setCreditOpen(false), CREDIT_MS)
    mapRef.current = map
    layerRef.current = layer
    track()

    // The map must measure its box again when the window or the filmstrip changes size
    const resize = new ResizeObserver(() => map.invalidateSize())
    resize.observe(box.current!)
    return () => {
      clearTimeout(foldCredit)
      resize.disconnect()
      stopWheelZoom()
      map.remove()
      mapRef.current = null
      layerRef.current = null
    }
  }, [])

  // The tile layers of the map style; a new style, or a new server in Map Services…, swaps them
  const tileKey = services?.tileKey
  useEffect(() => {
    const map = mapRef.current
    if (!map || !tileKey) return
    return addStyleLayers(map, style, tileKey)
  }, [tileKey, style])

  // The style menu closes on a click outside it or on Esc
  useEffect(() => {
    if (!styleOpen) return
    const onDown = (e: PointerEvent): void => {
      if (!styleMenu.current?.contains(e.target as Node)) setStyleOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setStyleOpen(false)
      }
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [styleOpen])

  useEffect(() => {
    let live = true
    void window.api.getMapServices().then((s) => live && setServices(s))
    return () => {
      live = false
    }
  }, [])

  const located = useMemo(() => (photos ?? []).filter(isLocated), [photos])

  useEffect(() => {
    onCountRef.current(photos ? { located: located.length, total: photos.length } : null)
  }, [photos, located])

  /** Shows new sidecar locations on the pins (undefined = back to the EXIF GPS, null = hidden) */
  const showPlaces = (byPath: Map<string, Place>): void =>
    setPhotos(
      (list) =>
        list?.map((p) => {
          if (!byPath.has(p.file.path)) return p
          const place = byPath.get(p.file.path)
          const file: MediaEntry = { ...p.file }
          if (place === undefined) delete file.location
          else file.location = place
          const shown = place === undefined ? p.exif : (place ?? undefined)
          return { ...p, file, lat: shown?.lat, lon: shown?.lon }
        }) ?? null
    )

  // A location set in the viewer (open on top of the map) shows on the map at once
  useEffect(() => {
    if (changed) showPlaces(new Map([[changed.path, changed.location]]))
  }, [changed])

  /**
   * Saves location changes in the sidecars and shows them at once. With `label`, the app shows a
   * notice whose Undo puts back what each photo had before.
   */
  const relocate = async (changes: { photo: GeoPhoto; place: Place }[], label?: string): Promise<void> => {
    if (!changes.length) return
    const before = changes.map((c) => ({ photo: c.photo, place: c.photo.file.location }))
    try {
      await window.api.setLocations(changes.map((c) => ({ path: c.photo.file.path, location: c.place })))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    showPlaces(new Map(changes.map((c) => [c.photo.file.path, c.place])))
    setPopup(null)
    setMenu(null)
    if (label) onNotice(label, () => void relocateRef.current(before))
  }
  // Pins and the Undo of a notice call the newest relocate, which sees the newest photos
  const relocateRef = useRef(relocate)
  relocateRef.current = relocate

  const removeLocation = (list: GeoPhoto[]): void =>
    void relocate(
      list.filter(isLocated).map((photo) => ({ photo, place: null })),
      list.length === 1 ? `Location removed from ${list[0].file.name}` : `Location removed from ${photosText(list.length)}`
    )

  // Pins for the photos (drag one to move it); the map fits them all once per load
  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    layer.addLayers(
      located.map((p) => {
        const m = L.marker([p.lat, p.lon], { icon: photoIcon(p), photo: p, keyboard: false, draggable: true } as L.MarkerOptions)
        m.on('dragend', () => {
          const { lat, lng } = m.getLatLng()
          void relocateRef.current([{ photo: p, place: { lat, lon: lng } }], `Location moved for ${p.file.name}`)
        })
        return m
      })
    )
    if (fitPending.current && photos !== null) {
      fitPending.current = false
      if (located.length)
        map.fitBounds(L.latLngBounds(located.map((p) => [p.lat, p.lon])), { padding: [48, 48], maxZoom: PHOTO_ZOOM })
    }
  }, [located, photos])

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

  // Esc closes the popup and the menu first, then clears the selection
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('.viewer, .editor')) return
      if (popup || menu) {
        setPopup(null)
        setMenu(null)
      } else setSelected(new Set())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [popup, menu])

  const inView = useMemo(
    () => (bounds ? located.filter((p) => bounds.contains([p.lat, p.lon])) : located),
    [located, bounds]
  )
  const unlocated = useMemo(() => (photos ?? []).filter((p) => !isLocated(p)), [photos])
  // Photos inside each saved location, and inside the selected one
  const inside = (l: SavedLocation, p: Located): boolean => metres(l, p) <= l.radius
  const counts = useMemo(() => new Map(locations.map((l) => [l.id, located.filter((p) => inside(l, p)).length])), [locations, located])
  const current = locations.find((l) => l.id === activeLoc) ?? null
  const inLoc = useMemo(() => (current ? located.filter((p) => inside(current, p)) : []), [current, located])
  const strip: GeoPhoto[] = tab === 'view' ? inView : tab === 'all' ? (photos ?? []) : tab === 'loc' ? inLoc : unlocated
  const selectedPhotos = useMemo(() => (photos ?? []).filter((p) => selected.has(p.file.path)), [photos, selected])

  const fitAll = (): void => {
    if (located.length)
      mapRef.current?.fitBounds(L.latLngBounds(located.map((p) => [p.lat, p.lon])), {
        padding: [48, 48],
        maxZoom: PHOTO_ZOOM
      })
  }

  // ⌘/Ctrl-click adds or removes one photo, Shift-click selects a range, a plain click selects one
  // photo and shows it on the map
  const clickThumb = (e: React.MouseEvent, p: GeoPhoto): void => {
    const path = p.file.path
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(selected)
      if (!next.delete(path)) next.add(path)
      setSelected(next)
      setAnchor(path)
      return
    }
    if (e.shiftKey && anchor) {
      const a = strip.findIndex((x) => x.file.path === anchor)
      const b = strip.indexOf(p)
      if (a !== -1) {
        setSelected(new Set(strip.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.file.path)))
        return
      }
    }
    setSelected(new Set([path]))
    setAnchor(path)
    showOnMap(p)
  }

  // Dragging a selected photo takes the whole selection with it
  /** Shows the bigger preview above a filmstrip thumbnail; at once when one is open already */
  const showPeek = (thumb: HTMLElement, photo: GeoPhoto): void => {
    clearTimeout(peekTimer.current)
    const place = (): void => {
      const view = viewRef.current?.getBoundingClientRect()
      if (!view || !thumb.isConnected) return
      const r = thumb.getBoundingClientRect()
      const half = PEEK_W / 2 + 8
      const x = Math.min(Math.max(r.left + r.width / 2 - view.left, half), view.width - half)
      setPeek({ photo, x, bottom: view.bottom - r.top + 10 })
    }
    if (peek) place()
    else peekTimer.current = setTimeout(place, PEEK_DELAY_MS)
  }
  const hidePeek = (): void => {
    clearTimeout(peekTimer.current)
    setPeek(null)
  }
  // A thumbnail can go away under the pointer (other tab, location set)
  useEffect(hidePeek, [tab, photos])
  useEffect(() => () => clearTimeout(peekTimer.current), [])

  const dragThumb = (e: React.DragEvent, p: GeoPhoto): void => {
    const paths = selected.has(p.file.path)
      ? strip.filter((x) => selected.has(x.file.path)).map((x) => x.file.path)
      : [p.file.path]
    startFileDrag(e, paths)
  }

  const acceptDrop = (e: React.DragEvent): boolean => {
    if (!e.dataTransfer.types.includes(MIME)) return false
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    return true
  }

  const dropOnMap = (e: React.DragEvent): void => {
    setDropping(false)
    const map = mapRef.current
    const paths = readFileDrag(e)
    if (!map || !paths || !box.current) return
    e.preventDefault()
    const r = box.current.getBoundingClientRect()
    const { lat, lng } = map.containerPointToLatLng(L.point(e.clientX - r.left, e.clientY - r.top))
    const wanted = new Set(paths)
    const list = (photos ?? []).filter((p) => wanted.has(p.file.path))
    void relocate(
      list.map((photo) => ({ photo, place: { lat, lon: lng } })),
      list.length === 1 ? `Location set for ${list[0].file.name}` : `Location set for ${photosText(list.length)}`
    )
  }

  // A search result: the map moves there and a pin marks it, so photos can be dropped on it
  const goToPlace = (place: SearchPlace): void => {
    const map = mapRef.current
    if (!map) return
    placeRef.current?.remove()
    const el = document.createElement('span')
    placeRef.current = L.marker([place.lat, place.lon], {
      icon: L.divIcon({ html: el, className: 'map-place', iconSize: [18, 18] }),
      title: place.name,
      keyboard: false,
      interactive: false
    }).addTo(map)
    if (place.bounds) {
      const [s, w, n, e] = place.bounds
      map.fitBounds([[s, w], [n, e]], { padding: [48, 48], maxZoom: PHOTO_ZOOM })
    } else map.setView([place.lat, place.lon], PHOTO_ZOOM)
  }

  const clearPlace = (): void => {
    placeRef.current?.remove()
    placeRef.current = null
  }

  // --- GPX tracklogs ---

  // Auto-tag works on the filmstrip selection, else on every photo here
  const trackTarget = selectedPhotos.length ? selectedPhotos : (photos ?? [])
  const maxGapMs = maxGapMin * 60_000
  const matches = useMemo(
    () => (tracks.length && offset !== null ? matchPhotos(trackTarget, tracks, offset, maxGapMs) : []),
    [trackTarget, tracks, offset, maxGapMs]
  )
  const taggable = useMemo(
    () => matches.filter((m) => m.place && (replace || !isLocated(m.photo))),
    [matches, replace]
  )
  const summary: MatchSummary | null =
    tracks.length && offset !== null
      ? {
          target: trackTarget.length,
          selection: selectedPhotos.length > 0,
          taggable: taggable.length,
          kept: matches.filter((m) => m.place && !replace && isLocated(m.photo)).length,
          tooFar: matches.filter((m) => !m.place && m.reason === 'too-far').length,
          noTime: matches.filter((m) => !m.place && m.reason === 'no-time').length
        }
      : null

  const fitTracks = (list: Track[]): void => {
    const pts = list.flatMap((t) => t.segments.flat())
    if (pts.length) mapRef.current?.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])), { padding: [48, 48], maxZoom: PHOTO_ZOOM })
  }

  const loadTracks = async (): Promise<void> => {
    setTrackLoading(true)
    setTrackNote(null)
    try {
      const res = await window.api.openTracks()
      if (!res) return
      const added: Track[] = []
      const problems = res.skipped.map((n) => `${n} could not be read`)
      for (const f of res.files) {
        try {
          added.push(parseGpx(f))
        } catch (err) {
          problems.push(err instanceof Error ? err.message : String(err))
        }
      }
      if (problems.length) setTrackNote(problems.join(' · '))
      if (!added.length) return
      const next = [...tracks, ...added]
      setTracks(next)
      // The first track sets a starting offset; later ones keep the user's
      if (offset === null) setOffset(guessOffset(trackTarget, next, maxGapMs))
      fitTracks(added)
    } finally {
      setTrackLoading(false)
    }
  }

  const removeTrack = (id: string): void => {
    const next = tracks.filter((t) => t.id !== id)
    setTracks(next)
    if (!next.length) setOffset(null)
  }

  const autoTag = (): void =>
    void relocate(
      taggable.map((m) => ({ photo: m.photo, place: m.place! })),
      `Location set for ${photosText(taggable.length)} from the tracklog`
    )

  // The tracks as orange lines, with a dot at each start and end
  useEffect(() => {
    const group = trackLayerRef.current
    if (!group) return
    group.clearLayers()
    for (const t of tracks) {
      for (const seg of t.segments) {
        L.polyline(
          seg.map((p) => [p.lat, p.lon] as [number, number]),
          { color: TRACK_COLOR, weight: 4, opacity: 0.9, interactive: false }
        ).addTo(group)
      }
      const first = t.segments[0][0]
      const lastSeg = t.segments[t.segments.length - 1]
      const last = lastSeg[lastSeg.length - 1]
      L.circleMarker([first.lat, first.lon], { radius: 6, color: TRACK_COLOR, weight: 3, fillColor: '#1a1c1f', fillOpacity: 1, interactive: false }).addTo(group)
      L.circleMarker([last.lat, last.lon], { radius: 6, color: TRACK_COLOR, weight: 3, fillColor: TRACK_COLOR, fillOpacity: 1, interactive: false }).addTo(group)
    }
  }, [tracks])

  // While the panel is open: hollow rings where Auto-tag would put each photo
  useEffect(() => {
    const group = previewLayerRef.current
    if (!group) return
    group.clearLayers()
    if (!trackOpen) return
    for (const m of taggable)
      L.circleMarker([m.place!.lat, m.place!.lon], {
        radius: 7,
        color: TRACK_COLOR,
        weight: 2,
        fillColor: TRACK_COLOR,
        fillOpacity: 0.25,
        interactive: false
      }).addTo(group)
  }, [taggable, trackOpen])

  // --- Saved locations ---

  useEffect(() => {
    let live = true
    void window.api.listLocations().then((list) => live && setLocations(list))
    return () => {
      live = false
    }
  }, [])

  // A saved location shows its photos in the filmstrip; without one that tab goes away
  useEffect(() => {
    if (activeLoc) setTab('loc')
    else setTab((t) => (t === 'loc' ? 'view' : t))
  }, [activeLoc])

  const fitLocation = (l: SavedLocation): void =>
    void mapRef.current?.fitBounds(L.latLng(l.lat, l.lon).toBounds(l.radius * 2.4), { maxZoom: PHOTO_ZOOM })

  /** Shows a change at once and saves it shortly after (a slider sends many changes) */
  const changeLocation = (loc: SavedLocation): void => {
    setLocations((list) => list.map((l) => (l.id === loc.id ? loc : l)))
    const timers = saveTimers.current
    clearTimeout(timers.get(loc.id))
    timers.set(
      loc.id,
      setTimeout(() => {
        timers.delete(loc.id)
        window.api.saveLocation(loc).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      }, SAVE_DELAY_MS)
    )
  }
  const changeLocationRef = useRef(changeLocation)
  changeLocationRef.current = changeLocation

  const newLocation = async (): Promise<void> => {
    const map = mapRef.current
    if (!map) return
    const c = map.getCenter()
    const b = map.getBounds()
    // A third of the distance from the centre to the side of the map
    const r = metres({ lat: c.lat, lon: c.lng }, { lat: c.lat, lon: b.getEast() }) / 3
    const loc: SavedLocation = {
      id: crypto.randomUUID(),
      name: 'New Location',
      lat: c.lat,
      lon: c.lng,
      radius: Math.round(Math.min(MAX_RADIUS_M / 4, Math.max(MIN_RADIUS_M * 2.5, r))),
      private: false
    }
    try {
      setLocations(await window.api.saveLocation(loc))
      setActiveLoc(loc.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const deleteLocation = async (loc: SavedLocation): Promise<void> => {
    clearTimeout(saveTimers.current.get(loc.id))
    try {
      setLocations(await window.api.deleteLocation(loc.id))
      if (activeLoc === loc.id) setActiveLoc(null)
      onNotice(`Deleted “${loc.name}”`, () => void window.api.saveLocation(loc).then(setLocations))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const openPanel = (which: 'track' | 'saved'): void => {
    setTrackOpen((o) => which === 'track' && !o)
    setSavedOpen((o) => which === 'saved' && !o)
  }

  // The circles: dashed blue, private ones grey; the selected one solid, with a dot to drag it
  useEffect(() => {
    const group = locLayerRef.current
    if (!group) return
    group.clearLayers()
    for (const l of locations) {
      const on = l.id === activeLoc
      const color = l.private ? '#9a9a9a' : '#4f9cff'
      const circle = L.circle([l.lat, l.lon], {
        radius: l.radius,
        color,
        weight: on ? 2.5 : 1.5,
        dashArray: on ? undefined : '6 6',
        fillColor: color,
        fillOpacity: on ? 0.12 : 0.06
      }).addTo(group)
      circle.on('click', (e) => {
        L.DomEvent.stopPropagation(e)
        setActiveLoc(l.id)
        setSavedOpen(true)
        setTrackOpen(false)
      })
      circle.bindTooltip(`${l.name} · ${formatRadius(l.radius)}${l.private ? ' · private' : ''}`, {
        permanent: true,
        direction: 'top',
        className: on ? 'map-loc-label active' : 'map-loc-label',
        offset: [0, -4]
      })
      if (on) {
        const dot = document.createElement('span')
        const handle = L.marker([l.lat, l.lon], {
          icon: L.divIcon({ html: dot, className: 'map-loc-handle', iconSize: [14, 14] }),
          draggable: true,
          keyboard: false,
          title: 'Drag to move'
        }).addTo(group)
        handle.on('drag', () => circle.setLatLng(handle.getLatLng()))
        handle.on('dragend', () => {
          const { lat, lng } = handle.getLatLng()
          changeLocationRef.current({ ...l, lat, lon: lng })
        })
      }
    }
  }, [locations, activeLoc])

  // Show on Map from the viewer: once the photos are read, the map goes to that photo
  const focusDone = useRef<object | null>(null)
  useEffect(() => {
    if (!focus || !photos || focusDone.current === focus || !mapRef.current) return
    focusDone.current = focus
    fitPending.current = false
    const p = photos.find((x) => x.file.path === focus.path)
    if (!p) return
    setSelected(new Set([p.file.path]))
    setTab('all')
    showOnMap(p)
  }, [focus, photos])

  const showOnMap = (p: GeoPhoto): void => {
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
    <div className="map-view" ref={viewRef}>
      <section
        className={dropping ? 'map-area dropping' : 'map-area'}
        aria-label="Map"
        onDragEnter={(e) => acceptDrop(e) && setDropping(true)}
        onDragOver={acceptDrop}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
        }}
        onDrop={dropOnMap}
      >
        <div className="map" ref={box} />
        {dropping && <div className="map-drop-hint">Drop to set the location</div>}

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
          <button
            className={savedOpen ? 'icon map-saved active' : 'icon map-saved'}
            aria-label="Saved Locations"
            aria-pressed={savedOpen}
            title="Saved Locations"
            onClick={() => openPanel('saved')}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="8" cy="8" r="6" strokeDasharray="2.5 2" />
              <circle cx="8" cy="8" r="1.6" fill="currentColor" />
            </svg>
          </button>
          <button
            className={trackOpen ? 'icon map-track active' : 'icon map-track'}
            aria-label="Tracklog"
            aria-pressed={trackOpen}
            title="Tracklog (GPX)"
            onClick={() => openPanel('track')}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M2 13 C 5 9, 6 11, 8 7 S 12 3, 14 3" />
              <circle cx="2" cy="13" r="1.5" />
              <circle cx="14" cy="3" r="1.5" />
            </svg>
          </button>
          <div className="map-style" ref={styleMenu}>
            <button
              className={styleOpen ? 'icon map-style-button active' : 'icon map-style-button'}
              aria-label="Map style"
              aria-haspopup="menu"
              aria-expanded={styleOpen}
              title={`Map style: ${style.name}`}
              onClick={() => setStyleOpen((o) => !o)}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 2 L14.5 5.5 L8 9 L1.5 5.5 Z" />
                <path d="M3 8.3 L1.5 9.1 L8 12.6 L14.5 9.1 L13 8.3" />
              </svg>
            </button>
            {styleOpen && (
              <div className="map-style-menu" role="menu" aria-label="Map style">
                {MAP_STYLES.map((s) => (
                  <button
                    key={s.id}
                    role="menuitemradio"
                    aria-checked={s.id === style.id}
                    className={s.id === style.id ? 'active' : undefined}
                    onClick={() => {
                      setStyle(s)
                      saveMapStyle(s.id)
                      setStyleOpen(false)
                    }}
                  >
                    <span className="map-style-check" aria-hidden="true">
                      {s.id === style.id ? '✓' : ''}
                    </span>
                    {s.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            className="icon map-settings"
            aria-label="Map Services…"
            title="Map Services…"
            disabled={!services}
            onClick={() => setServicesOpen(true)}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <circle cx="8" cy="8" r="2.2" />
              <path d="M8 1.5 V3.5 M8 12.5 V14.5 M1.5 8 H3.5 M12.5 8 H14.5 M3.4 3.4 L4.8 4.8 M11.2 11.2 L12.6 12.6 M3.4 12.6 L4.8 11.2 M11.2 4.8 L12.6 3.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {savedOpen && (
          <SavedLocationsPanel
            locations={locations}
            counts={counts}
            active={activeLoc}
            onSelect={(id) => {
              setActiveLoc(id)
              const l = locations.find((x) => x.id === id)
              if (l) fitLocation(l)
            }}
            onNew={() => void newLocation()}
            onChange={changeLocation}
            onMoveHere={(l) => {
              const c = mapRef.current?.getCenter()
              if (c) changeLocation({ ...l, lat: c.lat, lon: c.lng })
            }}
            onDelete={(l) => void deleteLocation(l)}
            onClose={() => setSavedOpen(false)}
          />
        )}

        {trackOpen && (
          <TracklogPanel
            tracks={tracks}
            loading={trackLoading}
            note={trackNote}
            offset={offset}
            maxGapMin={maxGapMin}
            replace={replace}
            summary={summary}
            onLoad={() => void loadTracks()}
            onRemove={removeTrack}
            onShow={(t) => fitTracks([t])}
            onOffset={setOffset}
            onGuess={() => setOffset(guessOffset(trackTarget, tracks, maxGapMs))}
            onMaxGap={setMaxGapMin}
            onReplace={setReplace}
            onApply={autoTag}
            onClose={() => setTrackOpen(false)}
          />
        )}

        <div className="map-top">
          <MapSearch onPick={goToPlace} onClear={clearPlace} />
          {(photos === null || error || !located.length) && (
            <div className="map-status" role="status">
              {error ?? (photos === null ? 'Reading locations…' : 'No photos here have a location.')}
            </div>
          )}
        </div>

        {popup && popupPos && (
          <MapPopup
            popup={popup}
            pos={popupPos}
            onClose={() => setPopup(null)}
            onOpen={open}
            onRemove={() => removeLocation(popup.photos)}
            map={mapRef.current}
          />
        )}

        {/* The services' terms ask for this credit; it may fold away once the map is in use */}
        <div className={creditOpen ? 'map-credit open' : 'map-credit'}>
          <span className="map-credit-box" aria-hidden="true" />
          {/* Always in its place, so it can fade in; inert while folded (no Tab stop) */}
          <span className="map-credit-text" inert={!creditOpen} aria-hidden={!creditOpen}>
            {/* Links open in the browser: the window's open handler takes target="_blank" */}
            {style.credits.map((c, i) => (
              <span key={c.href + c.text}>
                {i > 0 && ' · '}
                <a href={c.href} target="_blank" rel="noreferrer">
                  {c.text}
                </a>
              </span>
            ))}
          </span>
          <button
            className="icon"
            aria-label="Map data credit"
            aria-expanded={creditOpen}
            title="Map data"
            onClick={() => setCreditOpen((o) => !o)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <circle cx="8" cy="8" r="6.5" />
              <path d="M8 7.2 V11.5 M8 4.6 V4.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {servicesOpen && services && (
          <MapServicesDialog
            services={services}
            onClose={() => setServicesOpen(false)}
            onSaved={(next) => {
              setServices(next)
              setServicesOpen(false)
            }}
          />
        )}

        {menu && (
          <div
            className="map-menu"
            role="menu"
            style={{ left: menu.pos.x, top: menu.pos.y }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button role="menuitem" onClick={() => removeLocation(menu.photos)}>
              {menu.photos.length === 1 ? 'Remove Location' : `Remove Location from ${photosText(menu.photos.length)}`}
            </button>
          </div>
        )}
      </section>

      <section className="filmstrip" aria-label="Filmstrip">
        <div className="filmstrip-head">
          <div className="filmstrip-tabs" role="tablist">
            {current && (
              <button role="tab" aria-selected={tab === 'loc'} onClick={() => setTab('loc')} title={`Photos inside ${current.name}`}>
                {current.name} · {inLoc.length}
              </button>
            )}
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
          {selectedPhotos.length > 0 ? (
            <span className="filmstrip-selection">
              <span className="muted small">{photosText(selectedPhotos.length)} selected · drag onto the map to set the location</span>
              {selectedPhotos.some(isLocated) && (
                <button className="link small" onClick={() => removeLocation(selectedPhotos)}>
                  Remove Location
                </button>
              )}
            </span>
          ) : (
            <span className="muted small">Drag photos onto the map to set their location · double-click to open</span>
          )}
        </div>
        <div className="filmstrip-row" style={{ '--strip-h': `${thumbH}px` } as React.CSSProperties} onScroll={hidePeek}>
          {strip.map((p) => (
            <button
              key={p.file.path}
              className={selected.has(p.file.path) ? 'strip-thumb active' : 'strip-thumb'}
              aria-label={`${p.file.name}${isLocated(p) ? '' : ', no location'}`}
              // The bigger preview shows the name; no small tooltip as well
              data-no-tip
              aria-pressed={selected.has(p.file.path)}
              draggable
              onClick={(e) => clickThumb(e, p)}
              onPointerEnter={(e) => showPeek(e.currentTarget, p)}
              onPointerLeave={hidePeek}
              onPointerDown={hidePeek}
              onDragStart={(e) => {
                hidePeek()
                dragThumb(e, p)
              }}
              onDoubleClick={() => open(strip, p)}
            >
              <img src={thumbUrl(p.file)} alt="" loading="lazy" draggable={false} />
              {!isLocated(p) && <span className="badge">No GPS</span>}
            </button>
          ))}
          {photos !== null && !strip.length && (
            <span className="muted filmstrip-empty">
              {tab === 'view' ? 'No photos in this part of the map.' : tab === 'loc' ? 'No photos inside this location.' : 'None.'}
            </span>
          )}
        </div>
      </section>
      {peek && (
        <div className="strip-peek" style={{ left: peek.x, bottom: peek.bottom, width: PEEK_W }} aria-hidden="true">
          <img src={thumbUrl(peek.photo.file)} alt="" draggable={false} />
          <span className="strip-peek-name">{peek.photo.file.name}</span>
          {(peek.photo.takenAt || !isLocated(peek.photo)) && (
            <span className="strip-peek-meta">
              {[
                peek.photo.takenAt &&
                  `${dateFmt.format(new Date(peek.photo.takenAt))} · ${timeFmt.format(new Date(peek.photo.takenAt))}`,
                !isLocated(peek.photo) && 'No location'
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

const mod = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl+'

/**
 * Place search over the map. It searches on Enter only (Nominatim's policy: no search while the
 * user types); ↑ ↓ and Enter pick a result, Esc closes the list, then clears the text.
 * ⌘F / Ctrl+F puts the cursor in it.
 */
function MapSearch({ onPick, onClear }: { onPick(place: SearchPlace): void; onClear(): void }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [searched, setSearched] = useState('')
  const [results, setResults] = useState<SearchPlace[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hi, setHi] = useState(0)
  const form = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && !document.querySelector('.viewer, .editor')) {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    const onDown = (e: PointerEvent): void => {
      if (!form.current?.contains(e.target as Node)) setResults(null)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onDown)
    }
  }, [])

  const pick = (place: SearchPlace): void => {
    setResults(null)
    setQuery(place.name)
    setSearched(place.name)
    onPick(place)
    input.current?.blur()
  }

  const submit = (e: React.FormEvent): void => {
    e.preventDefault()
    const q = query.trim()
    if (!q) return
    // Enter on an unchanged search picks the highlighted result
    if (results?.length && q === searched) {
      pick(results[hi])
      return
    }
    setBusy(true)
    setError(null)
    window.api
      .searchPlaces(q)
      .then(
        (list) => {
          setSearched(q)
          setHi(0)
          setResults(list)
        },
        (err: unknown) => setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))
      )
      .finally(() => setBusy(false))
  }

  const clear = (): void => {
    setQuery('')
    setSearched('')
    setResults(null)
    setError(null)
    onClear()
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      // Not the map's Esc (popup, selection)
      e.stopPropagation()
      if (results) setResults(null)
      else if (query) clear()
      else input.current?.blur()
    } else if (results?.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length)
    }
  }

  return (
    <form className="map-search" role="search" ref={form} onSubmit={submit}>
      <label className="map-search-box">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="7" cy="7" r="5" />
          <path d="M11 11 L15 15" />
        </svg>
        <input
          ref={input}
          type="text"
          value={query}
          placeholder={`Search for a place (${mod}F)`}
          aria-label="Search for a place"
          aria-expanded={!!results}
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            setError(null)
          }}
          onKeyDown={onKeyDown}
        />
        {busy && <span className="muted small">Searching…</span>}
        {query && !busy && (
          <button type="button" className="icon" aria-label="Clear search" title="Clear" onClick={clear}>
            ×
          </button>
        )}
      </label>
      {(results || error) && (
        <div className="map-search-results" role="listbox">
          {error && <span className="map-search-note">{error}</span>}
          {results && !results.length && <span className="map-search-note">No places found for “{searched}”.</span>}
          {results?.map((r, i) => (
            <button
              type="button"
              role="option"
              aria-selected={i === hi}
              key={`${r.lat},${r.lon},${i}`}
              className={i === hi ? 'active' : undefined}
              onPointerEnter={() => setHi(i)}
              onClick={() => pick(r)}
            >
              <span>{r.name}</span>
              {r.detail && <span className="muted small">{r.detail}</span>}
            </button>
          ))}
        </div>
      )}
    </form>
  )
}

function MapPopup({
  popup,
  pos,
  map,
  onClose,
  onOpen,
  onRemove
}: {
  popup: Popup
  pos: L.Point
  map: L.Map | null
  onClose(): void
  onOpen(list: GeoPhoto[], p: GeoPhoto): void
  onRemove(): void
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
        <button className="icon map-popup-remove" title={one ? 'Remove location' : 'Remove the location of these photos'} onClick={onRemove}>
          Remove
        </button>
      </div>
    </div>
  )
}
