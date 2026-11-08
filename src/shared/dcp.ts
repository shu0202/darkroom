// DNG Camera Profiles (.dcp), read with the tags of the public DNG specification (1.6, chapter 6:
// "Mapping Camera Color Space to CIE XYZ Space"). A DCP file is a small TIFF-style file with the
// magic 'IIRC' / 'MMCR' instead of a TIFF magic. Darkroom reads profiles where the user's Adobe
// software installed them; it does not ship or copy them.

export interface HueSatMap {
  /** Hue, saturation and value divisions (value = 1: a 2.5D table) */
  hues: number
  sats: number
  vals: number
  /** Per entry: hue shift (degrees), saturation scale, value scale; ordered value, hue, saturation (saturation fastest) */
  data: Float32Array
  /** true: the value axis is indexed with sRGB-encoded values */
  srgb: boolean
}

export interface CameraProfileData {
  name: string
  /** The camera the profile is made for, as the DNG UniqueCameraModel tag names it */
  camera: string
  /** Temperatures (K) of the two calibration lights; one profile may have only one */
  temp1: number
  temp2: number | null
  /** XYZ → camera (row-major 3 × 3) for each light */
  colorMatrix1: number[]
  colorMatrix2: number[] | null
  /** White-balanced camera → XYZ D50, for each light (optional in a DCP) */
  forwardMatrix1: number[] | null
  forwardMatrix2: number[] | null
  hueSatMap1: HueSatMap | null
  hueSatMap2: HueSatMap | null
  lookTable: HueSatMap | null
  /** [x0, y0, x1, y1, …] in 0–1; null = no curve in the profile */
  toneCurve: number[] | null
  /** EV to add to the base exposure */
  baselineExposureOffset: number
  copyright: string | null
}

/** Light sources of the CalibrationIlluminant tags (EXIF LightSource codes), in kelvin */
const ILLUMINANT_K: Record<number, number> = {
  1: 5500, 2: 4150, 3: 2850, 4: 5500, 9: 5500, 10: 6500, 11: 7500, 12: 6430, 13: 5000, 14: 4150, 15: 3450,
  16: 2940, 17: 2856, 18: 4874, 19: 6774, 20: 5503, 21: 6504, 22: 7504, 23: 5003, 24: 3200
}

const TAG = {
  uniqueCameraModel: 50708,
  colorMatrix1: 50721,
  colorMatrix2: 50722,
  calibrationIlluminant1: 50778,
  calibrationIlluminant2: 50779,
  profileName: 50936,
  hueSatMapDims: 50937,
  hueSatMapData1: 50938,
  hueSatMapData2: 50939,
  toneCurve: 50940,
  copyright: 50942,
  forwardMatrix1: 50964,
  forwardMatrix2: 50965,
  lookTableDims: 50981,
  lookTableData: 50982,
  hueSatMapEncoding: 51107,
  lookTableEncoding: 51108,
  baselineExposureOffset: 51109
} as const

/** Bytes per value of each TIFF field type */
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }

interface Entry {
  type: number
  count: number
  /** Offset of the value bytes in the file */
  at: number
}

/** Reads the tags of a DCP file; throws when the file is not a camera profile */
function readEntries(buf: Uint8Array): { entries: Map<number, Entry>; view: DataView; le: boolean } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const order = String.fromCharCode(buf[0], buf[1])
  if (order !== 'II' && order !== 'MM') throw new Error('Not a camera profile')
  const le = order === 'II'
  // 0x4352 = 'RC' (DCP); 42 would be a TIFF / DNG file with an embedded profile
  const magic = view.getUint16(2, le)
  if (magic !== 0x4352 && magic !== 42) throw new Error('Not a camera profile')
  const ifd = view.getUint32(4, le)
  const n = view.getUint16(ifd, le)
  const entries = new Map<number, Entry>()
  for (let i = 0; i < n; i++) {
    const p = ifd + 2 + i * 12
    const type = view.getUint16(p + 2, le)
    const count = view.getUint32(p + 4, le)
    const size = (TYPE_SIZE[type] ?? 1) * count
    const at = size <= 4 ? p + 8 : view.getUint32(p + 8, le)
    if (at + size > buf.byteLength) continue
    entries.set(view.getUint16(p, le), { type, count, at })
  }
  return { entries, view, le }
}

