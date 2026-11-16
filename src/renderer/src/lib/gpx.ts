import type { GeoLocation } from '../../../shared/edits'
import type { GeoPhoto, TrackFile } from '../../../shared/types'

// GPX tracklogs for the Map view: read the points of a .gpx file, and find where each photo was
// taken from its capture time. GPX times are UTC; the camera's clock is local time with no zone,
// so the user gives the camera's offset from UTC (the panel guesses it first).

export interface TrackPoint {
  lat: number
  lon: number
  /** UTC, ms */
  t: number
}

export interface Track {
  /** Unique within the loaded tracks */
  id: string
  name: string
  /** Each segment is drawn as one line; no line joins a gap between segments */
  segments: TrackPoint[][]
  start: number
  end: number
  /** Kilometres along all segments */
  km: number
  points: number
}

/** A photo's place on the tracks, or why it has none */
export type Match =
  | { photo: GeoPhoto; place: GeoLocation; gapMs: number }
  | { photo: GeoPhoto; place: null; reason: 'no-time' | 'too-far' }

const R_KM = 6371

function distanceKm(a: TrackPoint, b: TrackPoint): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLon = (b.lon - a.lon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

let nextId = 0

/**
 * Reads the timed points of a GPX file: track points (`trkpt`, one segment per `trkseg`) and, when a
 * file has no tracks, route points (`rtept`) that have a time. Points without a valid time or
 * position are skipped. Throws when the file is not GPX or has no timed points.
 */
export function parseGpx(file: TrackFile): Track {
  const doc = new DOMParser().parseFromString(file.text, 'application/xml')
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'gpx') throw new Error(`${file.name} is not a GPX file`)

  const read = (els: Iterable<Element>): TrackPoint[] => {
    const out: TrackPoint[] = []
    for (const el of els) {
      const lat = Number(el.getAttribute('lat'))
      const lon = Number(el.getAttribute('lon'))
      const time = el.getElementsByTagNameNS('*', 'time')[0]?.textContent
      const t = time ? Date.parse(time.trim()) : NaN
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && Number.isFinite(t))
        out.push({ lat, lon, t })
    }
    // Devices write in time order; sorting guards against the few that do not
    return out.sort((a, b) => a.t - b.t)
  }

  let segments = Array.from(doc.getElementsByTagNameNS('*', 'trkseg'), (seg) => read(seg.getElementsByTagNameNS('*', 'trkpt')))
  if (!segments.some((s) => s.length)) segments = Array.from(doc.getElementsByTagNameNS('*', 'rte'), (rte) => read(rte.getElementsByTagNameNS('*', 'rtept')))
  segments = segments.filter((s) => s.length > 0)
  if (!segments.length) throw new Error(`${file.name} has no points with a time`)

  const all = segments.flat()
  let km = 0
  for (const s of segments) for (let i = 1; i < s.length; i++) km += distanceKm(s[i - 1], s[i])
  const name = doc.querySelector('metadata > name, trk > name')?.textContent?.trim() || file.name
  return {
    id: `track-${++nextId}`,
    name,
    segments,
    start: Math.min(...all.map((p) => p.t)),
    end: Math.max(...all.map((p) => p.t)),
    km,
    points: all.length
  }
}

/** The camera clock's reading as if it were UTC (ms); subtract the camera's offset to get real UTC */
function wallMs(p: GeoPhoto): number | null {
  const m = p.wallTime ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(p.wallTime) : null
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null
}

/** The UTC time of a photo for a camera `offsetMin` minutes east of UTC */
export function photoUtc(p: GeoPhoto, offsetMin: number): number | null {
  const wall = wallMs(p)
  return wall === null ? null : wall - offsetMin * 60_000
}

/** First index in `pts` with t >= `t` (pts sorted by time) */
function lowerBound(pts: TrackPoint[], t: number): number {
  let lo = 0
  let hi = pts.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (pts[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Where each photo was, from the tracks: between two points of one segment the place is
 * interpolated by time; next to one point (an end, or a gap) it is that point. A photo more than
 * `maxGapMs` from the nearest point gets no place.
 */
export function matchPhotos(photos: GeoPhoto[], tracks: Track[], offsetMin: number, maxGapMs: number): Match[] {
  const segments = tracks.flatMap((t) => t.segments)
  return photos.map((photo): Match => {
    const t = photoUtc(photo, offsetMin)
    if (t === null) return { photo, place: null, reason: 'no-time' }
    let best: { place: GeoLocation; gapMs: number } | null = null
    for (const seg of segments) {
      if (t < seg[0].t - maxGapMs || t > seg[seg.length - 1].t + maxGapMs) continue
      const i = lowerBound(seg, t)
      const a = seg[i - 1]
      const b = seg[i]
      let cand: { place: GeoLocation; gapMs: number }
      if (a && b) {
        const gapMs = Math.min(t - a.t, b.t - t)
        const f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t)
        cand = { place: { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f }, gapMs }
      } else {
        const p = a ?? b
        cand = { place: { lat: p.lat, lon: p.lon }, gapMs: Math.abs(t - p.t) }
      }
      if (cand.gapMs <= maxGapMs && (!best || cand.gapMs < best.gapMs)) best = cand
    }
    return best ? { photo, ...best } : { photo, place: null, reason: 'too-far' }
  })
}

/** Offsets tried by the guess: −12:00 … +14:00 in 15-minute steps */
const GUESS_STEPS = Array.from({ length: (26 * 60) / 15 + 1 }, (_, i) => -12 * 60 + i * 15)

/**
 * A starting offset for the camera clock: the time zone most photos wrote (OffsetTimeOriginal),
 * else the 15-minute step that puts the most photos on the tracks (ties: the one closest to this
 * computer's zone at the time of the tracks).
 */
export function guessOffset(photos: GeoPhoto[], tracks: Track[], maxGapMs: number): number {
  const zones = new Map<number, number>()
  for (const p of photos) if (p.tzOffset !== undefined) zones.set(p.tzOffset, (zones.get(p.tzOffset) ?? 0) + 1)
  if (zones.size) return [...zones].sort((a, b) => b[1] - a[1])[0][0]

  const local = tracks.length ? -new Date(tracks[0].start).getTimezoneOffset() : -new Date().getTimezoneOffset()
  let best = local
  let bestCount = -1
  for (const off of GUESS_STEPS) {
    const count = matchPhotos(photos, tracks, off, maxGapMs).filter((m) => m.place).length
    if (count > bestCount || (count === bestCount && Math.abs(off - local) < Math.abs(best - local))) {
      best = off
      bestCount = count
    }
  }
  return best
}

/** "+1:00", "−5:30", "±0:00" */
export function formatOffset(min: number): string {
  const sign = min > 0 ? '+' : min < 0 ? '−' : '±'
  const a = Math.abs(min)
  return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`
}

/** Reads "+1", "+1:30", "-5:30", "−0:45" (hours, or hours:minutes) into minutes; null when not valid */
export function parseOffset(text: string): number | null {
  const s = text.trim().replace('−', '-').replace('±', '')
  let m = /^([+-]?)(\d{1,2}):(\d{2})$/.exec(s)
  let min: number | null = null
  if (m) min = Number(m[3]) < 60 ? Number(m[2]) * 60 + Number(m[3]) : null
  else if ((m = /^([+-]?)(\d{1,2})$/.exec(s))) min = Number(m[2]) * 60
  if (min === null || min > 14 * 60) return null
  return m![1] === '-' ? -min : min
}
