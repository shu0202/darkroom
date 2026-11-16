import { makeCurve } from './curve'
import {
  defaultParams,
  MAX_CURVE_POINTS,
  MIX_RANGES,
  normalizeParams,
  type CameraProfile,
  type CurvePoint,
  type EditGroup,
  type EditParams
} from './edits'
import { parseLua, type LuaValue } from './lua'
import { defaultAdjust, newId, normalizeMasks, type Mask, type MaskComponent } from './masks'
import { findAll, parseXml, type XmlNode } from './xml'

/**
 * Lightroom / Camera Raw presets (`.xmp`, and Lightroom Classic's old `.lrtemplate`) read into
 * Darkroom presets. The mapping is approximate: Darkroom's sliders use Lightroom's names and ranges,
 * so most values copy over as they are; settings Darkroom does not have are left out and named in
 * `skipped`. Adobe's creative profiles (encoded look tables) are not read.
 */

type Settings = Record<string, LuaValue>

export interface LightroomPreset {
  name: string
  /** The preset's group (Lightroom's preset folder), or null */
  group: string | null
  groups: EditGroup[]
  params: Partial<EditParams>
  /** Lightroom settings with values that Darkroom does not have, by name */
  skipped: string[]
}

// ---------------------------------------------------------------------------------------------
// Reading the files into one shape: a flat object of setting name → value (as in .lrtemplate)

const local = (name: string): string => name.slice(name.indexOf(':') + 1)

/** An XMP element's value: text, a list (Seq / Bag), the default text of an Alt, or an object */
function xmpValue(node: XmlNode): LuaValue {
  const list = node.children.find((c) => c.name === 'rdf:Seq' || c.name === 'rdf:Bag')
  if (list) return list.children.filter((c) => c.name === 'rdf:li').map(xmpValue)
  const alt = node.children.find((c) => c.name === 'rdf:Alt')
  if (alt) {
    const lis = alt.children.filter((c) => c.name === 'rdf:li')
    return (lis.find((l) => l.attrs['xml:lang'] === 'x-default') ?? lis[0])?.text.trim() ?? ''
  }
  const desc = node.children.find((c) => c.name === 'rdf:Description')
  if (desc) return xmpObject(desc)
  const hasFields = Object.keys(node.attrs).some((a) => a.includes(':') && !a.startsWith('xml')) || node.children.length > 0
  return hasFields ? xmpObject(node) : node.text.trim()
}

/** Attributes and child elements of an element, without their namespace prefixes */
function xmpObject(node: XmlNode): Settings {
  const out: Settings = {}
  for (const [k, v] of Object.entries(node.attrs)) {
    if (k.startsWith('xmlns') || k.startsWith('xml:') || k.startsWith('rdf:')) continue
    if (k.startsWith('crs:') || !k.includes(':')) out[local(k)] = v
  }
  for (const c of node.children) {
    if (c.name.startsWith('crs:')) out[local(c.name)] = xmpValue(c)
    else if (c.name === 'rdf:Description') Object.assign(out, xmpObject(c))
  }
  return out
}

/** The Camera Raw settings of an .xmp file; null when it holds none */
export function readXmpSettings(text: string): Settings | null {
  const doc = parseXml(text)
  const out: Settings = {}
  for (const d of findAll(doc, 'rdf:Description')) {
    // The top description(s) only; nested ones (Look, masks) are read as values of their parent
    if (Object.keys(d.attrs).some((a) => a.startsWith('crs:')) || d.children.some((c) => c.name.startsWith('crs:'))) {
      Object.assign(out, xmpObject(d))
      break
    }
  }
  return Object.keys(out).length ? out : null
}

