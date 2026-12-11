import L from 'leaflet'
import { DEFAULT_MAP_STYLE, mapStyle, type MapStyle, type MapStyleId } from '../../../shared/mapStyles'

// The map style chosen with the Map view's style button. It is a convenience of this computer, so
// it is kept in localStorage; the Viewer's small map uses the same style.
const STYLE_KEY = 'darkroom.map.style'

/** The Map view's closest zoom; above a layer's maxNativeZoom Leaflet enlarges its tiles */
export const MAP_MAX_ZOOM = 22

export function readMapStyle(): MapStyle {
  try {
    return mapStyle(localStorage.getItem(STYLE_KEY) ?? DEFAULT_MAP_STYLE)
  } catch {
    return mapStyle(DEFAULT_MAP_STYLE)
  }
}

export function saveMapStyle(id: MapStyleId): void {
  try {
    localStorage.setItem(STYLE_KEY, id)
  } catch {
    // only a convenience
  }
}

/**
 * Adds the tile layers of a style to a map, bottom first. `osmKey` is the tile:// host of the
 * Map Services tile server. Returns a function that removes them.
 */
export function addStyleLayers(map: L.Map, style: MapStyle, osmKey: string): () => void {
  const layers = style.layers.map((layer, i) =>
    L.tileLayer(`tile://${layer.key === 'osm' ? osmKey : layer.key}/{z}/{x}/{y}.png`, {
      maxZoom: MAP_MAX_ZOOM,
      maxNativeZoom: layer.maxNativeZoom,
      zIndex: i + 1,
      className: layer.invert ? 'map-tiles map-tiles-invert' : 'map-tiles'
    }).addTo(map)
  )
  return () => layers.forEach((l) => l.remove())
}
