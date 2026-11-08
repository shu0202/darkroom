import { useCallback, useEffect, useState } from 'react'
import { parseCube, type Cube } from '../../../shared/cube'
import type { LutInfo } from '../../../shared/types'

// LUTs the pipeline can use right now. The pipeline renders synchronously, so a LUT is loaded
// (from the LUTs folder, through the main process) before a render that needs it.
const loaded = new Map<string, Cube>()
const loading = new Map<string, Promise<Cube | null>>()

/** A loaded LUT, or null when it is not loaded (yet) */
export const getLut = (id: string): Cube | null => loaded.get(id) ?? null

/** Loads a LUT once; null when it is missing or broken (the photo then shows without it) */
export function loadLut(id: string): Promise<Cube | null> {
  const ready = loaded.get(id)
  if (ready) return Promise.resolve(ready)
  let p = loading.get(id)
  if (!p) {
    p = window.api
      .readLut(id)
      .then((text) => {
        const cube = parseCube(text)
        loaded.set(id, cube)
        return cube
      })
      .catch((err: unknown) => {
        console.error(`LUT ${id}:`, err)
        return null
      })
      .finally(() => loading.delete(id))
    loading.set(id, p)
  }
  return p
}

/** The LUTs folder as a list; `refresh` reads it again after an import */
export function useLuts(): { luts: LutInfo[]; refresh(): Promise<void> } {
  const [luts, setLuts] = useState<LutInfo[]>([])
  const refresh = useCallback(async () => {
    try {
      setLuts(await window.api.listLuts())
    } catch {
      // The list stays as it was; a LUT already chosen still works
    }
  }, [])
  useEffect(() => void refresh(), [refresh])
  return { luts, refresh }
}
