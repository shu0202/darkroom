import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseDcp, type CameraProfileData } from '../shared/dcp'
import type { CameraProfileInfo } from '../shared/types'

// Camera profiles (.dcp) from Adobe software that is installed on this computer: Lightroom
// Classic, Camera Raw or the free Adobe DNG Converter, and the user's own profiles in Camera Raw's
// user folder. Darkroom reads them where they are; it never copies or ships them.

/** Where Adobe installs profiles, the user's own folder first (it wins on equal names) */
function profileDirs(): { dir: string; custom: boolean }[] {
  const home = os.homedir()
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming')
    const programData = process.env.ProgramData ?? 'C:\\ProgramData'
    return [
      { dir: path.join(appData, 'Adobe', 'CameraRaw', 'CameraProfiles'), custom: true },
      { dir: path.join(programData, 'Adobe', 'CameraRaw', 'CameraProfiles'), custom: false }
    ]
  }
  return [
    { dir: path.join(home, 'Library', 'Application Support', 'Adobe', 'CameraRaw', 'CameraProfiles'), custom: true },
    { dir: '/Library/Application Support/Adobe/CameraRaw/CameraProfiles', custom: false },
    { dir: '/Applications/Adobe Lightroom Classic/Adobe Lightroom Classic.app/Contents/Resources/CameraProfiles', custom: false }
  ]
}

interface FileEntry {
  file: string
  custom: boolean
}

let index: Promise<FileEntry[]> | null = null

/** Every .dcp file in the profile folders (about 1,500 with Lightroom); read once per run */
function allFiles(): Promise<FileEntry[]> {
  index ??= (async () => {
    const out: FileEntry[] = []
    for (const { dir, custom } of profileDirs()) {
      const walk = async (d: string, depth: number): Promise<void> => {
        let items: import('node:fs').Dirent[]
        try {
          items = await fs.readdir(d, { withFileTypes: true })
        } catch {
          return
        }
        for (const it of items) {
          const p = path.join(d, it.name)
          if (it.isDirectory() && depth < 4) await walk(p, depth + 1)
          else if (it.isFile() && it.name.toLowerCase().endsWith('.dcp')) out.push({ file: p, custom })
        }
      }
      await walk(dir, 0)
    }
    return out
  })()
  return index
}

const found = new Map<string, Promise<{ info: CameraProfileInfo; file: string }[]>>()

/**
 * Profiles for one camera ("Make Model" as LibRaw names it, which is how Adobe names its files).
 * The file name narrows the search; the profile's own camera tag decides.
 */
export function profilesFor(camera: string): Promise<{ info: CameraProfileInfo; file: string }[]> {
  const key = camera.toLowerCase()
  let list = found.get(key)
  if (!list) {
    list = (async () => {
      const files = await allFiles()
      const byName = new Map<string, { info: CameraProfileInfo; file: string }>()
      for (const { file, custom } of files) {
        const base = path.basename(file).toLowerCase()
        // Adobe's names start with the camera; the user's own files may have any name
        if (!custom && !base.startsWith(`${key} `)) continue
        try {
          const p = parseDcp(new Uint8Array(await fs.readFile(file)))
          if (p.camera.toLowerCase() !== key) continue
          const group = custom ? 'Custom' : p.name.startsWith('Camera ') ? 'Camera Matching' : 'Adobe'
          if (!byName.has(p.name)) byName.set(p.name, { info: { name: p.name, group }, file })
        } catch {
          // Not a readable profile: left out
        }
      }
      const order = { Adobe: 0, 'Camera Matching': 1, Custom: 2 }
      return [...byName.values()].sort((a, b) => order[a.info.group] - order[b.info.group] || a.info.name.localeCompare(b.info.name))
    })()
    found.set(key, list)
  }
  return list
}

/** The full profile (matrices, tables, curve) by camera and profile name */
export async function readProfile(camera: unknown, name: unknown): Promise<CameraProfileData> {
  if (typeof camera !== 'string' || typeof name !== 'string') throw new Error('Invalid camera profile')
  const hit = (await profilesFor(camera)).find((p) => p.info.name === name)
  if (!hit) throw new Error(`No profile "${name}" for ${camera}`)
  return parseDcp(new Uint8Array(await fs.readFile(hit.file)))
}
