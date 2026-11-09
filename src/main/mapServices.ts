import { createHash } from 'node:crypto'
import type { MapServices, MapServicesInfo } from '../shared/types'
import { loadSettings, saveSettings } from './settings'

// The map tile server and the place search service. OpenStreetMap's policies ask that an app can
// move to another service without a software update, so both URLs are app settings (Map view →
// Map Services…). A missing setting means the OpenStreetMap default.

export const DEFAULT_SERVICES: MapServices = {
  tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  searchUrl: 'https://nominatim.openstreetmap.org/search'
}
const MAX_URL = 500

// Read once: the tile protocol asks for the services on every tile
let current: Promise<MapServices> | null = null

export function getMapServices(): Promise<MapServices> {
  current ??= loadSettings().then((s) => ({
    tileUrl: validTileUrl(s.tileUrl) ?? DEFAULT_SERVICES.tileUrl,
    searchUrl: validSearchUrl(s.searchUrl) ?? DEFAULT_SERVICES.searchUrl
  }))
  return current
}

/** The tile cache folder and tile:// host for a tile server: one per server, so tiles never mix */
export function tileKey(tileUrl: string): string {
  if (tileUrl === DEFAULT_SERVICES.tileUrl) return 'osm'
  return `t${createHash('sha1').update(tileUrl).digest('hex').slice(0, 12)}`
}

export async function mapServicesInfo(): Promise<MapServicesInfo> {
  const services = await getMapServices()
  return { ...services, tileKey: tileKey(services.tileUrl), defaults: DEFAULT_SERVICES }
}

/** Saves new service URLs; null goes back to OpenStreetMap. Throws when a URL is not valid. */
export async function setMapServices(raw: unknown): Promise<MapServicesInfo> {
  const input = (raw ?? DEFAULT_SERVICES) as Partial<Record<keyof MapServices, unknown>>
  const tileUrl = validTileUrl(input.tileUrl)
  const searchUrl = validSearchUrl(input.searchUrl)
  if (!tileUrl) throw new Error('The tile URL must start with https:// and contain {z}, {x} and {y}.')
  if (!searchUrl) throw new Error('The search URL must start with https://.')
  // Defaults are not written, so a later change of the default reaches this app too
  await saveSettings({
    tileUrl: tileUrl === DEFAULT_SERVICES.tileUrl ? undefined : tileUrl,
    searchUrl: searchUrl === DEFAULT_SERVICES.searchUrl ? undefined : searchUrl
  })
  current = Promise.resolve({ tileUrl, searchUrl })
  return mapServicesInfo()
}

function httpsUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > MAX_URL) return null
  try {
    const url = new URL(raw.trim())
    return url.protocol === 'https:' && url.hostname ? url : null
  } catch {
    return null
  }
}

function validTileUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!['{z}', '{x}', '{y}'].every((p) => text.includes(p))) return null
  // new URL() would encode the braces, so check a filled-in copy
  return httpsUrl(fillTileUrl(text, 0, 0, 0)) ? text : null
}

function validSearchUrl(raw: unknown): string | null {
  return httpsUrl(raw)?.toString() ?? null
}

export const fillTileUrl = (template: string, z: number, x: number, y: number): string =>
  template.replaceAll('{z}', String(z)).replaceAll('{x}', String(x)).replaceAll('{y}', String(y))