/** Parses a .dcp file */
export function parseDcp(bytes: Uint8Array): CameraProfileData {
  const { entries, view, le } = readEntries(bytes)
  const text = (tag: number): string | null => {
    const e = entries.get(tag)
    if (!e) return null
    let s = ''
    for (let i = 0; i < e.count; i++) {
      const c = bytes[e.at + i]
      if (!c) break
      s += String.fromCharCode(c)
    }
    // ASCII in the spec; Adobe's names are UTF-8 in practice
    try {
      return decodeURIComponent(escape(s)).trim()
    } catch {
      return s.trim()
    }
  }
  const numbers = (tag: number): number[] | null => {
    const e = entries.get(tag)
    if (!e) return null
    const out: number[] = []
    for (let i = 0; i < e.count; i++) {
      const p = e.at + i * (TYPE_SIZE[e.type] ?? 1)
      if (e.type === 3) out.push(view.getUint16(p, le))
      else if (e.type === 4) out.push(view.getUint32(p, le))
      else if (e.type === 9) out.push(view.getInt32(p, le))
      else if (e.type === 11) out.push(view.getFloat32(p, le))
      else if (e.type === 12) out.push(view.getFloat64(p, le))
      else if (e.type === 5) out.push(view.getUint32(p, le) / (view.getUint32(p + 4, le) || 1))
      else if (e.type === 10) out.push(view.getInt32(p, le) / (view.getInt32(p + 4, le) || 1))
      else out.push(bytes[p])
    }
    return out
  }
  const matrix = (tag: number): number[] | null => {
    const m = numbers(tag)
    return m && m.length >= 9 ? m.slice(0, 9) : null
  }
  const table = (dimsTag: number, dataTag: number, encodingTag: number): HueSatMap | null => {
    const dims = numbers(dimsTag)
    const data = numbers(dataTag)
    if (!dims || dims.length < 3 || !data) return null
    const [hues, sats, vals] = dims
    if (!hues || !sats || !vals || data.length !== hues * sats * vals * 3) return null
    return { hues, sats, vals: Math.max(1, vals), data: Float32Array.from(data), srgb: numbers(encodingTag)?.[0] === 1 }
  }

  const colorMatrix1 = matrix(TAG.colorMatrix1)
  if (!colorMatrix1) throw new Error('The profile has no color matrix')
  const temp = (tag: number): number | null => {
    const code = numbers(tag)?.[0]
    return code === undefined ? null : (ILLUMINANT_K[code] ?? null)
  }
  const colorMatrix2 = matrix(TAG.colorMatrix2)
  const t1 = temp(TAG.calibrationIlluminant1) ?? 6504
  const t2 = colorMatrix2 ? temp(TAG.calibrationIlluminant2) : null
  const curve = numbers(TAG.toneCurve)
  return {
    name: text(TAG.profileName) ?? 'Camera Profile',
    camera: text(TAG.uniqueCameraModel) ?? '',
    temp1: t1,
    temp2: t2 && t2 !== t1 ? t2 : null,
    colorMatrix1,
    colorMatrix2: t2 && t2 !== t1 ? colorMatrix2 : null,
    forwardMatrix1: matrix(TAG.forwardMatrix1),
    forwardMatrix2: t2 && t2 !== t1 ? matrix(TAG.forwardMatrix2) : null,
    hueSatMap1: table(TAG.hueSatMapDims, TAG.hueSatMapData1, TAG.hueSatMapEncoding),
    hueSatMap2: t2 && t2 !== t1 ? table(TAG.hueSatMapDims, TAG.hueSatMapData2, TAG.hueSatMapEncoding) : null,
    lookTable: table(TAG.lookTableDims, TAG.lookTableData, TAG.lookTableEncoding),
    toneCurve: curve && curve.length >= 4 && curve.length % 2 === 0 ? curve : null,
    baselineExposureOffset: numbers(TAG.baselineExposureOffset)?.[0] ?? 0,
    copyright: text(TAG.copyright)
  }
}

/** Name and camera only (for lists), without reading the tables */
export function peekDcp(bytes: Uint8Array): { name: string; camera: string } {
  const p = parseDcp(bytes)
  return { name: p.name, camera: p.camera }
}