/** The settings of an .lrtemplate file (s = { title, value = { settings = { … } } }); null when none */
export function readLrtemplateSettings(text: string): Settings | null {
  const root = parseLua(text)
  if (!root || typeof root !== 'object' || Array.isArray(root)) return null
  const value = root.value
  const settings = value && typeof value === 'object' && !Array.isArray(value) ? value.settings : null
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null
  const name = typeof root.title === 'string' ? root.title : typeof root.internalName === 'string' ? root.internalName : null
  return { ...settings, ...(name ? { Name: name } : {}) }
}

// ---------------------------------------------------------------------------------------------
// Values

function num(s: Settings, key: string): number | null {
  const v = s[key]
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

function bool(s: Settings, key: string): boolean | null {
  const v = s[key]
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') return /^(true|1)$/i.test(v.trim()) ? true : /^(false|0)$/i.test(v.trim()) ? false : null
  return null
}

const str = (s: Settings, key: string): string | null => (typeof s[key] === 'string' && (s[key] as string).trim() ? (s[key] as string).trim() : null)
const has = (s: Settings, keys: string[]): boolean => keys.some((k) => num(s, k) !== null)
const asObject = (v: LuaValue | undefined): Settings | null => (v && typeof v === 'object' && !Array.isArray(v) ? v : null)
/** A Lua table with only items, or one written as { ["1"] = …, ["2"] = … }, as a list */
function asList(v: LuaValue | undefined): LuaValue[] {
  if (Array.isArray(v)) return v
  const o = asObject(v)
  if (!o) return []
  return Object.keys(o)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => o[k])
}

/** A tone curve: "x, y" strings (XMP) or a flat x, y, x, y list (.lrtemplate), 0–255 */
function curvePoints(v: LuaValue | undefined): CurvePoint[] | null {
  const list = asList(v)
  const nums: number[] = []
  for (const item of list) {
    if (typeof item === 'number') nums.push(item)
    else if (typeof item === 'string') nums.push(...item.split(',').map((n) => Number(n.trim())))
  }
  if (nums.length < 4 || nums.length % 2 || nums.some((n) => !Number.isFinite(n))) return null
  let pts: CurvePoint[] = []
  for (let i = 0; i < nums.length; i += 2) pts.push([Math.min(1, Math.max(0, nums[i] / 255)), Math.min(1, Math.max(0, nums[i + 1] / 255))])
  pts.sort((a, b) => a[0] - b[0])
  pts = pts.filter((p, i) => i === 0 || p[0] - pts[i - 1][0] >= 0.004)
  return thin(pts)
}

/** At most MAX_CURVE_POINTS points: the curve is read again at even steps */
function thin(pts: CurvePoint[]): CurvePoint[] {
  if (pts.length <= MAX_CURVE_POINTS) return pts
  const f = makeCurve(pts)
  return Array.from({ length: MAX_CURVE_POINTS }, (_, i) => {
    const x = i / (MAX_CURVE_POINTS - 1)
    return [x, Math.min(1, Math.max(0, f(x)))] as CurvePoint
  })
}

const isIdentity = (pts: CurvePoint[]): boolean => pts.every(([x, y]) => Math.abs(x - y) < 0.002)

/**
 * Lightroom's parametric curve (Shadows, Darks, Lights, Highlights over regions split at 25 / 50 /
 * 75 %) as points: each region's middle moves up or down by up to about a tenth. Approximate.
 */
function parametricCurve(s: Settings): CurvePoint[] | null {
  const v = ['ParametricShadows', 'ParametricDarks', 'ParametricLights', 'ParametricHighlights'].map((k) => num(s, k) ?? 0)
  if (v.every((n) => n === 0)) return null
  const s1 = (num(s, 'ParametricShadowSplit') ?? 25) / 100
  const s2 = (num(s, 'ParametricMidtoneSplit') ?? 50) / 100
  const s3 = (num(s, 'ParametricHighlightSplit') ?? 75) / 100
  const xs = [s1 / 2, (s1 + s2) / 2, (s2 + s3) / 2, (s3 + 1) / 2]
  return [[0, 0], ...xs.map((x, i) => [x, Math.min(1, Math.max(0, x + (v[i] / 100) * 0.1))] as CurvePoint), [1, 1]]
}

