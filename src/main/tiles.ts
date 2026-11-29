import fs from 'node:fs/promises'
import path from 'node:path'
import { app, net, protocol } from 'electron'
import { FIXED_TILE_URLS } from '../shared/mapStyles'
import { fillTileUrl, getMapServices, tileKey } from './mapServices'

// Map tiles for the Map view: tile://<server>/<z>/<x>/<y>.png, where <server> is the tile key of
// the Map Services tile server ('osm' for OpenStreetMap, see mapServices.ts) or one of the fixed
// servers of the map styles (shared/mapStyles.ts).
//
// The main process fetches the tiles, not the page, so the page's Content-Security-Policy stays
// closed to the network. The OpenStreetMap tile policy asks for a User-Agent that names the app,
// few connections at a time and a local cache that obeys the server's cache headers: each tile
// keeps its ETag, Last-Modified and expiry in <y>.json beside <y>.png. A fresh tile needs no
// request; an expired one is checked with a conditional request (304 = keep the file). A tile in
// the server's stale-while-revalidate window shows at once and is checked in the background (the
// OpenStreetMap CDN often sends tiles that are already past max-age). When the network is off, an
// old tile is better than none.

export const USER_AGENT = `Darkroom/${app.getVersion()} (personal photo browser; Electron)`
/** How long a tile stays fresh when the server's headers do not say */
const MIN_AGE_MS = 7 * 24 * 3600 * 1000
/** The most the page's own cache keeps a tile, so a changed tile shows in the next session */
const PAGE_MAX_AGE_S = 86400
const MAX_ZOOM = 19
const FETCH_AT_ONCE = 2

export const TILE_SCHEME = { scheme: 'tile', privileges: { standard: true, secure: true, supportFetchAPI: true } }

interface TileMeta {
  /** When the tile goes stale, ms since 1970 */
  expires: number
  /** Until when a stale tile may show while it is checked (stale-while-revalidate) */
  staleUntil?: number
  etag?: string
  lastModified?: string
  type?: string
}

interface Tile {
  body: Buffer
  meta: TileMeta
}

// A small queue, so a fast pan never opens more than FETCH_AT_ONCE connections to the tile server
let active = 0
const waiting: (() => void)[] = []
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (active >= FETCH_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
  active++
  try {
    return await task()
  } finally {
    active--
    waiting.shift()?.()
  }
}

