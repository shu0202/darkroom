// The map styles of the Map view's style button. A style is one or more tile layers, bottom first.
// 'osm' is the tile server set in Map Services… (OpenStreetMap by default); the other layers are
// fixed servers that need no API key. The main process fetches and caches every layer (tiles.ts).

export type MapStyleId = 'dark' | 'satellite' | 'light'

export interface MapLayer {
  /** tile:// host and TileCache folder; 'osm' = the Map Services tile server */
  key: string
  /** The server's highest zoom; Leaflet enlarges its tiles above it */
  maxNativeZoom: number
  /** Turns the light OpenStreetMap tiles dark (CSS filter) */
  invert?: boolean
}

export interface MapCredit {
  text: string
  href: string
}

export interface MapStyle {
  id: MapStyleId
  name: string
  layers: MapLayer[]
  /** Required by the services' terms; shown in the map corner */
  credits: MapCredit[]
}

const OSM_CREDIT: MapCredit = { text: '© OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright' }

/** Fixed tile servers by tile:// host. Esri's URLs take {y} before {x}. */
export const FIXED_TILE_URLS: Record<string, string> = {
  'esri-imagery': 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
}

export const MAP_STYLES: MapStyle[] = [
  {
    id: 'dark',
    name: 'Dark',
    layers: [{ key: 'osm', maxNativeZoom: 19, invert: true }],
    credits: [OSM_CREDIT]
  },
  {
    id: 'satellite',
    name: 'Satellite',
    layers: [{ key: 'esri-imagery', maxNativeZoom: 19 }],
    credits: [{ text: 'Esri, Maxar, Earthstar Geographics', href: 'https://www.esri.com/en-us/legal/terms/full-master-agreement' }]
  },
  {
    id: 'light',
    name: 'Light',
    layers: [{ key: 'osm', maxNativeZoom: 19 }],
    credits: [OSM_CREDIT]
  }
]

export const DEFAULT_MAP_STYLE: MapStyleId = 'dark'

/** The style with this id; an unknown or removed one gives the default */
export const mapStyle = (id: unknown): MapStyle => MAP_STYLES.find((s) => s.id === id) ?? MAP_STYLES[0]