// ---------------------------------------------------------------------------------------------
// Mapping

const SKIPPED: [string, string[]][] = [
  ['Texture', ['Texture']],
  ['Clarity', ['Clarity2012', 'Clarity']],
  ['Dehaze', ['Dehaze']],
  ['Calibration', ['RedHue', 'RedSaturation', 'GreenHue', 'GreenSaturation', 'BlueHue', 'BlueSaturation', 'ShadowTint']],
  ['Lens corrections', ['VignetteAmount', 'DefringePurpleAmount', 'DefringeGreenAmount', 'LensManualDistortionAmount']],
  ['Transform', ['PerspectiveVertical', 'PerspectiveHorizontal', 'PerspectiveRotate', 'PerspectiveScale', 'PerspectiveAspect', 'PerspectiveUpright']],
  ['Vignette highlights', ['PostCropVignetteHighlightContrast']]
]

/** Lightroom profile / look names Darkroom has its own version of */
function mapProfile(s: Settings, skipped: Set<string>): { camera: CameraProfile; mono: boolean } | null {
  const look = asObject(s.Look)
  const lookName = look ? str(look, 'Name') : null
  const camera = str(s, 'CameraProfile')
  if (!lookName && !camera) return null
  if (lookName) {
    const n = lookName.toLowerCase()
    if (n === 'adobe color') return { camera: 'color', mono: false }
    if (n === 'adobe neutral') return { camera: 'neutral', mono: false }
    if (n === 'adobe monochrome') return { camera: 'color', mono: true }
    if (n === 'adobe standard' || n.startsWith('camera ')) return { camera: `dcp:${lookName}`, mono: false }
    if (n === 'adobe standard b&w' || n.includes('monochrome')) {
      skipped.add(`Profile “${lookName}”`)
      return { camera: 'color', mono: true }
    }
    skipped.add(`Profile “${lookName}”`)
    // A creative look over a camera profile: keep the camera profile underneath, when it is a DCP
    if (camera && camera !== 'Embedded') return { camera: `dcp:${camera}`, mono: false }
    return { camera: 'color', mono: false }
  }
  if (camera === 'Embedded') return null
  return { camera: `dcp:${camera}`, mono: false }
}

/** Lightroom stores local slider values as −1 … +1 (exposure: ±4 stops) */
function localAdjust(c: Settings): Mask['adjust'] {
  const a = defaultAdjust()
  const v = (k: string): number => num(c, k) ?? 0
  a.exposure = v('LocalExposure2012') * 4
  a.contrast = v('LocalContrast2012') * 100
  a.highlights = v('LocalHighlights2012') * 100
  a.shadows = v('LocalShadows2012') * 100
  a.whites = v('LocalWhites2012') * 100
  a.blacks = v('LocalBlacks2012') * 100
  a.saturation = v('LocalSaturation') * 100
  a.temperature = v('LocalTemperature') * 100
  a.tint = v('LocalTint') * 100
  return a
}

const LOCAL_SKIPPED = ['LocalClarity2012', 'LocalClarity', 'LocalTexture', 'LocalDehaze', 'LocalSharpness', 'LocalLuminanceNoise', 'LocalMoire', 'LocalDefringe', 'LocalHue']

