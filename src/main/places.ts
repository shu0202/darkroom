import { net } from 'electron'
import type { Place } from '../shared/types'
import { getMapServices } from './mapServices'
import { USER_AGENT } from './tiles'

// Place search for the Map view, with OpenStreetMap's Nominatim or another Nominatim-compatible
// service set in Map Services… (see mapServices.ts). Nominatim's usage policy asks for a User-Agent
// that names the app, at most one request per second, cached results and no search while the user
// types; the Map view searches only on Enter. These rules stay the same for any service.
const MIN_GAP_MS = 1100
const MAX_RESULTS = 6
const MAX_QUERY = 200
const CACHE_SIZE = 100

const cache = new Map<string, Place[]>()
let last: Promise<unknown> = Promise.resolve()
let lastAt = 0

interface NominatimResult {
  lat?: string
  lon?: string
  name?: string
  display_name?: string
  boundingbox?: string[]
}

function toPlace(r: NominatimResult): Place | null {
  const lat = Number(r.lat)
  const lon = Number(r.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const full = r.display_name ?? ''
  const name = r.name || full.split(',')[0] || `${lat.toFixed(4)}, ${lon.toFixed(4)}`
  const detail = full.startsWith(name) ? full.slice(name.length).replace(/^,\s*/, '') : full
  const place: Place = { name, detail, lat, lon }
  const b = r.boundingbox?.map(Number)
  if (b?.length === 4 && b.every(Number.isFinite)) place.bounds = [b[0], b[2], b[1], b[3]]
  return place
}

/** Places that match a search text, best first. */
export async function searchPlaces(raw: unknown): Promise<Place[]> {
  const query = typeof raw === 'string' ? raw.trim().slice(0, MAX_QUERY) : ''
  if (!query) return []
  const { searchUrl } = await getMapServices()
  // Results of one service are not answers for another
  const key = `${searchUrl}\n${query.toLowerCase()}`
  const hit = cache.get(key)
  if (hit) return hit

  // One request at a time, at least MIN_GAP_MS apart
  const run = last.catch(() => undefined).then(async () => {
    const wait = lastAt + MIN_GAP_MS - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    lastAt = Date.now()
    const url = new URL(searchUrl)
    url.searchParams.set('format', 'jsonv2')
    url.searchParams.set('limit', String(MAX_RESULTS))
    url.searchParams.set('q', query)
    const res = await net.fetch(url.toString(), { headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en' } })
    if (!res.ok) throw new Error(`Place search failed (HTTP ${res.status})`)
    // Another service may answer in another shape
    const data: unknown = await res.json().catch(() => null)
    if (!Array.isArray(data)) throw new Error('The search service did not answer like Nominatim')
    const list = (data as NominatimResult[]).map(toPlace).filter((p): p is Place => p !== null)
    if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value!)
    cache.set(key, list)
    return list
  })
  last = run
  return run
}
