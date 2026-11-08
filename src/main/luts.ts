import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { parseCube } from '../shared/cube'
import type { LutInfo } from '../shared/types'

// Imported .cube LUTs: one file each in the LUTs folder, kept as they were imported. Files
// added to the folder by hand show up too; files that do not parse are left out of the list.

export const lutsDir = (): string => path.join(app.getPath('userData'), 'LUTs')

const fileOf = (id: unknown): string => {
  // Ids come from the renderer and from sidecars: only plain file names inside the LUTs folder
  if (typeof id !== 'string' || !/^[\w .-]{1,100}$/.test(id) || id.startsWith('.')) throw new Error('Invalid LUT')
  return path.join(lutsDir(), `${id}.cube`)
}

export async function listLuts(): Promise<LutInfo[]> {
  let names: string[]
  try {
    names = await fs.readdir(lutsDir())
  } catch {
    return []
  }
  const all = await Promise.all(
    names
      .filter((n) => n.toLowerCase().endsWith('.cube') && !n.startsWith('.'))
      .map(async (n): Promise<LutInfo | null> => {
        const id = n.slice(0, -5)
        try {
          const cube = parseCube(await fs.readFile(path.join(lutsDir(), n), 'utf8'))
          return { id, name: cube.title ?? id, size: cube.size }
        } catch {
          return null
        }
      })
  )
  return all.filter((l): l is LutInfo => l !== null).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

export const readLut = (id: unknown): Promise<string> => fs.readFile(fileOf(id), 'utf8')

/** Copies .cube files into the LUTs folder; files that are not 3D LUTs are skipped (with the reason) */
export async function importLuts(files: string[]): Promise<{ imported: LutInfo[]; skipped: string[] }> {
  await fs.mkdir(lutsDir(), { recursive: true })
  const imported: LutInfo[] = []
  const skipped: string[] = []
  for (const file of files) {
    try {
      const text = await fs.readFile(file, 'utf8')
      const cube = parseCube(text)
      const base = path.parse(file).name.replace(/[^\w .-]+/g, '').replace(/^[ .]+/, '').trim().slice(0, 60) || 'LUT'
      // Never replace a LUT that is there: a photo may use it
      for (let n = 1; ; n++) {
        const id = n === 1 ? base : `${base}-${n}`
        try {
          await fs.writeFile(fileOf(id), text, { flag: 'wx' })
          imported.push({ id, name: cube.title ?? id, size: cube.size })
          break
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
        }
      }
    } catch (err) {
      skipped.push(`${path.basename(file)}: ${(err as Error).message}`)
    }
  }
  return { imported, skipped }
}
