/**
 * A 3D color lookup table from an Adobe / Resolve `.cube` file: values are listed with red
 * changing fastest, then green, then blue. Main reads it to check imports; the renderer to use it.
 */
export interface Cube {
  title: string | null
  /** Points per side (2 … 128) */
  size: number
  domainMin: [number, number, number]
  domainMax: [number, number, number]
  /** size³ RGB values, red fastest */
  data: Float32Array
}

export const MAX_CUBE_SIZE = 128

/** Parses a .cube file; throws with a short reason when it is not a usable 3D LUT */
export function parseCube(text: string): Cube {
  let title: string | null = null
  let size = 0
  let domainMin: [number, number, number] = [0, 0, 0]
  let domainMax: [number, number, number] = [1, 1, 1]
  let data: Float32Array | null = null
  let n = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    const word = parts[0].toUpperCase()
    if (word === 'TITLE') title = line.slice(5).trim().replace(/^"|"$/g, '') || null
    else if (word === 'LUT_3D_SIZE') {
      size = Number(parts[1])
      if (!Number.isInteger(size) || size < 2 || size > MAX_CUBE_SIZE) throw new Error(`Unsupported LUT size ${parts[1]}`)
      data = new Float32Array(size * size * size * 3)
    } else if (word === 'LUT_1D_SIZE') throw new Error('1D LUTs are not supported')
    else if (word === 'DOMAIN_MIN' || word === 'DOMAIN_MAX') {
      const v = parts.slice(1, 4).map(Number) as [number, number, number]
      if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) throw new Error(`Bad ${word}`)
      if (word === 'DOMAIN_MIN') domainMin = v
      else domainMax = v
    } else if (/^[-+.\d]/.test(word)) {
      if (!data) throw new Error('Values before LUT_3D_SIZE')
      if (n + 3 > data.length) throw new Error('Too many values')
      for (let i = 0; i < 3; i++) {
        const v = Number(parts[i])
        if (!Number.isFinite(v)) throw new Error('Bad value')
        data[n++] = v
      }
    }
    // Other keywords (LUT_IN_VIDEO_RANGE, …) are ignored
  }
  if (!data) throw new Error('No LUT_3D_SIZE')
  if (n !== data.length) throw new Error(`Expected ${data.length / 3} values, found ${n / 3}`)
  if (domainMax.some((v, i) => v <= domainMin[i])) throw new Error('Bad domain')
  return { title, size, domainMin, domainMax, data }
}