/** Linear and radial gradients of one correction; brushes, AI and range masks are left out */
function maskComponents(c: Settings, skipped: Set<string>): MaskComponent[] {
  const out: MaskComponent[] = []
  for (const item of asList(c.CorrectionMasks)) {
    const m = asObject(item)
    if (!m) continue
    const what = str(m, 'What') ?? ''
    const blend = num(m, 'MaskBlendMode') ?? 0
    if (blend === 2) {
      skipped.add('Intersected masks')
      continue
    }
    const mode = bool(m, 'MaskSubtractive') || blend === 1 ? 'subtract' : 'add'
    const inverted = bool(m, 'MaskInverted') === true
    if (what === 'Mask/Gradient') {
      const zx = num(m, 'ZeroX')
      const zy = num(m, 'ZeroY')
      const fx = num(m, 'FullX')
      const fy = num(m, 'FullY')
      if (zx === null || zy === null || fx === null || fy === null) continue
      out.push({ id: newId(), kind: 'linear', mode, invert: inverted, x0: fx, y0: fy, x1: zx, y1: zy })
    } else if (what === 'Mask/CircularGradient') {
      const t = num(m, 'Top')
      const l = num(m, 'Left')
      const b = num(m, 'Bottom')
      const r = num(m, 'Right')
      if (t === null || l === null || b === null || r === null) continue
      // Lightroom's radial filter changes the outside unless it is flipped ("Invert")
      const outside = bool(m, 'Flipped') !== true
      out.push({
        id: newId(),
        kind: 'radial',
        mode,
        invert: outside !== inverted,
        cx: (l + r) / 2,
        cy: (t + b) / 2,
        rx: Math.abs(r - l) / 2,
        ry: Math.abs(b - t) / 2,
        angle: num(m, 'Angle') ?? 0,
        feather: num(m, 'Feather') ?? 50
      })
    } else if (what === 'Mask/Paint') skipped.add('Brush masks')
    else if (what.startsWith('Mask/Range') || what.includes('Range')) skipped.add('Range masks')
    else if (what) skipped.add('AI masks (Subject, Sky, …)')
  }
  return out
}

function mapMasks(s: Settings, skipped: Set<string>): Mask[] {
  const masks: Mask[] = []
  const sources = ['MaskGroupBasedCorrections', 'GradientBasedCorrections', 'CircularGradientBasedCorrections', 'PaintBasedCorrections']
  for (const key of sources) {
    for (const item of asList(s[key])) {
      const c = asObject(item)
      if (!c || bool(c, 'CorrectionActive') === false) continue
      const components = maskComponents(c, skipped)
      if (key === 'PaintBasedCorrections') skipped.add('Brush masks')
      if (!components.length) continue
      if (LOCAL_SKIPPED.some((k) => (num(c, k) ?? 0) !== 0)) skipped.add('Mask Texture / Clarity / Dehaze / Sharpness')
      masks.push({
        id: newId(),
        name: str(c, 'CorrectionName') ?? `Mask ${masks.length + 1}`,
        visible: true,
        amount: Math.round((num(c, 'CorrectionAmount') ?? 1) * 100),
        components,
        adjust: localAdjust(c)
      })
    }
  }
  return masks
}