/** A Cache-Control directive's number of seconds, or null */
function directive(cacheControl: string, name: string): number | null {
  const m = new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*"?(\\d+)"?`, 'i').exec(cacheControl)
  return m ? Number(m[1]) : null
}

/** Expiry and stale-while-revalidate end from the response's cache headers */
function freshness(headers: Headers): Pick<TileMeta, 'expires' | 'staleUntil'> {
  const expires = expiryOf(headers)
  const swr = directive(headers.get('cache-control') ?? '', 'stale-while-revalidate')
  return swr ? { expires, staleUntil: expires + swr * 1000 } : { expires }
}

/** The expiry the response's Cache-Control max-age or Expires gives, else MIN_AGE_MS from now */
function expiryOf(headers: Headers, now = Date.now()): number {
  const maxAge = directive(headers.get('cache-control') ?? '', 'max-age')
  if (maxAge !== null) {
    const age = Number(headers.get('age')) || 0
    return now + Math.max(0, maxAge - age) * 1000
  }
  const expires = Date.parse(headers.get('expires') ?? '')
  if (Number.isFinite(expires)) {
    // Measured against the server's own clock, when it sends one, so a wrong local clock does not matter
    const date = Date.parse(headers.get('date') ?? '')
    return now + Math.max(0, expires - (Number.isFinite(date) ? date : now))
  }
  return now + MIN_AGE_MS
}

async function readTile(file: string): Promise<Tile | null> {
  const body = await fs.readFile(file).catch(() => null)
  if (!body) return null
  try {
    const meta = JSON.parse(await fs.readFile(metaFile(file), 'utf8')) as TileMeta
    if (typeof meta.expires === 'number') return { body, meta }
  } catch {
    // a tile from before the cache kept headers: check it with the server
  }
  return { body, meta: { expires: 0 } }
}

const metaFile = (file: string): string => file.replace(/\.png$/, '.json')

/** Writes through a temporary file, so a crash never leaves half a file */
async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, data)
  await fs.rename(tmp, file)
}

async function saveTile(file: string, tile: Tile, bodyChanged: boolean): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  if (bodyChanged) await writeAtomic(file, tile.body)
  await writeAtomic(metaFile(file), JSON.stringify(tile.meta))
}

// Tiles that are being fetched now: a second request for the same tile waits for the first
const inFlight = new Map<string, Promise<Tile>>()

function fetchTile(url: string, file: string, cached: Tile | null): Promise<Tile> {
  const running = inFlight.get(file)
  if (running) return running
  const job = limited(async () => {
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT }
    if (cached?.meta.etag) headers['If-None-Match'] = cached.meta.etag
    if (cached?.meta.lastModified) headers['If-Modified-Since'] = cached.meta.lastModified
    const res = await net.fetch(url, { headers })

    if (res.status === 304 && cached) {
      // Still the same tile: only the expiry (and new validators, if any) change
      const meta: TileMeta = {
        ...cached.meta,
        staleUntil: undefined,
        ...freshness(res.headers),
        etag: res.headers.get('etag') ?? cached.meta.etag,
        lastModified: res.headers.get('last-modified') ?? cached.meta.lastModified
      }
      const tile = { body: cached.body, meta }
      await saveTile(file, tile, false)
      return tile
    }
    if (!res.ok) throw new Error(`Tile ${url}: HTTP ${res.status}`)
    const tile: Tile = {
      body: Buffer.from(await res.arrayBuffer()),
      meta: {
        ...freshness(res.headers),
        etag: res.headers.get('etag') ?? undefined,
        lastModified: res.headers.get('last-modified') ?? undefined,
        type: res.headers.get('content-type') ?? undefined
      }
    }
    await saveTile(file, tile, true)
    return tile
  }).finally(() => inFlight.delete(file))
  inFlight.set(file, job)
  return job
}

const respond = ({ body, meta }: Tile): Response => {
  const fresh = Math.floor((meta.expires - Date.now()) / 1000)
  const maxAge = Math.min(PAGE_MAX_AGE_S, Math.max(0, fresh))
  return new Response(new Uint8Array(body), {
    headers: { 'Content-Type': meta.type ?? 'image/png', 'Cache-Control': `max-age=${maxAge}` }
  })
}

export function registerTileProtocol(): void {
  protocol.handle('tile', async (req) => {
    const url = new URL(req.url)
    const m = /^\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.png$/.exec(url.pathname)
    const services = await getMapServices()
    // The Map Services server, or a fixed server of a map style; a tile:// host of an older
    // Map Services server (a page from before a change) gets nothing
    const key = url.hostname
    const tileUrl = key === tileKey(services.tileUrl) ? services.tileUrl : Object.hasOwn(FIXED_TILE_URLS, key) ? FIXED_TILE_URLS[key] : null
    if (!tileUrl || !m) return new Response('Not found', { status: 404 })
    const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const n = 2 ** z
    if (z > MAX_ZOOM || x >= n || y >= n) return new Response('Not found', { status: 404 })

    const file = path.join(app.getPath('userData'), 'TileCache', key, String(z), String(x), `${y}.png`)
    const cached = await readTile(file)
    const now = Date.now()
    if (cached && cached.meta.expires > now) return respond(cached)
    const refresh = (): Promise<Tile> => fetchTile(fillTileUrl(tileUrl, z, x, y), file, cached)
    if (cached && (cached.meta.staleUntil ?? 0) > now) {
      void refresh().catch(() => undefined)
      return respond(cached)
    }
    try {
      return respond(await refresh())
    } catch (err) {
      if (cached) return respond(cached)
      return new Response(String(err), { status: 502 })
    }
  })
}
