import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import type { GeoLocation } from '../shared/edits'
import { MAX_RADIUS_M, MIN_RADIUS_M, metres } from '../shared/geo'
import type { SavedLocation } from '../shared/types'

// Saved locations of the Map view: named circles, kept in `locations.json` in the user-data
// folder. A private one keeps its photos' GPS out of exports.

const file = (): string => path.join(app.getPath('userData'), 'locations.json')

const MAX_NAME = 80

function clean(raw: unknown): SavedLocation | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const lat = num(o.lat)
  const lon = num(o.lon)
  const radius = num(o.radius)
  if (lat === null || lon === null || radius === null || Math.abs(lat) > 90) return null
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, MAX_NAME) : 'Location'
  return {
    id: typeof o.id === 'string' && /^[\w-]{1,64}$/.test(o.id) ? o.id : randomUUID(),
    name,
    lat,
    // Wrapped only when outside −180 … 180, so a normal longitude keeps every digit
    lon: Math.abs(lon) <= 180 ? lon : ((((lon + 180) % 360) + 360) % 360) - 180,
    radius: Math.round(Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, radius))),
    private: o.private === true
  }
}

export async function listLocations(): Promise<SavedLocation[]> {
  try {
    const data = JSON.parse(await fs.readFile(file(), 'utf8')) as { locations?: unknown[] }
    return (data.locations ?? []).map(clean).filter((l): l is SavedLocation => l !== null)
  } catch {
    return []
  }
}

let writing: Promise<unknown> = Promise.resolve()

/** Changes the list one write at a time (atomic: temp file, then rename) */
function change(fn: (list: SavedLocation[]) => SavedLocation[]): Promise<SavedLocation[]> {
  const next = writing.catch(() => undefined).then(async () => {
    const list = fn(await listLocations())
    const tmp = `${file()}.tmp`
    await fs.writeFile(tmp, JSON.stringify({ version: 1, locations: list }, null, 2) + '\n')
    await fs.rename(tmp, file())
    return list
  })
  writing = next
  return next
}

/** Adds a location, or replaces the one with the same id. Returns the new list. */
export function saveLocation(raw: unknown): Promise<SavedLocation[]> {
  const loc = clean(raw)
  if (!loc) throw new Error('Invalid location')
  return change((list) => (list.some((l) => l.id === loc.id) ? list.map((l) => (l.id === loc.id ? loc : l)) : [...list, loc]))
}

export function deleteLocation(id: unknown): Promise<SavedLocation[]> {
  return change((list) => list.filter((l) => l.id !== id))
}

/** True when the point is inside a private saved location */
export async function isPrivate(p: GeoLocation): Promise<boolean> {
  return (await listLocations()).some((l) => l.private && metres(l, p) <= l.radius)
}