/** A Lightroom preset's settings as a Darkroom preset; null when nothing in it maps */
export function fromLightroom(s: Settings, fallbackName: string, fallbackGroup: string | null): LightroomPreset | null {
  const def = defaultParams()
  const p: Partial<EditParams> = {}
  const skipped = new Set<string>()

  const profile = mapProfile(s, skipped)
  const mono = bool(s, 'ConvertToGrayscale') === true || profile?.mono === true
  if (profile) p.profile = { ...def.profile, camera: profile.camera }

  // White balance: Lightroom's relative sliders (JPEG, TIFF) are the same as Darkroom's
  const incT = num(s, 'IncrementalTemperature')
  const incTint = num(s, 'IncrementalTint')
  const wb = str(s, 'WhiteBalance')
  if (incT !== null || incTint !== null) p.whiteBalance = { temperature: incT ?? 0, tint: incTint ?? 0 }
  else if (wb === 'As Shot') p.whiteBalance = { temperature: 0, tint: 0 }
  else if (num(s, 'Temperature') !== null && wb !== 'Auto') skipped.add('White balance in kelvin')
  else if (wb === 'Auto') skipped.add('Auto white balance')

  if (has(s, ['Exposure2012', 'Contrast2012'])) p.tone = { ...def.tone, exposure: num(s, 'Exposure2012') ?? 0, contrast: num(s, 'Contrast2012') ?? 0 }
  if (has(s, ['Highlights2012', 'Shadows2012', 'Whites2012', 'Blacks2012'])) {
    p.light = { highlights: num(s, 'Highlights2012') ?? 0, shadows: num(s, 'Shadows2012') ?? 0, whites: num(s, 'Whites2012') ?? 0, blacks: num(s, 'Blacks2012') ?? 0 }
  }
  if (!p.tone && !p.light && has(s, ['Exposure', 'Brightness', 'FillLight', 'HighlightRecovery'])) skipped.add('Lightroom 3 basic settings (process 2010)')

  // Curves: the point curve, with the parametric curve under it
  const curves = structuredClone(def.curves)
  let curved = false
  const param = parametricCurve(s)
  const point = curvePoints(s.ToneCurvePV2012)
  if (param || (point && !isIdentity(point))) {
    const fp = point ? makeCurve(point) : (x: number): number => x
    const fq = param ? makeCurve(param) : (x: number): number => x
    curves.rgb = param ? thin(Array.from({ length: 11 }, (_, i) => [i / 10, Math.min(1, Math.max(0, fp(fq(i / 10))))] as CurvePoint)) : point!
    curved = true
  }
  for (const [ch, key] of [['red', 'ToneCurvePV2012Red'], ['green', 'ToneCurvePV2012Green'], ['blue', 'ToneCurvePV2012Blue']] as const) {
    const pts = curvePoints(s[key])
    if (pts && !isIdentity(pts)) {
      curves[ch] = pts
      curved = true
    }
  }
  if (curved || point) p.curves = curves

  if (has(s, ['Vibrance', 'Saturation']) || mono) {
    p.color = { vibrance: mono ? 0 : (num(s, 'Vibrance') ?? 0), saturation: mono ? -100 : (num(s, 'Saturation') ?? 0) }
  }
  if (mono && MIX_RANGES.some((r) => (num(s, `GrayMixer${r[0].toUpperCase()}${r.slice(1)}`) ?? 0) !== 0)) skipped.add('B&W mix')

  const cap = (r: string): string => r[0].toUpperCase() + r.slice(1)
  if (!mono && MIX_RANGES.some((r) => has(s, [`HueAdjustment${cap(r)}`, `SaturationAdjustment${cap(r)}`, `LuminanceAdjustment${cap(r)}`]))) {
    p.colorMixer = Object.fromEntries(
      MIX_RANGES.map((r) => [
        r,
        {
          hue: num(s, `HueAdjustment${cap(r)}`) ?? 0,
          saturation: num(s, `SaturationAdjustment${cap(r)}`) ?? 0,
          luminance: num(s, `LuminanceAdjustment${cap(r)}`) ?? 0
        }
      ])
    ) as EditParams['colorMixer']
  }

  const gradeKeys = [
    'SplitToningShadowHue',
    'SplitToningShadowSaturation',
    'SplitToningHighlightHue',
    'SplitToningHighlightSaturation',
    'SplitToningBalance',
    'ColorGradeMidtoneHue',
    'ColorGradeMidtoneSat',
    'ColorGradeShadowLum',
    'ColorGradeMidtoneLum',
    'ColorGradeHighlightLum',
    'ColorGradeGlobalHue',
    'ColorGradeGlobalSat',
    'ColorGradeGlobalLum',
    'ColorGradeBlending'
  ]
  if (has(s, gradeKeys)) {
    const g = (k: string, d = 0): number => num(s, k) ?? d
    p.colorBalance = {
      shadows: { hue: g('SplitToningShadowHue'), amount: g('SplitToningShadowSaturation'), luminance: g('ColorGradeShadowLum') },
      midtones: { hue: g('ColorGradeMidtoneHue'), amount: g('ColorGradeMidtoneSat'), luminance: g('ColorGradeMidtoneLum') },
      highlights: { hue: g('SplitToningHighlightHue'), amount: g('SplitToningHighlightSaturation'), luminance: g('ColorGradeHighlightLum') },
      global: { hue: g('ColorGradeGlobalHue'), amount: g('ColorGradeGlobalSat'), luminance: g('ColorGradeGlobalLum') },
      blending: g('ColorGradeBlending', 50),
      balance: g('SplitToningBalance')
    }
  }

  if (has(s, ['GrainAmount', 'PostCropVignetteAmount'])) {
    p.effects = {
      grain: { amount: num(s, 'GrainAmount') ?? 0, size: num(s, 'GrainSize') ?? def.effects.grain.size, roughness: num(s, 'GrainFrequency') ?? def.effects.grain.roughness },
      vignette: {
        amount: num(s, 'PostCropVignetteAmount') ?? 0,
        midpoint: num(s, 'PostCropVignetteMidpoint') ?? def.effects.vignette.midpoint,
        feather: num(s, 'PostCropVignetteFeather') ?? def.effects.vignette.feather,
        roundness: num(s, 'PostCropVignetteRoundness') ?? def.effects.vignette.roundness
      }
    }
    if ((num(s, 'PostCropVignetteAmount') ?? 0) !== 0 && (num(s, 'PostCropVignetteStyle') ?? 1) !== 1) skipped.add('Vignette style')
  }

  // Color 25 with no luminance smoothing is Lightroom's RAW default, not a choice of the preset
  const nrLum = num(s, 'LuminanceSmoothing') ?? 0
  const nrColor = num(s, 'ColorNoiseReduction')
  if (nrLum > 0 || (nrColor !== null && nrColor !== 0 && nrColor !== 25)) {
    p.detail = {
      luminance: num(s, 'LuminanceSmoothing') ?? 0,
      luminanceDetail: num(s, 'LuminanceNoiseReductionDetail') ?? def.detail.luminanceDetail,
      luminanceContrast: num(s, 'LuminanceNoiseReductionContrast') ?? def.detail.luminanceContrast,
      color: num(s, 'ColorNoiseReduction') ?? 0,
      colorDetail: num(s, 'ColorNoiseReductionDetail') ?? def.detail.colorDetail,
      smoothness: num(s, 'ColorNoiseReductionSmoothness') ?? def.detail.smoothness
    }
  }

  const masks = mapMasks(s, skipped)
  if (masks.length) p.masks = normalizeMasks({ list: masks })

  // What is left out
  for (const [label, keys] of SKIPPED) if (keys.some((k) => (num(s, k) ?? 0) !== 0)) skipped.add(label)
  const sharp = num(s, 'Sharpness')
  if (sharp !== null && sharp !== 0 && sharp !== 40) skipped.add('Sharpening')
  if (bool(s, 'LensProfileEnable') === true) skipped.add('Lens corrections')
  if (bool(s, 'HasCrop') === true) skipped.add('Crop')
  if (asList(s.RetouchAreas).length) skipped.add('Healing')

  // Values are clamped to Darkroom's ranges like any sidecar
  const full = normalizeParams({ ...def, ...p })
  const groups = (Object.keys(p) as EditGroup[]).filter((g) => g in full)
  if (!groups.length) return null
  const params = Object.fromEntries(groups.map((g) => [g, full[g]])) as Partial<EditParams>
  const name = str(s, 'Name') ?? fallbackName
  const group = str(s, 'Group') ?? fallbackGroup
  return { name: name.slice(0, 80), group: group ? group.slice(0, 60) : null, groups, params, skipped: [...skipped].sort() }
}

/** Why a file is not imported, for files that are Lightroom files but not presets */
export function xmpKind(s: Settings): 'preset' | 'profile' {
  return str(s, 'PresetType') === 'Look' || asObject(s.Table_) !== null ? 'profile' : 'preset'
}
