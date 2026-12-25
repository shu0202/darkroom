import { useEffect, useState } from 'react'

// The Subject mask of a photo (found and saved by the main process, src/main/subject.ts). The
// pipeline renders synchronously, so the mask is loaded before a render that needs it.

export interface SubjectMask {
  /** Grey: white = subject */
  image: HTMLImageElement
  /** False when the photo has no clear subject (the mask is all black) */
  found: boolean
  /** Middle of the subject, as fractions of the photo: the place of the mask's pin */
  centre: [number, number]
}

/** The subject mask of the photo that another photo:// URL shows */
export function subjectUrl(photo: string): string {
  const { searchParams } = new URL(photo)
  return `photo://subject/?p=${encodeURIComponent(searchParams.get('p') ?? '')}&v=${searchParams.get('v') ?? ''}`
}

const MAX_LOADED = 4
const loaded = new Map<string, Promise<SubjectMask>>()

async function load(url: string): Promise<SubjectMask> {
  const res = await fetch(url)
  if (!res.ok) throw new Error((await res.text()).replace(/^Error: /, '') || `Could not find the subject (${res.status})`)
  const blob = URL.createObjectURL(await res.blob())
  const image = new Image()
  image.src = blob
  await image.decode().finally(() => URL.revokeObjectURL(blob))
  // A small copy is enough to see if there is a subject, and where
  const N = 64
  const ctx = new OffscreenCanvas(N, N).getContext('2d')!
  ctx.drawImage(image, 0, 0, N, N)
  const { data } = ctx.getImageData(0, 0, N, N)
  let sum = 0
  let sx = 0
  let sy = 0
  for (let i = 0; i < N * N; i++) {
    const v = data[i * 4] / 255
    sum += v
    sx += v * ((i % N) + 0.5)
    sy += v * (Math.floor(i / N) + 0.5)
  }
  const found = sum > 0.2
  return { image, found, centre: found ? [sx / sum / N, sy / sum / N] : [0.5, 0.5] }
}

/** Finds the subject (the first time) or loads its mask; rejects when no detector works */
export function loadSubject(url: string): Promise<SubjectMask> {
  let p = loaded.get(url)
  if (!p) {
    p = load(url)
    loaded.set(url, p)
    p.catch(() => loaded.delete(url))
    if (loaded.size > MAX_LOADED) loaded.delete(loaded.keys().next().value!)
  }
  return p
}

/** The photo's subject mask once `wanted`; null until it is ready, or when it cannot be made */
export function useSubject(url: string, wanted: boolean): SubjectMask | null {
  const [state, setState] = useState<{ url: string; mask: SubjectMask } | null>(null)
  useEffect(() => {
    if (!wanted) return
    let alive = true
    loadSubject(url).then(
      (mask) => alive && setState({ url, mask }),
      (err: unknown) => console.error('Subject mask:', err)
    )
    return () => {
      alive = false
    }
  }, [url, wanted])
  return state?.url === url ? state.mask : null
}
