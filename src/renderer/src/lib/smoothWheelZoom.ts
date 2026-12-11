import L from 'leaflet'

// Leaflet's own wheel zoom waits for the wheel to stop, then jumps a full step with a CSS
// animation, so a trackpad or a wheel feels like steps. This one eases the map toward a target
// zoom on each animation frame and keeps the point under the pointer in place. Clusters and
// other 'zoomend'/'moveend' listeners update once, when the zoom stops.

/** Zoom levels for one pixel of wheel delta (a mouse wheel notch is about 100 px) */
const WHEEL_RATE = 1 / 220
/** Zoom levels for one pixel of trackpad pinch delta (smaller deltas, ctrlKey set) */
const PINCH_RATE = 1 / 70
/** Part of the remaining distance to the target that one frame covers */
const EASE = 0.22
/** Time after the last frame before the zoom counts as stopped */
const END_DELAY = 120

// Leaflet's internal move steps; stable through 1.9
interface MapInternals {
  _moveStart(zoomChanged: boolean, noMoveStart: boolean): L.Map
  _move(center: L.LatLng, zoom: number): L.Map
  _moveEnd(zoomChanged: boolean): L.Map
}

/** Adds smooth wheel and pinch zoom; set `scrollWheelZoom: false` on the map. Returns a function that removes it. */
export function smoothWheelZoom(map: L.Map): () => void {
  const box = map.getContainer()
  const inner = map as unknown as MapInternals
  let target = 0
  let anchor = L.point(0, 0)
  let frame = 0
  let moving = false
  let endTimer: ReturnType<typeof setTimeout> | undefined

  const step = (): void => {
    frame = 0
    const zoom = map.getZoom()
    let next = zoom + (target - zoom) * EASE
    if (Math.abs(target - next) < 0.002) next = target

    // Keep the point under the pointer still (as Leaflet's setZoomAround does)
    const half = map.getSize().divideBy(2)
    const scale = map.getZoomScale(next, zoom)
    const center = map.containerPointToLatLng(half.add(anchor.subtract(half).multiplyBy(1 - 1 / scale)))
    inner._move(center, next)

    if (next !== target) {
      frame = requestAnimationFrame(step)
    } else {
      endTimer = setTimeout(() => {
        moving = false
        inner._moveEnd(true)
      }, END_DELAY)
    }
  }

  const onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    clearTimeout(endTimer)
    if (!moving) {
      map.stop()
      moving = true
      target = map.getZoom()
      inner._moveStart(true, false)
    }
    const px = e.deltaY * (e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? 400 : 1)
    const delta = -px * (e.ctrlKey ? PINCH_RATE : WHEEL_RATE)
    target = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), target + delta))
    anchor = map.mouseEventToContainerPoint(e as unknown as MouseEvent)
    if (!frame) frame = requestAnimationFrame(step)
  }

  box.addEventListener('wheel', onWheel, { passive: false })
  return () => {
    box.removeEventListener('wheel', onWheel)
    cancelAnimationFrame(frame)
    clearTimeout(endTimer)
  }
}
