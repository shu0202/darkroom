import type { Place } from '../shared/types'
import { loadSettings, saveSettings } from './settings'

// The last places set on a photo from the Viewer's Location field, newest first. Kept in
// settings.json (`recentPlaces`) so the field can show them without a network request.
const MAX_RECENT = 8
const MAX_TEXT = 200

function clean(raw: unknown): Place | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const lat = typeof o.lat === 'number' && Number.isFinite(o.lat) ? o.lat : null
  const lon = typeof o.lon === 'number' && Number.isFinite(o.lon) ? o.lon : null
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, MAX_TEXT) : ''
  if (!name) return null
  const detail = typeof o.detail === 'string' ? o.detail.trim().slice(0, MAX_TEXT) : ''
  return { name, detail, lat, lon }
}

const same = (a: Place, b: Place): boolean =>
  a.name === b.name && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6

export async function recentPlaces(): Promise<Place[]> {
  const { recentPlaces: list } = await loadSettings()
  return Array.isArray(list) ? list.map(clean).filter((p): p is Place => p !== null).slice(0, MAX_RECENT) : []
}

let writing: Promise<unknown> = Promise.resolve()

/** Puts a place at the top of the recent list. Returns the new list. */
export function addRecentPlace(raw: unknown): Promise<Place[]> {
  const place = clean(raw)
  if (!place) return Promise.reject(new Error('Not a valid place'))
  const next = writing.catch(() => undefined).then(async () => {
    const list = [place, ...(await recentPlaces()).filter((p) => !same(p, place))].slice(0, MAX_RECENT)
    await saveSettings({ recentPlaces: list })
    return list
  })
  writing = next
  return next
}
