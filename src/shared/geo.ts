import type { GeoLocation } from './edits'

/** Metres between two points on the Earth (haversine) */
export function metres(a: GeoLocation, b: GeoLocation): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLon = (b.lon - a.lon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Radius limits of a saved location, in metres */
export const MIN_RADIUS_M = 20
export const MAX_RADIUS_M = 200_000
