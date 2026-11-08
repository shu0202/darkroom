import { useEffect, useState } from 'react'
import type { CameraProfileData } from '../../../shared/dcp'
import type { CameraProfileInfo } from '../../../shared/types'

// Camera profiles (.dcp) the pipeline can use right now, by camera and name. The pipeline renders
// synchronously, so a profile is loaded (through the main process) before a render that needs it.
const loaded = new Map<string, CameraProfileData>()
const loading = new Map<string, Promise<CameraProfileData | null>>()
const key = (camera: string, name: string): string => `${camera.toLowerCase()}|${name}`

/** A loaded profile, or null when it is not loaded (yet) or not installed */
export const getCameraProfile = (camera: string, name: string): CameraProfileData | null => loaded.get(key(camera, name)) ?? null

/** Loads a profile once; null when this computer has no such profile for the camera */
export function loadCameraProfile(camera: string, name: string): Promise<CameraProfileData | null> {
  const k = key(camera, name)
  const ready = loaded.get(k)
  if (ready) return Promise.resolve(ready)
  let p = loading.get(k)
  if (!p) {
    p = window.api
      .readCameraProfile(camera, name)
      .then((data) => {
        loaded.set(k, data)
        return data
      })
      .catch(() => null)
      .finally(() => loading.delete(k))
    loading.set(k, p)
  }
  return p
}

/** The camera profiles installed for a camera; empty for other photos or when none are installed */
export function useCameraProfiles(camera: string | null): CameraProfileInfo[] {
  const [list, setList] = useState<CameraProfileInfo[]>([])
  useEffect(() => {
    let alive = true
    setList([])
    if (camera) void window.api.cameraProfiles(camera).then((l) => alive && setList(l), () => undefined)
    return () => {
      alive = false
    }
  }, [camera])
  return list
}
