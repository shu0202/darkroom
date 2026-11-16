import { defaultParams, sameParams, type EditGroup, type EditParams } from '../../../shared/edits'

// History labels for each group and each value in it, in panel order
const NAMES: Record<EditGroup, { name: string; keys: Record<string, string> }> = {
  masks: { name: 'Masks', keys: { list: 'Masks' } },
  negative: {
    name: 'Negative',
    keys: {
      type: 'Film Type',
      base: 'Film Base',
      levels: 'Levels',
      blackClip: 'Black Clip',
      whiteClip: 'White Clip',
      border: 'Ignore Border',
      profile: 'Tone Profile',
      shadows: 'Shadow Color',
      highlights: 'Highlight Color',
      roll: 'Roll Sync'
    }
  },
  profile: { name: 'Profile', keys: { camera: 'Camera Profile', lut: 'LUT', lutAmount: 'LUT Amount' } },
  geometry: {
    name: 'Crop & Rotate',
    keys: { rotate: 'Rotate', flipH: 'Flip Horizontal', flipV: 'Flip Vertical', straighten: 'Straighten', vertical: 'Vertical', horizontal: 'Horizontal', crop: 'Crop', aspect: 'Aspect Ratio' }
  },
  whiteBalance: { name: 'White Balance', keys: { temperature: 'Temperature', tint: 'Tint' } },
  tone: { name: 'Tone', keys: { exposure: 'Exposure', contrast: 'Contrast', brightness: 'Brightness' } },
  curves: { name: 'Curves', keys: { rgb: 'RGB Curve', red: 'Red Curve', green: 'Green Curve', blue: 'Blue Curve' } },
  color: { name: 'Color', keys: { vibrance: 'Vibrance', saturation: 'Saturation' } },
  light: { name: 'Light', keys: { highlights: 'Highlights', shadows: 'Shadows', whites: 'Whites', blacks: 'Blacks' } },
  colorMixer: {
    name: 'Color Mixer',
    keys: {
      red: 'Red Mix',
      orange: 'Orange Mix',
      yellow: 'Yellow Mix',
      green: 'Green Mix',
      aqua: 'Aqua Mix',
      blue: 'Blue Mix',
      purple: 'Purple Mix',
      magenta: 'Magenta Mix'
    }
  },
  pointColor: { name: 'Point Color', keys: { points: 'Point Color' } },
  effects: { name: 'Effects', keys: { grain: 'Grain', vignette: 'Vignette' } },
  detail: {
    name: 'Noise Reduction',
    keys: {
      luminance: 'Luminance Noise',
      luminanceDetail: 'Luminance Detail',
      luminanceContrast: 'Luminance Contrast',
      color: 'Color Noise',
      colorDetail: 'Color Detail',
      smoothness: 'Color Smoothness'
    }
  },
  colorBalance: {
    name: 'Color Grading',
    keys: {
      shadows: 'Shadows Grading',
      midtones: 'Midtones Grading',
      highlights: 'Highlights Grading',
      global: 'Global Grading',
      blending: 'Grading Blending',
      balance: 'Grading Balance'
    }
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** A short history label for the change from `a` to `b`, for example "Exposure" or "Reset Tone". */
export function describeChange(a: EditParams, b: EditParams): string {
  const def = defaultParams()
  const groups = (Object.keys(NAMES) as EditGroup[]).filter((g) => !same(a[g], b[g]))
  if (groups.length === 1) {
    const g = groups[0]
    const from = a[g] as Record<string, unknown>
    const to = b[g] as Record<string, unknown>
    const back = def[g] as Record<string, unknown>
    const keys = Object.keys(to).filter((k) => !same(from[k], to[k]))
    if (keys.length === 1) {
      const name = NAMES[g].keys[keys[0]] ?? NAMES[g].name
      return same(to[keys[0]], back[keys[0]]) ? `Reset ${name}` : name
    }
    if (!sameParams(b, def)) return same(to, back) ? `Reset ${NAMES[g].name}` : NAMES[g].name
  }
  // Changes across groups only come from Reset all or snapshots, which pass their own label
  return sameParams(b, def) ? 'Reset All' : 'Edit'
}
