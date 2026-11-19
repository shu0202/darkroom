import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import type { Place } from '../shared/types'

export interface Settings {
  lastRoot?: string
  lastFolder?: string
  /** Opened root folders, newest first */
  recent?: string[]
  /** Map tile server, a template with {z}/{x}/{y}; missing = OpenStreetMap (see mapServices.ts) */
  tileUrl?: string
  /** Nominatim-compatible /search endpoint; missing = OpenStreetMap Nominatim */
  searchUrl?: string
  /** Places last set from the Viewer's Location field, newest first (see recentPlaces.ts) */
  recentPlaces?: Place[]
}

const file = (): string => path.join(app.getPath('userData'), 'settings.json')

export async function loadSettings(): Promise<Settings> {
  try {
    return JSON.parse(await fs.readFile(file(), 'utf8')) as Settings
  } catch {
    return {}
  }
}

export async function saveSettings(patch: Settings): Promise<void> {
  const next = { ...(await loadSettings()), ...patch }
  await fs.writeFile(file(), JSON.stringify(next, null, 2))
}
