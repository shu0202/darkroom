import fs from 'node:fs/promises'
import path from 'node:path'
import { app, net, protocol } from 'electron'

// Map tiles for the Map view: tile://osm/<z>/<x>/<y>.png
//
// The main process fetches the tiles, not the page, so the page's Content-Security-Policy stays
// closed to the network. The OpenStreetMap tile policy asks for a User-Agent that names the app,
// few connections at a time and a local cache: tiles are kept in `TileCache/` in the user-data
// folder and fetched again only after TILE_MAX_AGE_MS. When the network is off, an old tile is
// better than none.

const SOURCE = 'https://tile.openstreetmap.org'
export const USER_AGENT = `Darkroom/${app.getVersion()} (personal photo browser; Electron)`
const TILE_MAX_AGE_MS = 30 * 24 * 3600 * 1000
const MAX_ZOOM = 19
const FETCH_AT_ONCE = 2

const cacheDir = (): string => path.join(app.getPath('userData'), 'TileCache', 'osm')

export const TILE_SCHEME = { scheme: 'tile', privileges: { standard: true, secure: true, supportFetchAPI: true } }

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

// Tiles that are being fetched now: a second request for the same tile waits for the first
const inFlight = new Map<string, Promise<Buffer>>()

function fetchTile(z: number, x: number, y: number, file: string): Promise<Buffer> {
  const key = `${z}/${x}/${y}`
  const running = inFlight.get(key)
  if (running) return running
  const job = limited(async () => {
    const res = await net.fetch(`${SOURCE}/${key}.png`, { headers: { 'User-Agent': USER_AGENT } })
    if (!res.ok) throw new Error(`Tile ${key}: HTTP ${res.status}`)
    const body = Buffer.from(await res.arrayBuffer())
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fs.writeFile(tmp, body)
    await fs.rename(tmp, file)
    return body
  }).finally(() => inFlight.delete(key))
  inFlight.set(key, job)
  return job
}

const png = (body: Buffer): Response =>
  new Response(new Uint8Array(body), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' } })

export function registerTileProtocol(): void {
  protocol.handle('tile', async (req) => {
    const url = new URL(req.url)
    const m = /^\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.png$/.exec(url.pathname)
    if (url.hostname !== 'osm' || !m) return new Response('Not found', { status: 404 })
    const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const n = 2 ** z
    if (z > MAX_ZOOM || x >= n || y >= n) return new Response('Not found', { status: 404 })

    const file = path.join(cacheDir(), String(z), String(x), `${y}.png`)
    const cached = await fs.stat(file).catch(() => null)
    if (cached && Date.now() - cached.mtimeMs < TILE_MAX_AGE_MS) return png(await fs.readFile(file))
    try {
      return png(await fetchTile(z, x, y, file))
    } catch (err) {
      if (cached) return png(await fs.readFile(file))
      return new Response(String(err), { status: 502 })
    }
  })
}
