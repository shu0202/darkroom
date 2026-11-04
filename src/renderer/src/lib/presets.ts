import { useCallback, useEffect, useState } from 'react'
import {
  GRADE_RANGES,
  MAX_CURVE_POINTS,
  normalizeParams,
  type ColorGrading,
  type ColorWheel,
  type CurveChannel,
  type CurvePoint,
  type Curves,
  type EditGroup,
  type EditParams
} from '../../../shared/edits'
import { applyPreset, type Preset } from '../../../shared/presets'
import { makeCurve } from './curves'

/** The presets folder as a list; `refresh` reads it again after a change. */
export function usePresets(): { presets: Preset[]; refresh(): Promise<void>; error: string | null } {
  const [presets, setPresets] = useState<Preset[]>([])
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    try {
      setPresets(await window.api.listPresets())
      setError(null)
    } catch (err) {
      setError(errorText(err))
    }
  }, [])
  useEffect(() => void refresh(), [refresh])
  return { presets, refresh, error }
}

/** An IPC error without Electron's "Error invoking remote method" prefix */
export const errorText = (err: unknown): string =>
  err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)

/**
 * The photo's edits with a preset applied at `amount` (0 = the photo as it was, 1 = the preset,
 * up to 2 = twice the change), like Lightroom's preset Amount slider. Every value in the preset's
 * groups moves from the photo's value toward the preset's; values are clamped to their ranges.
 */
export function applyPresetAmount(base: EditParams, preset: Pick<Preset, 'params'>, amount: number): EditParams {
  if (amount === 1) return applyPreset(base, preset)
  const out: EditParams = { ...base }
  for (const [group, target] of Object.entries(preset.params) as [EditGroup, unknown][]) {
    ;(out as unknown as Record<string, unknown>)[group] = mixGroup(group, base[group], target, amount)
  }
  return normalizeParams(out)
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

function mixGroup(group: EditGroup, base: unknown, target: unknown, t: number): unknown {
  if (t === 0) return base
  switch (group) {
    // Crop and rotation cannot be "half applied"
    case 'geometry':
      return target
    case 'curves': {
      const b = base as Curves
      const p = target as Curves
      return Object.fromEntries((Object.keys(p) as CurveChannel[]).map((ch) => [ch, mixCurve(b[ch], p[ch], t)]))
    }
    case 'pointColor': {
      const b = (base as EditParams['pointColor']).points
      const p = (target as EditParams['pointColor']).points
      // Same colors: blend each value. Other colors: the preset's colors, with their changes scaled
      if (b.length === p.length) return { points: p.map((pt, i) => mixValue(b[i], pt, t)) }
      return { points: p.map((pt) => ({ ...pt, hue: pt.hue * t, saturation: pt.saturation * t, luminance: pt.luminance * t })) }
    }
    case 'colorBalance': {
      const b = base as ColorGrading
      const p = target as ColorGrading
      const out = mixValue(b, p, t) as ColorGrading
      for (const r of GRADE_RANGES) out[r] = { ...out[r], hue: mixHue(b[r], p[r], t) }
      return out
    }
    default:
      return mixValue(base, target, t)
  }
}

/** Numbers move from base to target; anything else takes the target's value */
function mixValue(base: unknown, target: unknown, t: number): unknown {
  if (typeof base === 'number' && typeof target === 'number') return lerp(base, target, t)
  if (Array.isArray(base) && Array.isArray(target) && base.length === target.length) return target.map((v, i) => mixValue(base[i], v, t))
  if (base && target && typeof base === 'object' && typeof target === 'object' && !Array.isArray(target)) {
    const b = base as Record<string, unknown>
    return Object.fromEntries(Object.entries(target).map(([k, v]) => [k, k in b ? mixValue(b[k], v, t) : v]))
  }
  return target
}

/** A wheel's hue takes the short way round the circle; a wheel with no tint takes the other's hue */
function mixHue(base: ColorWheel, target: ColorWheel, t: number): number {
  if (base.amount === 0) return target.hue
  if (target.amount === 0) return base.hue
  const d = ((((target.hue - base.hue) % 360) + 540) % 360) - 180
  return (((base.hue + d * t) % 360) + 360) % 360
}

/** Blends two curves along their shape: both are read at the points of either, then mixed */
function mixCurve(base: CurvePoint[], target: CurvePoint[], t: number): CurvePoint[] {
  const fb = makeCurve(base)
  const ft = makeCurve(target)
  let xs = [...new Set([...base, ...target].map((p) => p[0]))].sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i - 1] >= 0.005)
  if (xs.length > MAX_CURVE_POINTS) xs = Array.from({ length: MAX_CURVE_POINTS }, (_, i) => i / (MAX_CURVE_POINTS - 1))
  return xs.map((x) => [x, Math.min(1, Math.max(0, lerp(fb(x), ft(x), t)))])
}
