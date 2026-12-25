import { defaultParams, denoiseOn, MAX_POINT_COLORS, MIX_RANGES, type ColorWheel, type Detail, type EditParams } from '../../../../shared/edits'
import { curvesLut, LUT_SIZE, makeCurve } from '../curves'
import { getLut } from '../luts'
import { getCameraProfile } from '../cameraProfiles'
import type { Cube } from '../../../../shared/cube'
import type { CameraProfileData } from '../../../../shared/dcp'
import { dcpName } from '../../../../shared/edits'
import { isConverting, negativeSetup, profileTable, PROFILE_TABLE as NEG_TABLE, type ScanImage } from '../../../../shared/negative'
import { apply, mul, rawColorMatrix, type Mat3, type RawColor } from '../../../../shared/rawColor'
import { dcpSetup, hueSatTexture, matchExposure, PROPHOTO_TO_SRGB } from './dcpColor'
import { brushCanvas, brushKey, brushSize } from './brush'
import { maskActive, MAX_COMPONENTS, type Mask } from '../../../../shared/masks'
import { hueOffset, pointRef, toGl, whiteBalanceMatrix } from './color'
import { frameSize, outputSize, warpMatrix } from './geometry'
import type { EditSource } from './source'

/**
 * WebGL2 edit pipeline. The source is sampled as sRGB (the GPU decodes it to linear light),
 * every pass works in linear light on float textures, and the last pass encodes to sRGB.
 *
 *   source ─► negative ─► develop ─► denoise ─► tone ─► curves ─► color ─► look ─► output ─► canvas
 *   negative: film negative / slide conversion (off unless the photo is a scan; src/shared/negative.ts)
 *   develop: white balance, exposure; RAW: camera matrix, highlight shoulder, profile tone curve
 *   denoise: classic noise reduction (luminance, color) from wavelet levels made just before this
 *            pass (see denoiseLayer()); off while both sliders are 0
 *   masks: before tone, one pass per mask with local adjustments (see applyMasks())
 *   tone: contrast, brightness, whites / blacks; highlights / shadows on an edge-aware base layer
 *         (fast guided filter of log luminance, made just before this pass: see baseLayer())
 *   curves · color: vibrance, saturation, color mixer, color balance · look: 3D LUT
 *   output: crop and geometry, vignette, grain, sRGB encoding
 *
 * New tools (masks, denoise, …) are new passes in PASSES.
 */

type Uniform =
  | { kind: '1f'; value: number }
  | { kind: '2f'; value: [number, number] }
  | { kind: '3f'; value: [number, number, number] }
  | { kind: '4f'; value: [number, number, number, number] }
  | { kind: '1fv'; value: number[] }
  | { kind: '3fv'; value: number[] }
  | { kind: 'mat3'; value: Float32Array }
  /**
   * A 1D RGBA lookup table, uploaded as a texture. `key` identifies the content:
   * the table is only rebuilt and uploaded when the key changes.
   */
  | { kind: 'table'; key: string; size: number; build(): Float32Array }
  /** A 3D LUT (imported .cube), uploaded as a 3D texture once per `key`; null = none */
  | { kind: 'lut3d'; key: string; cube: Cube | null }
  /** Any RGB 3D table (a camera profile's hue / saturation map), uploaded once per `key`; key 'none' = empty */
  | { kind: 'volume'; key: string; build(): Volume }
  /** A texture made earlier in the same render (the edge-aware base layer) */
  | { kind: 'runtime'; name: 'base' | 'denoise' }

interface Volume {
  width: number
  height: number
  depth: number
  /** RGB float, x fastest */
  data: Float32Array
}

/** A loaded camera profile for the photo, and a key for its GPU tables */
interface LoadedDcp {
  key: string
  data: CameraProfileData
}

/** What a pass may need besides the parameters */
interface RenderContext {
  /** Source size in pixels */
  width: number
  height: number
  /** Ignore the crop (the crop tool shows the whole frame) */
  fullFrame: boolean
  /** Size of the rendered result in pixels */
  outWidth: number
  outHeight: number
  preview: RangePreview | null
  /** RAW only: base exposure in EV, and the camera's matrix and white balance (null for images) */
  baseline: number
  raw: RawColor | null
  /** RAW only: "Make Model", to find its camera profiles */
  camera: string
  /** Base exposure for a camera profile with its own tone curve (matched to the camera's JPEG) */
  matchedExposure(profile: LoadedDcp): number
  /** True when the noise reduction texture was made for this render */
  denoised: boolean
}

/** Entries of a DCP tone curve table: the curve is on linear values, so it needs fine steps near black */
const DCP_CURVE_TABLE = 4096

/** The photo's DCP camera profile, when one is chosen and installed for its camera */
function dcpOf(p: EditParams, camera: string): LoadedDcp | null {
  const name = dcpName(p.profile.camera)
  const data = name ? getCameraProfile(camera, name) : null
  return data && name ? { key: `${camera}|${name}`, data } : null
}

/** A DCP tone curve as a function (straight line between the profile's many points) */
function dcpToneCurve(points: number[] | null): (x: number) => number {
  if (!points) return (x) => x
  return (x) => {
    if (x <= points[0]) return points[1]
    for (let i = 2; i < points.length; i += 2) {
      if (x <= points[i]) {
        const t = (x - points[i - 2]) / (points[i] - points[i - 2] || 1)
        return points[i - 1] + t * (points[i + 1] - points[i - 1])
      }
    }
    return points[points.length - 1]
  }
}

/**
 * Base tone curves of the camera profiles, on luminance in perceptual (gamma 2.2) units. Mid grey
 * (0.46) stays where it is, so the base exposure still matches the camera's brightness.
 */
const PROFILE_CURVES: Record<'color' | 'neutral', { points: [number, number][]; saturation: number }> = {
  color: { points: [[0, 0], [0.1, 0.075], [0.25, 0.215], [0.46, 0.46], [0.7, 0.74], [0.88, 0.915], [1, 1]], saturation: 1.08 },
  neutral: { points: [[0, 0], [0.1, 0.09], [0.25, 0.24], [0.46, 0.46], [0.7, 0.715], [1, 1]], saturation: 1 }
}
const PROFILE_TABLE = 256

/** Range preview (⌥-drag): grey photo except the pixels one mixer range or one point color changes */
export type RangePreview = { kind: 'mixer'; index: number } | { kind: 'point'; index: number }

interface PassDef {
  name: string
  frag: string
  uniforms(p: EditParams, ctx: RenderContext): Record<string, Uniform>
}

/** Read the photo's color as it enters `pass`, at a source point (0–1, origin top left) */
export interface SampleRequest {
  pass: string
  u: number
  v: number
}

export interface RenderOptions {
  /** Also read a color as it enters a pass (for the Point Color eyedropper); see sample() */
  sampleBefore?: SampleRequest
  /** Also return the histogram of the image as it leaves this pass */
  histogramAfter?: string
  /** Ignore the crop, so the crop tool can show the whole frame */
  fullFrame?: boolean
  /** Show which pixels a mixer range or point color changes */
  preview?: RangePreview | null
  /** A mask to show as a red overlay (its id), like Lightroom's Show Overlay */
  maskOverlay?: string | null
}

const VERT = `#version 300 es
out vec2 vUv;
void main() {
  // One triangle that covers the screen
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const HEAD = `#version 300 es
precision highp float;
uniform sampler2D uInput;
in vec2 vUv;
out vec4 outColor;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
`

const f = (value: number): Uniform => ({ kind: '1f', value })

/** Point Color uniforms; arrays are padded to their fixed shader size */
function pointUniforms(p: EditParams): Record<string, Uniform> {
  const pts = p.pointColor.points
  const pad = (values: number[], per: number): number[] => [...values, ...new Array(MAX_POINT_COLORS * per - values.length).fill(0)]
  return {
    uPointCount: f(pts.length),
    uPointRef: { kind: '3fv', value: pad(pts.flatMap((pt) => pointRef(pt.color)), 3) },
    uPointShift: { kind: '3fv', value: pad(pts.flatMap((pt) => [pt.hue / 100, pt.saturation / 100, pt.luminance / 100]), 3) },
    uPointRange: { kind: '1fv', value: pad(pts.map((pt) => pt.range / 100), 1) }
  }
}
const v3 = (value: [number, number, number]): Uniform => ({ kind: '3f', value })

/** Color balance offsets are added in a perceptual (gamma 2.2) space */
const WHEEL_STRENGTH = 0.12
/** Largest luminance offset of a color grading range, in perceptual (gamma) units */
const WHEEL_LUMINANCE = 0.15

/** Tint plus luminance of a color grading wheel, as one offset in gamma space */
const wheel = (w: ColorWheel): Uniform => {
  const [r, g, b] = hueOffset(w.hue)
  const k = (w.amount / 100) * WHEEL_STRENGTH
  const l = (w.luminance / 100) * WHEEL_LUMINANCE
  return v3([r * k + l, g * k + l, b * k + l])
}

/** Long edge of the base layer grid: the same for proxy, thumbnails and export, so they match */
const BASE_EDGE = 512
/** Guided filter window radius, as a fraction of the long edge (the size of the "areas" that Highlights / Shadows treat as one) */
const BASE_RADIUS = 0.03
/** Guided filter edge threshold, in log2 units squared: brightness steps much larger than √eps stops (≈ 0.4) stay edges */
const BASE_EPS = 0.4

/** Small grid: log2 luminance and its square, averaged over the footprint of each small pixel (4 × 4 bilinear taps) */
const BASE_DOWN = `${HEAD}
uniform vec2 uFootprint;
void main() {
  vec2 sum = vec2(0.0);
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++) {
      vec2 at = vUv + (vec2(float(i), float(j)) - 1.5) / 4.0 * uFootprint;
      float l = log2(max(dot(max(texture(uInput, at).rgb, 0.0), LUMA), 1e-5));
      sum += vec2(l, l * l);
    }
  outColor = vec4(sum / 16.0, 0.0, 1.0);
}`

/** The source at a small size (box average of 4 × 4 bilinear taps), for the negative tools */
const ANALYSIS_DOWN = `${HEAD}
uniform vec2 uFootprint;
void main() {
  vec3 sum = vec3(0.0);
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++) sum += max(texture(uInput, vUv + (vec2(float(i), float(j)) - 1.5) / 4.0 * uFootprint).rgb, 0.0);
  outColor = vec4(sum / 16.0, 1.0);
}`

/** One direction of a box blur (all channels); the radius is in grid pixels */
const BASE_BOX = `${HEAD}
uniform vec2 uStep;
uniform int uRadius;
void main() {
  vec4 sum = vec4(0.0);
  for (int i = -64; i <= 64; i++) {
    if (i < -uRadius || i > uRadius) continue;
    sum += texture(uInput, vUv + float(i) * uStep);
  }
  outColor = sum / float(2 * uRadius + 1);
}`

/** Guided filter coefficients from the window means of I and I² */
const BASE_COEF = `${HEAD}
uniform float uEps;
void main() {
  vec2 m = texture(uInput, vUv).rg;
  float variance = max(m.y - m.x * m.x, 0.0);
  float a = variance / (variance + uEps);
  outColor = vec4(a, m.x * (1.0 - a), 0.0, 1.0);
}`

/**
 * Noise reduction: edge-avoiding à-trous wavelets (Hanika et al. 2011) with soft thresholds, in a
 * noise-stabilized opponent space: √ of linear RGB (shot noise gets about the same strength in
 * shadows and highlights), then an orthonormal luma / chroma split (Y, C1, C2), so the noise has
 * the same size in each channel. The noise level is measured on the photo itself (see
 * measureNoise()), so the proxy, thumbnails and the full-size export get thresholds that fit
 * their own noise.
 */
const NR_LEVELS = 5
/** Standard deviation of each à-trous (B3 spline) detail level for unit white noise (Starck & Murtagh) */
const NR_GAIN = [0.89, 0.201, 0.086, 0.042, 0.021]
/** Chroma noise is not white (demosaicing and JPEG make blotches), so the coarse levels get more */
const NR_GAIN_CHROMA = [0.89, 0.3, 0.18, 0.12, 0.08]
/** Edge stop: neighbours that differ by more than about this many noise sigmas are not averaged */
const NR_RANGE = 2.5
/** Smallest noise sigma used (√ units), so a clean photo does not divide by 0 */
const NR_MIN_SIGMA = 0.002
/** Side of the centre patch the noise level is measured on */
const NR_PATCH = 320

/** Linear RGB → stabilized opponent space (Y, C1, C2) */
const NR_SPLIT = `${HEAD}
void main() {
  vec3 c = texture(uInput, vUv).rgb;
  vec3 s = sign(c) * sqrt(abs(c));
  outColor = vec4(dot(s, vec3(0.57735027)), (s.r - s.b) * 0.70710678, (s.r - 2.0 * s.g + s.b) * 0.40824829, 1.0);
}`

/** One à-trous level: 5 × 5 B3 spline taps, uStep apart, that stop at luma (and with Color Detail, chroma) edges */
const NR_SMOOTH = `${HEAD}
uniform vec2 uStep;
uniform vec2 uRange; // 1 / (2 σr²) for luma differences, and for chroma differences (0 = luma only)
const float B3[5] = float[5](0.0625, 0.25, 0.375, 0.25, 0.0625);
void main() {
  vec3 mid = texture(uInput, vUv).rgb;
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int j = 0; j < 5; j++)
    for (int i = 0; i < 5; i++) {
      vec3 q = texture(uInput, vUv + vec2(float(i - 2), float(j - 2)) * uStep).rgb;
      vec3 d = q - mid;
      float w = B3[i] * B3[j] * exp(-d.x * d.x * uRange.x - dot(d.yz, d.yz) * uRange.y);
      sum += q * w;
      total += w;
    }
  outColor = vec4(sum / total, 1.0);
}`

/** Removes what the soft threshold takes away from one level: acc − (detail − shrunk detail) */
const NR_SHRINK = `${HEAD}
uniform sampler2D uFine;
uniform sampler2D uCoarse;
uniform vec3 uThreshold;
void main() {
  vec3 d = texture(uFine, vUv).rgb - texture(uCoarse, vUv).rgb;
  vec3 kept = sign(d) * max(abs(d) - uThreshold, 0.0);
  outColor = vec4(texture(uInput, vUv).rgb - (d - kept), 1.0);
}`

/** Per-level thresholds (√ units) for Y, C1, C2 from the sliders and the measured noise sigmas */
function denoiseThresholds(d: Detail, sigma: [number, number, number]): [number, number, number][] {
  const kY = 3 * (d.luminance / 100)
  const kC = 4 * (d.color / 100)
  // Detail lowers the fine-level thresholds (keeps texture); Contrast lowers the coarse ones
  const fine = (detail: number, level: number): number => (level === 0 ? 1.6 - 1.2 * detail : 1.3 - 0.6 * detail)
  const sC = (sigma[1] + sigma[2]) / 2
  return Array.from({ length: NR_LEVELS }, (_, i) => {
    const wY = i < 2 ? fine(d.luminanceDetail / 100, i) : 1 - 0.7 * (d.luminanceContrast / 100)
    const wC = i < 2 ? fine(d.colorDetail / 100, i) : 0.3 + 1.4 * (d.smoothness / 100)
    const tC = kC * sC * NR_GAIN_CHROMA[i] * wC
    return [kY * sigma[0] * NR_GAIN[i] * wY, tC, tC]
  })
}

/** Measured sigma (√ units) for one 8-bit step of noise around mid grey (tested on synthetic noise at 60, 128 and 200) */
const NR_SIGMA_PER_STEP = { luma: 0.007, chroma: 0.0039 }

/**
 * Auto noise reduction: Luminance and Color from the noise sigma measured on a full-size patch
 * (noiseSigma()). In 8-bit steps of noise: below 1.5 (luma) or 0.8 (chroma) the photo is clean and
 * gets 0; Luminance reaches 60 at 12 steps, Color starts at about 15 and reaches 60 at 8 steps;
 * both stop at 70. Rounded to 5. Calibrate on real photos (phase 5).
 */
export function autoDenoise(sigma: [number, number, number]): Pick<Detail, 'luminance' | 'color'> {
  const luma = sigma[0] / NR_SIGMA_PER_STEP.luma
  const chroma = (sigma[1] + sigma[2]) / 2 / NR_SIGMA_PER_STEP.chroma
  const round5 = (v: number): number => Math.round(Math.min(70, Math.max(0, v)) / 5) * 5
  return {
    luminance: luma < 1.5 ? 0 : round5(((luma - 1.5) / 10.5) * 60),
    color: chroma < 0.8 ? 0 : round5(10 + chroma * 6)
  }
}

/**
 * One mask: its value from the components (in order: add = the larger, subtract = cut out), then
 * local white balance, exposure, contrast, highlights / shadows / whites / blacks (the global
 * formulas, per pixel) and saturation, mixed in by the mask value. Positions are in source pixels.
 */
const MASK_FRAG = `${HEAD}
uniform int uCount;
uniform float uKind[${MAX_COMPONENTS}];  // 0 linear, 1 radial, 2 brush, 3 subject
uniform vec4 uA[${MAX_COMPONENTS}];      // linear: x0 y0 x1 y1 · radial: cx cy rx ry · brush: texture unit
uniform vec4 uB[${MAX_COMPONENTS}];      // radial: angle, feather; all: mode (+1 add, −1 subtract), invert
uniform sampler2D uBrush0;
uniform sampler2D uBrush1;
uniform sampler2D uBrush2;
uniform sampler2D uBrush3;
uniform sampler2D uSubject; // grey: the photo's subject
uniform vec2 uSize;
uniform mat3 uWhite;
uniform float uGain;
uniform float uContrast;
uniform vec4 uLight;     // highlights, shadows, whites, blacks; −1 … +1
uniform float uSaturation;
uniform float uOverlay;
float brushAt(float unit) {
  if (unit < 0.5) return texture(uBrush0, vUv).a;
  if (unit < 1.5) return texture(uBrush1, vUv).a;
  if (unit < 2.5) return texture(uBrush2, vUv).a;
  return texture(uBrush3, vUv).a;
}
void main() {
  vec3 c = texture(uInput, vUv).rgb;
  vec2 p = vec2(vUv.x, 1.0 - vUv.y) * uSize;
  float m = 0.0;
  for (int i = 0; i < ${MAX_COMPONENTS}; i++) {
    if (i >= uCount) break;
    vec4 a = uA[i];
    vec4 b = uB[i];
    float v;
    if (uKind[i] < 0.5) {
      vec2 d = a.zw - a.xy;
      float t = dot(p - a.xy, d) / max(dot(d, d), 1e-6);
      v = 1.0 - smoothstep(0.0, 1.0, t);
    } else if (uKind[i] < 1.5) {
      vec2 q = p - a.xy;
      float cs = cos(-b.x);
      float sn = sin(-b.x);
      q = vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y) / a.zw;
      v = 1.0 - smoothstep(1.0 - max(b.y, 0.001), 1.0, length(q));
    } else if (uKind[i] < 2.5) {
      v = brushAt(a.x);
    } else {
      v = texture(uSubject, vUv).r;
    }
    if (b.w > 0.5) v = 1.0 - v;
    m = b.z > 0.0 ? max(m, v) : m * (1.0 - v);
  }
  // Local adjustments, the same formulas as the global sliders
  vec3 a = max(uWhite * c * uGain, 0.0);
  float y = max(dot(a, LUMA), 1e-6);
  float e = pow(0.18 * pow(y / 0.18, uContrast), 1.0 / 2.2);
  if (e < 1.0) e += 0.9 * (uLight.y * e * (1.0 - e) * (1.0 - e) + uLight.x * e * e * (1.0 - e));
  float black = -0.1 * uLight.w;
  float white = 1.0 - 0.15 * uLight.z;
  e = max((e - black) / (white - black), 0.0);
  a *= pow(e, 2.2) / y;
  a = max(mix(vec3(dot(a, LUMA)), a, uSaturation), 0.0);
  vec3 o = mix(c, a, clamp(m, 0.0, 1.0));
  // Show Overlay: red where the mask is
  if (uOverlay > 0.5) o = mix(o, vec3(0.75, 0.02, 0.02), 0.55 * clamp(m, 0.0, 1.0));
  outColor = vec4(o, 1.0);
}`

export const PASSES: PassDef[] = [
  {
    name: 'negative',
    frag: `${HEAD}
uniform float uMode;       // 0 = off, 1 = color negative, 2 = B&W negative, 3 = slide
uniform vec3 uBase;        // clear film colour (linear, as in the file)
uniform vec3 uLo;          // per channel: s at the black point
uniform vec3 uHi;          // per channel: s at the white point
uniform float uRange;      // scene range in log10 units
uniform vec3 uShadows;     // shadow colour: shift of x, strongest at black
uniform vec3 uHighlights;  // highlight colour: shift of x, strongest at white
uniform float uSat;
uniform float uCurveOn;
uniform sampler2D uCurve;  // tone profile, gamma 2.2 space
const float CURVE_SIZE = ${NEG_TABLE}.0;
const float LN10 = 2.302585093;
float curve(float y) {
  if (y > 1.0) return y; // above white: kept for Highlights / Whites
  float p = pow(y, 1.0 / 2.2);
  return pow(max(texture(uCurve, vec2(p * (CURVE_SIZE - 1.0) / CURVE_SIZE + 0.5 / CURVE_SIZE, 0.5)).r, 0.0), 2.2);
}
void main() {
  vec3 c = texture(uInput, vUv).rgb;
  if (uMode < 0.5) {
    outColor = vec4(c, 1.0);
    return;
  }
  // s: density above the clear film (negative), or log transmission (slide)
  vec3 v = max(c, 1e-6);
  vec3 s = uMode > 2.5 ? log(v) / LN10 : log(uBase / v) / LN10;
  vec3 x = (s - uLo) / (uHi - uLo);
  if (uMode > 1.5 && uMode < 2.5) x = vec3((x.r + x.g + x.b) / 3.0);
  x = clamp(x, -0.2, 1.2);
  vec3 lo = max(1.0 - x, 0.0);
  vec3 hi = max(x, 0.0);
  x += uShadows * lo * lo + uHighlights * hi * hi;
  float k = pow(10.0, -uRange);
  vec3 y = max((pow(vec3(10.0), uRange * (x - 1.0)) - k) / (1.0 - k), 0.0);
  if (uCurveOn > 0.5) y = vec3(curve(y.r), curve(y.g), curve(y.b));
  float l = dot(y, LUMA);
  outColor = vec4(max(l + (y - l) * uSat, 0.0), 1.0);
}`,
    uniforms: (p) => {
      const n = negativeSetup(p.negative)
      const curveOn = n.mode !== 0 && p.negative.profile !== 'linear'
      return {
        uMode: f(n.mode),
        uBase: v3(n.base),
        uLo: v3(n.lo),
        uHi: v3(n.hi),
        uRange: f(n.range),
        uShadows: v3(n.shadows),
        uHighlights: v3(n.highlights),
        uSat: f(n.saturation),
        uCurveOn: f(curveOn ? 1 : 0),
        uCurve: {
          kind: 'table',
          key: curveOn ? p.negative.profile : 'none',
          size: NEG_TABLE,
          build: () => {
            const table = profileTable(curveOn ? p.negative.profile : 'linear')
            const out = new Float32Array(NEG_TABLE * 4)
            for (let i = 0; i < NEG_TABLE; i++) out[i * 4] = table[i]
            return out
          }
        }
      }
    }
  },
  {
    name: 'develop',
    frag: `${HEAD}
precision highp sampler3D;
uniform mat3 uWhite;      // images: white balance; RAW: white balance in camera space × the camera's matrix (DCP: to ProPhoto)
uniform float uGain;
uniform float uProfile;   // 1 = built-in camera profile: highlight shoulder and base tone curve (on sRGB)
uniform float uProfileSat;
uniform sampler2D uProfileCurve;
uniform float uDcp;       // 1 = DCP camera profile: hue / saturation map, look table and tone curve in ProPhoto
uniform sampler3D uHueSat;
uniform vec4 uHueSatDims; // hues, saturations, values, 1 = value axis sRGB-encoded
uniform sampler3D uLook;
uniform vec4 uLookDims;
uniform float uDcpCurveOn;
uniform sampler2D uDcpCurve;
uniform mat3 uFromProPhoto;
const float KNEE = 0.8;
const float CURVE_SIZE = ${PROFILE_TABLE}.0;
const float DCP_CURVE_SIZE = ${DCP_CURVE_TABLE}.0;
float enc(float v) { return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1.0 / 2.4) - 0.055; }
float dec(float v) { return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4); }
// A DNG hue / saturation / value table (DNG spec: HueSatMap, LookTable), with hue in 0–6
vec3 hueSat(vec3 c, sampler3D table, vec4 dims) {
  float v = max(c.r, max(c.g, c.b));
  float gap = v - min(c.r, min(c.g, c.b));
  float h = 0.0;
  float s = 0.0;
  if (gap > 1e-8) {
    if (c.r == v) h = mod((c.g - c.b) / gap, 6.0);
    else if (c.g == v) h = 2.0 + (c.b - c.r) / gap;
    else h = 4.0 + (c.r - c.g) / gap;
    s = gap / v;
  }
  float vi = dims.w > 0.5 ? enc(clamp(v, 0.0, 1.0)) : clamp(v, 0.0, 1.0);
  vec3 at = vec3((s * (dims.y - 1.0) + 0.5) / dims.y, (h / 6.0 * dims.x + 0.5) / (dims.x + 1.0), dims.z > 1.0 ? (vi * (dims.z - 1.0) + 0.5) / dims.z : 0.5);
  vec3 m = texture(table, at).rgb; // hue shift (degrees), saturation scale, value scale
  h = mod(h + m.x * 6.0 / 360.0, 6.0);
  s = clamp(s * m.y, 0.0, 1.0);
  v = dims.w > 0.5 ? dec(clamp(vi * m.z, 0.0, 1.0)) : v * m.z;
  vec3 k = clamp(abs(mod(h + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return v * mix(vec3(1.0), k, s);
}
float dcpCurve(float x) { return texture(uDcpCurve, vec2(clamp(x, 0.0, 1.0) * (DCP_CURVE_SIZE - 1.0) / DCP_CURVE_SIZE + 0.5 / DCP_CURVE_SIZE, 0.5)).r; }
void main() {
  vec3 c = uWhite * texture(uInput, vUv).rgb * uGain;
  if (uDcp > 0.5) {
    c = max(c, 0.0);
    if (uHueSatDims.x > 0.0) c = hueSat(c, uHueSat, uHueSatDims);
    if (uLookDims.x > 0.0) c = hueSat(c, uLook, uLookDims);
    if (uDcpCurveOn > 0.5) {
      // Adobe's RGB tone method: the curve on the largest and smallest channel, the middle one in
      // proportion, so hues stay where they are
      c = clamp(c, 0.0, 1.0);
      float hi = max(c.r, max(c.g, c.b));
      float lo = min(c.r, min(c.g, c.b));
      float fh = dcpCurve(hi);
      float fl = dcpCurve(lo);
      c = hi > lo ? fl + (fh - fl) * (c - lo) / (hi - lo) : vec3(fh);
    }
    c = uFromProPhoto * c;
  }
  if (uProfile > 0.5) {
    // Shoulder: unchanged below the knee; above it, approaches 1 with the same slope at the knee
    vec3 over = max(c - KNEE, 0.0) / (1.0 - KNEE);
    c = mix(c, KNEE + (1.0 - KNEE) * (1.0 - exp(-over)), step(KNEE, c));
    // Tone curve on luminance (all channels scaled together, so hues stay), then a little saturation
    float y = max(dot(c, LUMA), 1e-6);
    float p = pow(clamp(y, 0.0, 1.0), 1.0 / 2.2);
    float q = texture(uProfileCurve, vec2(p * (CURVE_SIZE - 1.0) / CURVE_SIZE + 0.5 / CURVE_SIZE, 0.5)).r;
    float y2 = pow(max(q, 0.0), 2.2);
    c *= y2 / y;
    c = mix(vec3(y2), c, uProfileSat);
  }
  outColor = vec4(c, 1.0);
}`,
    uniforms: (p, ctx) => {
      const wb = p.whiteBalance
      // A converted negative is already a finished positive: no camera matrix, profile or base
      // exposure (they are made for a scene, not for film); white balance works on the positive
      const negative = isConverting(p.negative)
      const raw = negative ? null : ctx.raw
      const dcpProfile = raw && ctx.camera ? dcpOf(p, ctx.camera) : null
      const dcp = dcpProfile && raw ? dcpSetup(dcpProfile.data, raw, wb.temperature, wb.tint) : null
      // A DCP without a tone curve (Adobe Standard) gets the built-in Color curve, as Adobe adds its own default curve
      const builtIn =
        raw && (dcp ? !dcpProfile!.data.toneCurve : p.profile.camera !== 'linear')
          ? PROFILE_CURVES[dcp ? 'color' : p.profile.camera === 'neutral' ? 'neutral' : 'color']
          : null
      const builtInName = builtIn === PROFILE_CURVES.neutral ? 'neutral' : 'color'
      // The profile's own tone curve brightens by itself, so its exposure is matched to the camera's JPEG again
      const base = negative ? 0 : dcp && dcpProfile!.data.toneCurve ? ctx.matchedExposure(dcpProfile!) : ctx.baseline
      const hs = dcpProfile?.data.hueSatMap1 ?? null
      const look = dcpProfile?.data.lookTable ?? null
      const dims = (m: typeof hs): Uniform => ({ kind: '4f', value: m ? [m.hues, m.sats, m.vals, m.srgb ? 1 : 0] : [0, 1, 1, 0] })
      const weight = dcp ? Math.round(dcp.weight * 50) / 50 : 0
      return {
        uWhite: {
          kind: 'mat3',
          value: toGl(dcp ? dcp.toProPhoto : raw ? rawColorMatrix(raw, wb.temperature, wb.tint) : whiteBalanceMatrix(wb.temperature, wb.tint))
        },
        uGain: f(Math.pow(2, p.tone.exposure + base)),
        uProfile: f(builtIn ? 1 : 0),
        uProfileSat: f(builtIn?.saturation ?? 1),
        uProfileCurve: {
          kind: 'table',
          key: builtIn ? builtInName : 'none',
          size: PROFILE_TABLE,
          build: () => {
            const curve = makeCurve(builtIn?.points ?? [[0, 0], [1, 1]])
            const out = new Float32Array(PROFILE_TABLE * 4)
            for (let i = 0; i < PROFILE_TABLE; i++) out[i * 4] = curve(i / (PROFILE_TABLE - 1))
            return out
          }
        },
        uDcp: f(dcp ? 1 : 0),
        uHueSat: {
          kind: 'volume',
          key: hs && dcpProfile ? `hs|${dcpProfile.key}|${weight}` : 'none',
          build: () => hueSatTexture(hs!, dcpProfile!.data.hueSatMap2, weight)
        },
        uHueSatDims: dims(hs),
        uLook: { kind: 'volume', key: look && dcpProfile ? `look|${dcpProfile.key}` : 'none', build: () => hueSatTexture(look!, null, 1) },
        uLookDims: dims(look),
        uDcpCurveOn: f(dcpProfile?.data.toneCurve ? 1 : 0),
        uDcpCurve: {
          kind: 'table',
          key: dcpProfile?.data.toneCurve ? dcpProfile.key : 'none',
          size: DCP_CURVE_TABLE,
          build: () => {
            const curve = dcpToneCurve(dcpProfile?.data.toneCurve ?? null)
            const out = new Float32Array(DCP_CURVE_TABLE * 4)
            for (let i = 0; i < DCP_CURVE_TABLE; i++) out[i * 4] = curve(i / (DCP_CURVE_TABLE - 1))
            return out
          }
        },
        uFromProPhoto: { kind: 'mat3', value: toGl(PROPHOTO_TO_SRGB) }
      }
    }
  },
  {
    name: 'denoise',
    frag: `${HEAD}
uniform float uOn;
uniform sampler2D uNr; // the denoised image in the stabilized opponent space (Y, C1, C2)
void main() {
  if (uOn < 0.5) {
    outColor = vec4(texture(uInput, vUv).rgb, 1.0);
    return;
  }
  vec3 o = texture(uNr, vUv).rgb;
  float y = o.x * 0.57735027;
  vec3 s = vec3(y + o.y * 0.70710678 + o.z * 0.40824829, y - o.z * 0.81649658, y - o.y * 0.70710678 + o.z * 0.40824829);
  outColor = vec4(s * abs(s), 1.0);
}`,
    // On only when the noise texture was made in this render (it needs float targets)
    uniforms: (p, ctx) => ({ uOn: f(ctx.denoised ? 1 : 0), uNr: { kind: 'runtime', name: 'denoise' } })
  },
  {
    name: 'tone',
    frag: `${HEAD}
uniform float uContrast;   // slope in log2 space around 18% grey; 1 = no change
uniform float uBrightness; // midtone exponent on perceptual luminance; 1 = no change
uniform vec4 uLight;       // highlights, shadows, whites, blacks; −1 … +1
uniform float uBaseOn;     // 1 = highlights / shadows on the edge-aware base layer
uniform sampler2D uBase;   // guided filter coefficients (a, b) of log2 luminance, smoothed, at low resolution
// Contrast, then brightness: linear luminance → perceptual (gamma 2.2) value
float toE(float y) {
  float t = 0.18 * pow(y / 0.18, uContrast);
  float e = pow(t, 1.0 / 2.2);
  return e <= 1.0 ? pow(e, uBrightness) : 1.0 + uBrightness * (e - 1.0);
}
// Shadows / highlights: bumps that are zero at black and white and peak at 1/3 and 2/3.
// 0.9 keeps the curve rising everywhere (no tone reversals), even with both at ±100.
float lights(float e) {
  return e < 1.0 ? e + 0.9 * (uLight.y * e * (1.0 - e) * (1.0 - e) + uLight.x * e * e * (1.0 - e)) : e;
}
void main() {
  vec3 c = max(texture(uInput, vUv).rgb, 0.0);
  float y = max(dot(c, LUMA), 1e-6);
  float e = toE(y);
  if (uBaseOn > 0.5) {
    // The smooth base around this pixel (fast guided filter: the pixel guides the upsampled
    // coefficients, so the base keeps sharp edges). The curve changes the base only; the pixel
    // gets the same change as a gain, so its detail against the base stays (no flat texture, no halos)
    vec2 ab = texture(uBase, vUv).rg;
    float eb = toE(exp2(ab.x * log2(y) + ab.y));
    e *= eb > 1e-4 ? lights(eb) / eb : 1.0;
  } else {
    e = lights(e);
  }
  // Whites / blacks move the end points, like levels
  float black = -0.1 * uLight.w;
  float white = 1.0 - 0.15 * uLight.z;
  e = max((e - black) / (white - black), 0.0);
  float t = pow(e, 2.2);
  // Scale all channels by the same factor, so hues do not shift
  outColor = vec4(c * (t / y), 1.0);
}`,
    uniforms: (p) => ({
      uContrast: f(1 + (p.tone.contrast / 100) * 0.6),
      uBrightness: f(Math.pow(2, -p.tone.brightness / 100)),
      uLight: { kind: '4f', value: [p.light.highlights / 100, p.light.shadows / 100, p.light.whites / 100, p.light.blacks / 100] },
      uBaseOn: f(p.light.highlights !== 0 || p.light.shadows !== 0 ? 1 : 0),
      uBase: { kind: 'runtime', name: 'base' }
    })
  },
  {
    name: 'curves',
    frag: `${HEAD}
uniform sampler2D uCurves; // R, G, B = channel curves, A = master curve
const float N = ${LUT_SIZE}.0;
vec4 table(float x) {
  return texture(uCurves, vec2(clamp(x, 0.0, 1.0) * ((N - 1.0) / N) + 0.5 / N, 0.5));
}
void main() {
  vec3 c = max(texture(uInput, vUv).rgb, 0.0);
  vec3 e = pow(c, vec3(1.0 / 2.2));
  // Master curve on every channel, then each channel's own curve.
  // Above white the curves continue at slope 1, so bright values keep their detail.
  e = vec3(table(e.r).a, table(e.g).a, table(e.b).a) + max(e - 1.0, 0.0);
  e = vec3(table(e.r).r, table(e.g).g, table(e.b).b) + max(e - 1.0, 0.0);
  outColor = vec4(pow(max(e, 0.0), vec3(2.2)), 1.0);
}`,
    uniforms: (p) => ({
      uCurves: { kind: 'table', key: JSON.stringify(p.curves), size: LUT_SIZE, build: () => curvesLut(p.curves) }
    })
  },
  {
    name: 'color',
    frag: `${HEAD}
uniform float uSaturation;
uniform float uVibrance;
uniform vec3 uShadows;
uniform vec3 uMidtones;
uniform vec3 uHighlights;
uniform vec3 uGlobal;
uniform float uBalance; // exponent on luminance; < 1 = more pixels count as highlights
uniform float uSharpen; // >= 1: narrows the ranges (Blending below 50)
uniform float uSpread;  // 0 … 0.75: mixes all ranges into each other (Blending above 50)
uniform float uMixHue[8]; // color mixer, −1 … +1 per range
uniform float uMixSat[8];
uniform float uMixLum[8];
uniform float uPointCount;    // Point Color: number of picked colors
uniform vec3 uPointRef[8];    // hue (0–1), saturation, lightness of each picked color
uniform vec3 uPointShift[8];  // hue, saturation, luminance shift, −1 … +1
uniform float uPointRange[8]; // 0 … 1
uniform vec2 uPreview;        // range preview: mode (0 off, 1 mixer range, 2 point color), index
// Range centers in degrees: red, orange, yellow, green, aqua, blue, purple, magenta
const float CENTERS[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 270.0, 300.0);
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
void main() {
  vec3 c = max(texture(uInput, vUv).rgb, 0.0);

  // Point Color weights use the color as it enters this pass: the color the eyedropper picked.
  // Distance to each picked color in hue, saturation and lightness, with a soft edge.
  vec3 pointShift = vec3(0.0);
  float previewW = 0.0;
  if (uPointCount > 0.0) {
    vec3 hsv0 = rgb2hsv(pow(c, vec3(1.0 / 2.2)));
    float l0 = clamp(pow(dot(c, LUMA), 1.0 / 2.2), 0.0, 1.0);
    for (int k = 0; k < 8; k++) {
      if (float(k) >= uPointCount) break;
      vec3 ref = uPointRef[k];
      float r = uPointRange[k];
      float dh = abs(hsv0.x - ref.x);
      dh = min(dh, 1.0 - dh) * 360.0;
      // Hue only counts when both colors have one; greys match by saturation and lightness
      float hueOn = smoothstep(0.04, 0.15, min(ref.y, hsv0.y));
      vec3 dist = vec3(dh / mix(6.0, 60.0, r) * hueOn, (hsv0.y - ref.y) / mix(0.08, 0.5, r), (l0 - ref.z) / mix(0.08, 0.6, r));
      float wk = 1.0 - smoothstep(0.5, 1.0, length(dist));
      pointShift += wk * uPointShift[k];
      if (uPreview.x == 2.0 && float(k) == uPreview.y) previewW = wk;
    }
    pointShift = clamp(pointShift, -1.0, 1.0);
  }

  float y = dot(c, LUMA);
  float hi = max(c.r, max(c.g, c.b));
  float lo = min(c.r, min(c.g, c.b));
  float sat = hi > 1e-6 ? (hi - lo) / hi : 0.0;
  // Vibrance boosts muted colors most; a negative value mutes all colors evenly
  float vib = uVibrance > 0.0 ? uVibrance * (1.0 - sat) : uVibrance;
  c = mix(vec3(y), c, (1.0 + vib) * uSaturation);
  c = max(c, 0.0);
  vec3 e = pow(c, vec3(1.0 / 2.2));

  // Color mixer: each hue sits between two range centers and takes a smooth blend of both
  vec3 hsv = rgb2hsv(e);
  float h = hsv.x * 360.0;
  int i = 7;
  float fr = (h - 300.0) / 60.0;
  for (int k = 0; k < 7; k++) {
    if (h >= CENTERS[k] && h < CENTERS[k + 1]) {
      i = k;
      fr = (h - CENTERS[k]) / (CENTERS[k + 1] - CENTERS[k]);
    }
  }
  int j = (i + 1) % 8;
  float s = smoothstep(0.0, 1.0, fr);
  // Greys and near-greys have no clear hue, so they change little or not at all
  float strength = smoothstep(0.02, 0.2, hsv.y);
  if (uPreview.x == 1.0) {
    previewW = strength * ((float(i) == uPreview.y ? 1.0 - s : 0.0) + (float(j) == uPreview.y ? s : 0.0));
  }
  float dh = mix(uMixHue[i], uMixHue[j], s) * strength;
  float ds = mix(uMixSat[i], uMixSat[j], s) * strength;
  float dl = mix(uMixLum[i], uMixLum[j], s) * strength;
  if (dh != 0.0 || ds != 0.0 || dl != 0.0) {
    float before = dot(pow(e, vec3(2.2)), LUMA);
    hsv.x = fract(hsv.x + dh * 30.0 / 360.0);
    hsv.y = clamp(hsv.y * (1.0 + ds), 0.0, 1.0);
    vec3 lin = pow(hsv2rgb(hsv), vec3(2.2));
    // Hue and saturation keep the brightness (as Lightroom does); only Luminance changes it,
    // by up to ±1.2 stops
    float after = dot(lin, LUMA);
    lin *= (after > 1e-6 ? before / after : 1.0) * exp2(dl * 1.2);
    e = pow(lin, vec3(1.0 / 2.2));
  }

  // Point Color: the same kind of shift as the mixer, for the picked colors
  if (pointShift != vec3(0.0)) {
    vec3 hp = rgb2hsv(e);
    float before = dot(pow(e, vec3(2.2)), LUMA);
    hp.x = fract(hp.x + pointShift.x * 30.0 / 360.0);
    hp.y = clamp(hp.y * (1.0 + pointShift.y), 0.0, 1.0);
    vec3 lin = pow(hsv2rgb(hp), vec3(2.2));
    float after = dot(lin, LUMA);
    lin *= (after > 1e-6 ? before / after : 1.0) * exp2(pointShift.z * 1.2);
    e = pow(lin, vec3(1.0 / 2.2));
  }

  // Color grading. With Blending 50 and Balance 0 the weights are (1 − l)², 2l(1 − l), l²
  float l = clamp(pow(max(dot(pow(e, vec3(2.2)), LUMA), 0.0), 1.0 / 2.2), 0.0, 1.0);
  l = pow(l, uBalance);
  float ws = (1.0 - l) * (1.0 - l);
  float wh = l * l;
  vec3 w = vec3(ws, max(1.0 - ws - wh, 0.0), wh);
  w = mix(pow(w, vec3(uSharpen)), vec3(1.0), uSpread);
  e += w.x * uShadows + w.y * uMidtones + w.z * uHighlights + uGlobal;
  // Range preview: everything the selected range or point does not touch turns grey
  if (uPreview.x > 0.0) e = mix(vec3(dot(e, LUMA)), e, previewW);
  outColor = vec4(pow(max(e, 0.0), vec3(2.2)), 1.0);
}`,
    uniforms: (p, ctx) => ({
      uPreview: { kind: '2f', value: ctx.preview ? [ctx.preview.kind === 'mixer' ? 1 : 2, ctx.preview.index] : [0, 0] },
      uSaturation: f(1 + p.color.saturation / 100),
      uVibrance: f(p.color.vibrance / 100),
      uShadows: wheel(p.colorBalance.shadows),
      uMidtones: wheel(p.colorBalance.midtones),
      uHighlights: wheel(p.colorBalance.highlights),
      uGlobal: wheel(p.colorBalance.global),
      uBalance: f(Math.pow(2, -p.colorBalance.balance / 100)),
      uSharpen: f(1 + Math.max(0, 0.5 - p.colorBalance.blending / 100) * 2),
      uSpread: f(Math.max(0, p.colorBalance.blending / 100 - 0.5) * 2 * 0.75),
      uMixHue: { kind: '1fv', value: MIX_RANGES.map((r) => p.colorMixer[r].hue / 100) },
      uMixSat: { kind: '1fv', value: MIX_RANGES.map((r) => p.colorMixer[r].saturation / 100) },
      uMixLum: { kind: '1fv', value: MIX_RANGES.map((r) => p.colorMixer[r].luminance / 100) },
      ...pointUniforms(p)
    })
  },
  {
    // A 3D LUT, like Lightroom's creative profiles: it maps sRGB-encoded color to sRGB-encoded color
    name: 'look',
    frag: `${HEAD}
precision highp sampler3D;
uniform sampler3D uLut;
uniform float uLutAmount; // 0 = off, 1 = as made, 2 = twice the change
uniform float uLutSize;
uniform vec3 uDomainMin;
uniform vec3 uDomainMax;
vec3 encode(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 decode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  vec3 c = texture(uInput, vUv).rgb;
  if (uLutAmount > 0.0) {
    vec3 t = clamp((encode(clamp(c, 0.0, 1.0)) - uDomainMin) / (uDomainMax - uDomainMin), 0.0, 1.0);
    // Centers of the first and last texels are the LUT's end points
    vec3 l = texture(uLut, t * (uLutSize - 1.0) / uLutSize + 0.5 / uLutSize).rgb;
    c = mix(c, decode(clamp(l, 0.0, 1.0)), uLutAmount);
  }
  outColor = vec4(c, 1.0);
}`,
    uniforms: (p) => {
      const cube = p.profile.lut ? getLut(p.profile.lut) : null
      return {
        uLut: { kind: 'lut3d', key: cube && p.profile.lut ? p.profile.lut : 'none', cube },
        uLutAmount: f(cube ? p.profile.lutAmount / 100 : 0),
        uLutSize: f(cube?.size ?? 2),
        uDomainMin: v3(cube?.domainMin ?? [0, 0, 0]),
        uDomainMax: v3(cube?.domainMax ?? [1, 1, 1])
      }
    }
  },
  {
    name: 'output',
    // Crop, straighten, perspective, flip and quarter turns, then sRGB encoding. Coordinates
    // here are 0–1 with the origin top left (y down); textures have the origin bottom left.
    frag: `${HEAD}
uniform vec4 uCrop;     // x, y, w, h in the frame
uniform vec2 uFrame;    // frame size in pixels
uniform mat3 uWarp;     // output → source, pixels from the frame center: straighten, perspective, zoom
uniform float uQuarter; // quarter turns clockwise
uniform vec2 uFlip;     // 1 = flip left–right / top–bottom
uniform vec2 uOut;      // output size in pixels
uniform vec4 uVig;      // vignette: amount (−1 … 1), start, width, roundness (−1 … 1)
uniform vec3 uGrain;    // grain: strength, cell size in output pixels, roughness (0 … 1)
// Grain is noise fixed to the photo (same seed every render), so it never flickers or changes
uint hash(uvec2 p) {
  p = p * uvec2(1597334673u, 3812015801u);
  uint n = (p.x ^ p.y) * 1597334673u;
  n ^= n >> 16;
  n *= 2246822519u;
  n ^= n >> 13;
  return n;
}
float rnd(vec2 cell) {
  return float(hash(uvec2(ivec2(cell) + 65536))) / 4294967295.0 - 0.5;
}
float vnoise(vec2 x) {
  vec2 i = floor(x);
  vec2 f = fract(x);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(rnd(i), rnd(i + vec2(1.0, 0.0)), u.x), mix(rnd(i + vec2(0.0, 1.0)), rnd(i + vec2(1.0, 1.0)), u.x), u.y);
}
void main() {
  vec2 t = vec2(vUv.x, 1.0 - vUv.y);
  vec2 p = (uCrop.xy + t * uCrop.zw - 0.5) * uFrame;
  vec3 q = uWarp * vec3(p, 1.0);
  vec2 o = q.xy / q.z / uFrame + 0.5;
  if (uFlip.x > 0.5) o.x = 1.0 - o.x;
  if (uFlip.y > 0.5) o.y = 1.0 - o.y;
  vec2 src = uQuarter < 0.5 ? o : uQuarter < 1.5 ? vec2(o.y, 1.0 - o.x) : uQuarter < 2.5 ? 1.0 - o : vec2(1.0 - o.y, o.x);
  vec3 col = max(texture(uInput, vec2(src.x, 1.0 - src.y)).rgb, 0.0);

  // Vignette, in linear light, over the cropped result. Roundness > 0 pulls the oval toward a
  // circle; < 0 toward a rounded rectangle.
  if (uVig.x != 0.0) {
    vec2 d = (t - 0.5) * 2.0;
    float aspect = uOut.x / uOut.y;
    if (uVig.w > 0.0) {
      if (aspect > 1.0) d.x *= mix(1.0, aspect, uVig.w);
      else d.y *= mix(1.0, 1.0 / aspect, uVig.w);
    }
    float n = 2.0 + max(-uVig.w, 0.0) * 6.0;
    float r = pow(pow(abs(d.x), n) + pow(abs(d.y), n), 1.0 / n);
    float v = smoothstep(uVig.y, uVig.y + uVig.z, r);
    // Up to 2 stops darker, or 1.5 stops lighter, at the edges
    col *= exp2(v * uVig.x * (uVig.x < 0.0 ? 2.0 : 1.5));
  }

  col = clamp(col, 0.0, 1.0);
  vec3 srgb = mix(col * 12.92, 1.055 * pow(col, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, col));

  // Grain, in display space, strongest in the midtones
  if (uGrain.x > 0.0) {
    vec2 px = t * uOut;
    float base = vnoise(px / uGrain.y);
    float fine = vnoise(px / (uGrain.y * 0.5) + 17.0);
    float clumps = 1.0 + 1.2 * vnoise(px / (uGrain.y * 6.0) + 41.0);
    float g = mix(base, (0.6 * base + 0.8 * fine) * clumps, uGrain.z);
    // Grain smaller than a pixel averages out, as it would in a smaller print
    float amp = uGrain.x * min(1.0, uGrain.y);
    float l = dot(srgb, LUMA);
    srgb += g * amp * (0.25 + 3.0 * l * (1.0 - l));
  }
  outColor = vec4(clamp(srgb, 0.0, 1.0), 1.0);
}`,
    uniforms: (p, ctx) => {
      const g = p.geometry
      const [fw, fh] = frameSize(ctx.width, ctx.height, g.rotate)
      const c = ctx.fullFrame ? { x: 0, y: 0, w: 1, h: 1 } : g.crop
      const v = p.effects.vignette
      const gr = p.effects.grain
      return {
        uCrop: { kind: '4f', value: [c.x, c.y, c.w, c.h] },
        uFrame: { kind: '2f', value: [fw, fh] },
        uWarp: { kind: 'mat3', value: toGl(warpMatrix(fw, fh, g)) },
        uQuarter: f(g.rotate),
        uFlip: { kind: '2f', value: [g.flipH ? 1 : 0, g.flipV ? 1 : 0] },
        uOut: { kind: '2f', value: [ctx.outWidth, ctx.outHeight] },
        uVig: {
          kind: '4f',
          value: [v.amount / 100, 0.1 + (v.midpoint / 100) * 0.9, 0.05 + (v.feather / 100) * 1.3, v.roundness / 100]
        },
        uGrain: {
          kind: '3f',
          // Cell size follows the frame's long edge, so proxy, thumbnail and export match
          value: [(gr.amount / 100) * 0.33, (0.0004 + (gr.size / 100) * 0.0021) * Math.max(fw, fh), gr.roughness / 100]
        }
      }
    }
  }
]

/** Pixel counts per level (256 bins) for each channel */
export interface Histogram {
  r: Uint32Array
  g: Uint32Array
  b: Uint32Array
}

/** Width of the image the histogram is counted from; enough samples, cheap to read back */
const HISTOGRAM_WIDTH = 384

// Encodes to the curve editor's perceptual (gamma 2.2) space, so histogram x = curve input
const HISTOGRAM_FRAG = `${HEAD}
void main() {
  vec3 c = max(texture(uInput, vUv).rgb, 0.0);
  outColor = vec4(clamp(pow(c, vec3(1.0 / 2.2)), 0.0, 1.0), 1.0);
}`

interface Program {
  def: PassDef
  program: WebGLProgram
  locations: Map<string, WebGLUniformLocation | null>
  input: WebGLUniformLocation | null
}

interface Target {
  texture: WebGLTexture
  fbo: WebGLFramebuffer
}

export class EditPipeline {
  readonly gl: WebGL2RenderingContext
  /** False when the GPU cannot render to float textures; passes then run at 8 bits */
  readonly floatTargets: boolean
  private programs: Program[]
  private vao: WebGLVertexArrayObject
  private source: WebGLTexture | null = null
  private targets: Target[] = []
  private tables = new Map<string, { key: string; texture: WebGLTexture }>()
  private cubes = new Map<string, WebGLTexture>()
  /** Masks: the pass's program, one extra full-size target, and brush textures by component id */
  private maskProgram: WebGLProgram | null = null
  private maskTarget: Target | null = null
  private brushTextures = new Map<string, { key: string; texture: WebGLTexture }>()
  private subject: { image: HTMLImageElement; texture: WebGLTexture } | null = null
  /** Textures made during a render for a later pass (the base layer) */
  private runtime = new Map<string, WebGLTexture>()
  private blankTexture: WebGLTexture | null = null
  /** Edge-aware base layer: its programs and two small ping-pong targets */
  private basePrograms: { down: WebGLProgram; box: WebGLProgram; coef: WebGLProgram } | null = null
  private baseTargets: (Target & { width: number; height: number })[] = []
  /** Noise reduction: its programs, three full-size targets, and the last noise measurement */
  private nrPrograms: { split: WebGLProgram; smooth: WebGLProgram; shrink: WebGLProgram } | null = null
  private nrTargets: Target[] = []
  private noise: { key: string; sigma: [number, number, number] } | null = null
  /** RAW sources: a few thousand pixels (0–1) for matching a camera profile's exposure */
  private samples: Float32Array | null = null
  private exposures = new Map<string, number>()
  private camera = ''
  private histogramProgram: Program | null = null
  private analysisProgram: WebGLProgram | null = null
  private analysis: { edge: number; image: ScanImage } | null = null
  private histogramTarget: (Target & { width: number; height: number }) | null = null
  private outputTarget: (Target & { width: number; height: number }) | null = null
  private sampled: [number, number, number] | null = null
  /** pixelsBefore(): the pass to stop at, and the small image read there */
  private capture: { pass: string; edge: number; image: ScanImage | null } | null = null
  private width = 0
  private height = 0
  /** RAW sources: base exposure in EV (0 for images), and the camera's color data */
  private baseline = 0
  private rawColor: RawColor | null = null

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      premultipliedAlpha: false,
      // Keeps the last frame readable (screenshots, tests, export of the proxy)
      preserveDrawingBuffer: true
    })
    if (!gl) throw new Error('This computer does not support WebGL 2, which the editor needs.')
    this.gl = gl
    this.floatTargets = gl.getExtension('EXT_color_buffer_float') !== null
    this.vao = gl.createVertexArray()!
    this.programs = PASSES.map((def) => this.compile(def))
  }

  /**
   * Uploads a new source and sizes the intermediate textures to it. Images are 8-bit sRGB (the
   * GPU decodes them to linear light); RAW decodes are 16-bit linear and get a base exposure.
   */
  setSource(source: EditSource | (TexImageSource & { width: number; height: number })): void {
    const { gl } = this
    this.disposeTextures()
    this.analysis = null
    // The canvas gets its size in render(); an export never draws to it, so it stays small
    this.source = this.texture()
    if ('baseline' in source) {
      const { width, height } = source
      this.width = width
      this.height = height
      this.baseline = source.baseline
      this.rawColor = source.color
      this.camera = source.camera
      this.exposures.clear()
      // About 4,000 pixels spread over the photo
      const step = Math.max(1, Math.floor((width * height) / 4096))
      const samples: number[] = []
      for (let i = 0; i < width * height; i += step) samples.push(source.data[i * 3] / 65535, source.data[i * 3 + 1] / 65535, source.data[i * 3 + 2] / 65535)
      this.samples = Float32Array.from(samples)
      // 16-bit normalized when the GPU has it, else half floats (both keep all of the decode's range)
      const norm16 = gl.getExtension('EXT_texture_norm16') as { RGB16_EXT: number } | null
      const data = norm16 ? source.data : toHalf(source.data)
      gl.texStorage2D(gl.TEXTURE_2D, 1, norm16 ? norm16.RGB16_EXT : gl.RGB16F, width, height)
      // Rows of 3 × 16 bits are always a multiple of 2 bytes, not always of 4
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2)
      // Bottom row first, as UNPACK_FLIP_Y does for images (which 16-bit uploads may not use)
      for (let y = 0; y < height; y++) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, height - 1 - y, width, 1, gl.RGB, norm16 ? gl.UNSIGNED_SHORT : gl.HALF_FLOAT, data, y * width * 3)
      }
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    } else {
      const image = source as TexImageSource & { width: number; height: number }
      this.width = image instanceof HTMLImageElement ? image.naturalWidth : image.width
      this.height = image instanceof HTMLImageElement ? image.naturalHeight : image.height
      this.baseline = 0
      this.rawColor = null
      this.camera = ''
      this.samples = null
      this.exposures.clear()
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    }

    for (let i = 0; i < 2; i++) {
      const texture = this.texture()
      if (this.floatTargets) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, this.width, this.height, 0, gl.RGBA, gl.HALF_FLOAT, null)
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      }
      const fbo = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      this.targets.push({ texture, fbo })
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  /**
   * Renders the photo. With `histogramAfter`, also returns the histogram of the image as it
   * leaves that pass (for the curve editor: the input of the curves pass). Reading pixels back
   * waits for the GPU, so callers should ask for it only now and then, not on every frame.
   */
  render(params: EditParams, opts: RenderOptions = {}): Histogram | null {
    if (!this.source) return null
    const [w, h] = outputSize(this.width, this.height, params.geometry, opts.fullFrame)
    // Resizing clears the canvas; that is fine, the last pass draws all of it
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    return this.run(params, opts, null, w, h)
  }

  /**
   * Renders into an off-screen float texture (for export), so no precision is lost to the
   * 8-bit canvas. Read the result with readRows().
   */
  renderOffscreen(params: EditParams): [number, number] {
    const { gl } = this
    if (!this.source) throw new Error('No photo loaded')
    const [w, h] = outputSize(this.width, this.height, params.geometry)
    let t = this.outputTarget
    if (!t || t.width !== w || t.height !== h) {
      this.disposeOutputTarget()
      const texture = this.texture()
      if (this.floatTargets) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      const fbo = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      t = this.outputTarget = { texture, fbo, width: w, height: h }
    }
    this.run(params, {}, t.fbo, w, h)
    return [w, h]
  }

  /**
   * Reads `rows` rows of the off-screen result, starting at row `y` from the top, as RGB
   * (alpha dropped), top row first. 16 = values 0–65535, 8 = values 0–255.
   */
  readRows(y: number, rows: number, depth: 8 | 16): Uint8Array | Uint16Array {
    const { gl } = this
    const t = this.outputTarget
    if (!t) throw new Error('Nothing rendered off-screen')
    const w = t.width
    const glY = t.height - y - rows
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo)
    const max = depth === 16 ? 65535 : 255
    const out = depth === 16 ? new Uint16Array(w * rows * 3) : new Uint8Array(w * rows * 3)
    let px: Float32Array | Uint8Array
    let scale: number
    if (this.floatTargets) {
      px = new Float32Array(w * rows * 4)
      gl.readPixels(0, glY, w, rows, gl.RGBA, gl.FLOAT, px)
      scale = max
    } else {
      px = new Uint8Array(w * rows * 4)
      gl.readPixels(0, glY, w, rows, gl.RGBA, gl.UNSIGNED_BYTE, px)
      scale = max / 255
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    // GL rows run bottom to top
    for (let r = 0; r < rows; r++) {
      const src = (rows - 1 - r) * w * 4
      const dst = r * w * 3
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < 3; c++) {
          const v = Math.round(px[src + x * 4 + c] * scale)
          out[dst + x * 3 + c] = v < 0 ? 0 : v > max ? max : v
        }
      }
    }
    return out
  }

  /**
   * Linear-light color of the photo as it enters `pass`, averaged over 5 × 5 pixels around the
   * source point (u, v). Renders the photo once (the canvas shows `params` afterwards).
   */
  sample(params: EditParams, pass: string, u: number, v: number, opts: RenderOptions = {}): [number, number, number] | null {
    this.sampled = null
    this.render(params, { ...opts, sampleBefore: { pass, u, v } })
    return this.sampled
  }

  private readAround(fbo: WebGLFramebuffer, u: number, v: number): [number, number, number] {
    const { gl } = this
    const N = 5
    const x = Math.min(this.width - N, Math.max(0, Math.round(u * this.width) - 2))
    // Textures have the origin at the bottom
    const y = Math.min(this.height - N, Math.max(0, Math.round((1 - v) * this.height) - 2))
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    const sum = [0, 0, 0]
    if (this.floatTargets) {
      const px = new Float32Array(N * N * 4)
      gl.readPixels(x, y, N, N, gl.RGBA, gl.FLOAT, px)
      for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += px[i + c]
    } else {
      const px = new Uint8Array(N * N * 4)
      gl.readPixels(x, y, N, N, gl.RGBA, gl.UNSIGNED_BYTE, px)
      for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += px[i + c] / 255
    }
    return sum.map((s) => s / (N * N)) as [number, number, number]
  }

  /**
   * The source as it comes from the file (linear light, before any edit), at most `edge` pixels on
   * the long side, top row first. The negative tools measure the film base and levels on it.
   * Cached until the source changes.
   */
  analysisImage(edge = 512): ScanImage | null {
    if (!this.source) return null
    if (this.analysis?.edge === edge) return this.analysis.image
    const image = this.downsample(this.source, edge)
    this.analysis = { edge, image }
    return image
  }

  /**
   * The photo as it enters `pass` with these edits (linear light), at most `edge` pixels on the long
   * side, top row first. For the Auto buttons. The canvas is not drawn: the render stops at that pass.
   */
  pixelsBefore(params: EditParams, pass: string, edge = 256): ScanImage | null {
    if (!this.source) return null
    this.capture = { pass, edge, image: null }
    this.run(params, {}, null, this.width, this.height)
    const image = this.capture.image
    this.capture = null
    return image
  }

  /**
   * The develop pass's white balance (and camera) matrix, from its input to linear sRGB, for
   * these edits. DCP profiles: to ProPhoto and back, without the hue / saturation maps.
   */
  whiteMatrix(params: EditParams): Mat3 {
    const wb = params.whiteBalance
    const raw = isConverting(params.negative) ? null : this.rawColor
    const dcpProfile = raw && this.camera ? dcpOf(params, this.camera) : null
    if (dcpProfile && raw) return mul(PROPHOTO_TO_SRGB, dcpSetup(dcpProfile.data, raw, wb.temperature, wb.tint).toProPhoto)
    return raw ? rawColorMatrix(raw, wb.temperature, wb.tint) : whiteBalanceMatrix(wb.temperature, wb.tint)
  }

  /** A texture of the source's size, box-filtered down to at most `edge` pixels on the long side, read back */
  private downsample(input: WebGLTexture, edge: number): ScanImage {
    const { gl } = this
    const k = Math.min(1, edge / Math.max(this.width, this.height))
    const w = Math.max(1, Math.round(this.width * k))
    const h = Math.max(1, Math.round(this.height * k))
    const program = (this.analysisProgram ??= this.linkBase(ANALYSIS_DOWN))
    const texture = this.texture()
    if (this.floatTargets) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    gl.viewport(0, 0, w, h)
    gl.bindVertexArray(this.vao)
    gl.useProgram(program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, input)
    gl.uniform1i(gl.getUniformLocation(program, 'uInput'), 0)
    gl.uniform2f(gl.getUniformLocation(program, 'uFootprint'), 1 / w, 1 / h)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const px = this.floatTargets ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4)
    gl.readPixels(0, 0, w, h, gl.RGBA, this.floatTargets ? gl.FLOAT : gl.UNSIGNED_BYTE, px)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(fbo)
    gl.deleteTexture(texture)
    const scale = this.floatTargets ? 1 : 1 / 255
    const data = new Float32Array(w * h * 3)
    // GL rows run bottom to top
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 3; c++) data[(y * w + x) * 3 + c] = px[((h - 1 - y) * w + x) * 4 + c] * scale
    return { width: w, height: h, data }
  }

  /**
   * Noise sigma of Y, C1, C2 (√ units, see measureNoise()) of the loaded source, as it enters the
   * denoise pass with these edits. For Auto noise reduction, on a full-size centre patch; null
   * when the GPU has no float targets (then there is no noise reduction at all).
   */
  noiseSigma(params: EditParams): [number, number, number] | null {
    if (!this.source || !this.floatTargets) return null
    this.noise = null
    // Any Luminance above 0 makes the denoise passes run, and they measure the noise first
    this.renderOffscreen({ ...params, detail: { ...params.detail, luminance: Math.max(1, params.detail.luminance) } })
    // renderOffscreen() set it (TypeScript still thinks it is null here)
    const measured = this.noise as { sigma: [number, number, number] } | null
    return measured?.sigma ?? null
  }

  /** Largest texture side this GPU supports */
  get maxTextureSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number
  }

  private run(params: EditParams, opts: RenderOptions, output: WebGLFramebuffer | null, outW: number, outH: number): Histogram | null {
    let histogram: Histogram | null = null
    const { gl } = this
    const ctx: RenderContext = {
      width: this.width,
      height: this.height,
      fullFrame: opts.fullFrame ?? false,
      outWidth: outW,
      outHeight: outH,
      preview: opts.preview ?? null,
      baseline: this.baseline,
      raw: this.rawColor,
      camera: this.camera,
      matchedExposure: (profile) => this.matchedExposure(profile),
      denoised: false
    }
    gl.viewport(0, 0, this.width, this.height)
    gl.bindVertexArray(this.vao)

    let input = this.source!
    let stopped = false
    this.programs.forEach((p, i) => {
      if (stopped) return
      if (this.capture?.pass === p.def.name) {
        this.capture.image = this.downsample(input, this.capture.edge)
        stopped = true
        return
      }
      if (opts.sampleBefore?.pass === p.def.name && i > 0) {
        this.sampled = this.readAround(this.targets[(i - 1) % 2].fbo, opts.sampleBefore.u, opts.sampleBefore.v)
      }
      // Noise reduction levels, from the image as it enters the denoise pass. Needs float targets
      // (the chroma channels are signed); without them the pass leaves the photo as it is
      if (p.def.name === 'denoise') {
        this.runtime.delete('denoise')
        ctx.denoised = denoiseOn(params.detail) && this.floatTargets
        if (ctx.denoised) {
          this.runtime.set('denoise', this.denoiseLayer(input, params, this.targets[i % 2]))
          gl.bindVertexArray(this.vao)
          gl.viewport(0, 0, this.width, this.height)
        }
      }
      // Masks: local adjustments on the linear image as it enters the tone pass, so the global
      // tone curve, curves, color and LUT still apply on top (as in Lightroom)
      if (p.def.name === 'tone') {
        input = this.applyMasks(input, params, opts.maskOverlay ?? null, this.targets[(i - 1) % 2])
        gl.bindVertexArray(this.vao)
        gl.viewport(0, 0, this.width, this.height)
      }
      // The edge-aware base layer for Highlights / Shadows, from the image as it enters the tone pass
      if (p.def.name === 'tone') {
        this.runtime.delete('base')
        if (params.light.highlights !== 0 || params.light.shadows !== 0) {
          this.runtime.set('base', this.baseLayer(input))
          gl.bindVertexArray(this.vao)
          gl.viewport(0, 0, this.width, this.height)
        }
      }
      const last = i === this.programs.length - 1
      const target = last ? null : this.targets[i % 2]
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : output)
      if (last) gl.viewport(0, 0, outW, outH)
      gl.useProgram(p.program)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, input)
      gl.uniform1i(p.input, 0)
      let unit = 1
      for (const [name, u] of Object.entries(p.def.uniforms(params, ctx))) {
        const loc = p.locations.get(name) ?? null
        if (u.kind === '1f') gl.uniform1f(loc, u.value)
        else if (u.kind === '2f') gl.uniform2f(loc, ...u.value)
        else if (u.kind === '3f') gl.uniform3f(loc, ...u.value)
        else if (u.kind === '4f') gl.uniform4f(loc, ...u.value)
        else if (u.kind === '1fv') gl.uniform1fv(loc, u.value)
        else if (u.kind === '3fv') gl.uniform3fv(loc, u.value)
        else if (u.kind === 'mat3') gl.uniformMatrix3fv(loc, false, u.value)
        else if (u.kind === 'runtime') {
          gl.activeTexture(gl.TEXTURE0 + unit)
          gl.bindTexture(gl.TEXTURE_2D, this.runtime.get(u.name) ?? this.blank())
          gl.uniform1i(loc, unit++)
        } else if (u.kind === 'lut3d' || u.kind === 'volume') {
          gl.activeTexture(gl.TEXTURE0 + unit)
          gl.bindTexture(gl.TEXTURE_3D, u.kind === 'lut3d' ? this.lut3d(u) : this.volume(u.key, u.build))
          gl.uniform1i(loc, unit++)
        } else {
          gl.activeTexture(gl.TEXTURE0 + unit)
          gl.bindTexture(gl.TEXTURE_2D, this.table(`${p.def.name}.${name}`, u))
          gl.uniform1i(loc, unit++)
        }
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (target) input = target.texture
      if (p.def.name === opts.histogramAfter) {
        histogram = this.readHistogram(input)
        gl.viewport(0, 0, this.width, this.height)
      }
    })
    return histogram
  }

  dispose(): void {
    const { gl } = this
    this.disposeTextures()
    for (const t of this.tables.values()) gl.deleteTexture(t.texture)
    this.tables.clear()
    for (const t of this.cubes.values()) gl.deleteTexture(t)
    this.cubes.clear()
    this.disposeBaseTargets()
    if (this.subject) gl.deleteTexture(this.subject.texture)
    this.subject = null
    if (this.blankTexture) gl.deleteTexture(this.blankTexture)
    this.blankTexture = null
    if (this.basePrograms) for (const prog of Object.values(this.basePrograms)) gl.deleteProgram(prog)
    if (this.nrPrograms) for (const prog of Object.values(this.nrPrograms)) gl.deleteProgram(prog)
    this.nrPrograms = null
    if (this.analysisProgram) gl.deleteProgram(this.analysisProgram)
    this.analysisProgram = null
    this.basePrograms = null
    if (this.histogramTarget) {
      gl.deleteFramebuffer(this.histogramTarget.fbo)
      gl.deleteTexture(this.histogramTarget.texture)
    }
    if (this.histogramProgram) gl.deleteProgram(this.histogramProgram.program)
    this.disposeOutputTarget()
    for (const p of this.programs) gl.deleteProgram(p.program)
    gl.deleteVertexArray(this.vao)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private disposeOutputTarget(): void {
    if (!this.outputTarget) return
    this.gl.deleteFramebuffer(this.outputTarget.fbo)
    this.gl.deleteTexture(this.outputTarget.texture)
    this.outputTarget = null
  }

  private readHistogram(input: WebGLTexture): Histogram {
    const { gl } = this
    this.histogramProgram ??= this.compile({ name: 'histogram', frag: HISTOGRAM_FRAG, uniforms: () => ({}) })
    const w = Math.min(HISTOGRAM_WIDTH, this.width)
    const h = Math.max(1, Math.round((this.height * w) / this.width))
    let t = this.histogramTarget
    if (!t || t.width !== w || t.height !== h) {
      if (t) {
        gl.deleteFramebuffer(t.fbo)
        gl.deleteTexture(t.texture)
      }
      const texture = this.texture()
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      const fbo = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      t = this.histogramTarget = { texture, fbo, width: w, height: h }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo)
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.histogramProgram.program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, input)
    gl.uniform1i(this.histogramProgram.input, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    const pixels = new Uint8Array(w * h * 4)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    const out: Histogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256) }
    for (let i = 0; i < pixels.length; i += 4) {
      out.r[pixels[i]]++
      out.g[pixels[i + 1]]++
      out.b[pixels[i + 2]]++
    }
    return out
  }

  /** Returns the texture for a lookup table, rebuilding it only when its key changed. */
  /** The LUT's 3D texture, made once per LUT; an identity 2 × 2 × 2 LUT when there is none */
  private lut3d(u: Extract<Uniform, { kind: 'lut3d' }>): WebGLTexture {
    // Red changes fastest in a .cube file, as x does in a 3D texture
    return this.volume(`lut|${u.key}`, () => {
      const size = u.cube?.size ?? 2
      const data = u.cube?.data ?? new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1])
      return { width: size, height: size, depth: size, data }
    })
  }

  /** A 3D texture, made once per key; a few are kept, so switching LUTs or profiles does not upload them again */
  private volume(key: string, build: () => Volume): WebGLTexture {
    const { gl } = this
    const have = this.cubes.get(key)
    if (have) return have
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_3D, t)
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    const v: Volume = key.endsWith('none') ? { width: 2, height: 2, depth: 2, data: new Float32Array(24) } : build()
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, v.width, v.height, v.depth, 0, gl.RGB, gl.FLOAT, v.data)
    if (this.cubes.size >= 8) {
      const [oldest, tex] = this.cubes.entries().next().value!
      gl.deleteTexture(tex)
      this.cubes.delete(oldest)
    }
    this.cubes.set(key, t)
    return t
  }

  /** Base exposure for a camera profile with a tone curve, matched to the camera's JPEG brightness; cached per profile */
  private matchedExposure(profile: LoadedDcp): number {
    const have = this.exposures.get(profile.key)
    if (have !== undefined) return have
    const raw = this.rawColor
    if (!raw || !this.samples) return this.baseline
    // What the camera's JPEG looks like: the plain decode's brightness, raised by the base exposure
    const asShot = rawColorMatrix(raw, 0, 0)
    let sum = 0
    for (let i = 0; i < this.samples.length; i += 3) {
      const [r, g, b] = apply(asShot, [this.samples[i], this.samples[i + 1], this.samples[i + 2]])
      sum += 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const target = (sum / (this.samples.length / 3)) * Math.pow(2, this.baseline)
    const ev = matchExposure(this.samples, dcpSetup(profile.data, raw, 0, 0).toProPhoto, dcpToneCurve(profile.data.toneCurve), target)
    this.exposures.set(profile.key, ev)
    return ev
  }

  private table(id: string, u: Extract<Uniform, { kind: 'table' }>): WebGLTexture {
    const { gl } = this
    let t = this.tables.get(id)
    if (t && t.key === u.key) return t.texture
    if (!t) {
      t = { key: '', texture: this.texture() }
      this.tables.set(id, t)
    }
    gl.bindTexture(gl.TEXTURE_2D, t.texture)
    // RGBA16F is filterable on every WebGL2 GPU, so the shader gets smooth interpolation
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, u.size, 1, 0, gl.RGBA, gl.FLOAT, u.build())
    t.key = u.key
    return t.texture
  }

  private texture(): WebGLTexture {
    const { gl } = this
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }

  private disposeTextures(): void {
    const { gl } = this
    if (this.source) gl.deleteTexture(this.source)
    for (const t of this.targets) {
      gl.deleteFramebuffer(t.fbo)
      gl.deleteTexture(t.texture)
    }
    this.source = null
    this.targets = []
    this.disposeNrTargets()
    this.noise = null
    if (this.maskTarget) {
      gl.deleteFramebuffer(this.maskTarget.fbo)
      gl.deleteTexture(this.maskTarget.texture)
      this.maskTarget = null
    }
    for (const b of this.brushTextures.values()) gl.deleteTexture(b.texture)
    this.brushTextures.clear()
  }

  /**
   * The photo's subject mask, for Subject components (they are left out while there is none). It
   * belongs to the photo, not to the source image, so it stays when the RAW decode replaces the JPEG.
   */
  setSubject(image: HTMLImageElement | null): void {
    if (this.subject?.image === (image ?? undefined)) return
    const { gl } = this
    if (this.subject) gl.deleteTexture(this.subject.texture)
    this.subject = null
    if (!image) return
    gl.activeTexture(gl.TEXTURE0)
    const texture = this.texture()
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    this.subject = { image, texture }
  }

  /**
   * Local adjustments: one full-size pass per mask that changes something (or is shown as an
   * overlay), ping-pong between the input's own target and one extra target. Returns the result.
   */
  private applyMasks(input: WebGLTexture, params: EditParams, overlay: string | null, inputTarget: Target): WebGLTexture {
    const masks = params.masks.list.filter((m) => maskActive(m) || (m.id === overlay && m.components.length > 0))
    if (!masks.length) return input
    const { gl } = this
    this.maskProgram ??= this.linkBase(MASK_FRAG)
    if (!this.maskTarget) {
      const texture = this.texture()
      if (this.floatTargets) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, this.width, this.height, 0, gl.RGBA, gl.HALF_FLOAT, null)
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      const fbo = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      this.maskTarget = { texture, fbo }
    }
    const program = this.maskProgram
    const loc = (n: string): WebGLUniformLocation | null => gl.getUniformLocation(program, n)
    gl.viewport(0, 0, this.width, this.height)
    gl.bindVertexArray(this.vao)
    gl.useProgram(program)
    let from = input
    let to = this.maskTarget
    let spare = inputTarget
    for (const m of masks) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, from)
      gl.uniform1i(loc('uInput'), 0)
      this.setMaskUniforms(m, loc, maskActive(m), m.id === overlay)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      from = to.texture
      ;[to, spare] = [spare, to]
    }
    return from
  }

  private setMaskUniforms(m: Mask, loc: (n: string) => WebGLUniformLocation | null, adjust: boolean, overlay: boolean): void {
    const { gl } = this
    const W = this.width
    const H = this.height
    const kinds: number[] = []
    const a: number[] = []
    const b: number[] = []
    let brush = 0
    for (const c of m.components.slice(0, MAX_COMPONENTS)) {
      const sign = c.mode === 'subtract' ? -1 : 1
      const inv = c.invert ? 1 : 0
      if (c.kind === 'linear') {
        kinds.push(0)
        a.push(c.x0 * W, c.y0 * H, c.x1 * W, c.y1 * H)
        b.push(0, 0, sign, inv)
      } else if (c.kind === 'radial') {
        kinds.push(1)
        a.push(c.cx * W, c.cy * H, Math.max(1, c.rx * W), Math.max(1, c.ry * H))
        b.push((c.angle * Math.PI) / 180, c.feather / 100, sign, inv)
      } else if (c.kind === 'subject') {
        if (!this.subject) continue
        kinds.push(3)
        a.push(0, 0, 0, 0)
        b.push(0, 0, sign, inv)
      } else {
        // Each brush component has its own texture unit (1 … 4)
        const [bw, bh] = brushSize(W, H)
        const key = brushKey(c, bw, bh)
        let t = this.brushTextures.get(c.id)
        // Upload on the brush's own unit, so the input bound to unit 0 stays
        gl.activeTexture(gl.TEXTURE1 + brush)
        if (!t || t.key !== key) {
          const texture = t?.texture ?? this.texture()
          gl.bindTexture(gl.TEXTURE_2D, texture)
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, brushCanvas(c, W, H))
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
          t = { key, texture }
          this.brushTextures.set(c.id, t)
        }
        gl.activeTexture(gl.TEXTURE1 + brush)
        gl.bindTexture(gl.TEXTURE_2D, t.texture)
        kinds.push(2)
        a.push(brush, 0, 0, 0)
        b.push(0, 0, sign, inv)
        brush++
      }
    }
    for (let i = 0; i < 4; i++) {
      gl.uniform1i(loc(`uBrush${i}`), 1 + i)
      // Units without a brush get a blank texture, so every sampler has one
      if (i >= brush) {
        gl.activeTexture(gl.TEXTURE1 + i)
        gl.bindTexture(gl.TEXTURE_2D, this.blank())
      }
    }
    gl.uniform1i(loc('uSubject'), 5)
    gl.activeTexture(gl.TEXTURE5)
    gl.bindTexture(gl.TEXTURE_2D, this.subject?.texture ?? this.blank())
    const pad = (v: number[], n: number): number[] => [...v, ...new Array(Math.max(0, n - v.length)).fill(0)]
    gl.uniform1i(loc('uCount'), kinds.length)
    gl.uniform1fv(loc('uKind'), pad(kinds, MAX_COMPONENTS))
    gl.uniform4fv(loc('uA'), pad(a, MAX_COMPONENTS * 4))
    gl.uniform4fv(loc('uB'), pad(b, MAX_COMPONENTS * 4))
    gl.uniform2f(loc('uSize'), W, H)
    // Amount scales every adjustment
    const k = adjust ? m.amount / 100 : 0
    const j = m.adjust
    gl.uniformMatrix3fv(loc('uWhite'), false, toGl(whiteBalanceMatrix(j.temperature * k, j.tint * k)))
    gl.uniform1f(loc('uGain'), Math.pow(2, j.exposure * k))
    gl.uniform1f(loc('uContrast'), 1 + ((j.contrast * k) / 100) * 0.6)
    gl.uniform4f(loc('uLight'), (j.highlights * k) / 100, (j.shadows * k) / 100, (j.whites * k) / 100, (j.blacks * k) / 100)
    gl.uniform1f(loc('uSaturation'), 1 + (j.saturation * k) / 100)
    gl.uniform1f(loc('uOverlay'), overlay ? 1 : 0)
  }

  /** A 1 × 1 texture for a sampler whose texture was not made in this render */
  private blank(): WebGLTexture {
    if (!this.blankTexture) {
      const { gl } = this
      this.blankTexture = this.texture()
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([1, 0, 0, 1]))
    }
    return this.blankTexture
  }

  /**
   * The edge-aware base layer for Highlights / Shadows: a fast guided filter (He & Sun, 2015) of
   * log2 luminance, self-guided. At a fixed small size (BASE_EDGE on the long side), so the proxy,
   * thumbnails and full-size export get the same base; the result is the smoothed coefficients
   * (a, b), and the tone pass rebuilds the base at full size as a × log2(pixel) + b.
   */
  private baseLayer(input: WebGLTexture): WebGLTexture {
    const { gl } = this
    const programs = (this.basePrograms ??= {
      down: this.linkBase(BASE_DOWN),
      box: this.linkBase(BASE_BOX),
      coef: this.linkBase(BASE_COEF)
    })
    const k = Math.min(1, BASE_EDGE / Math.max(this.width, this.height))
    const w = Math.max(1, Math.round(this.width * k))
    const h = Math.max(1, Math.round(this.height * k))
    if (this.baseTargets[0]?.width !== w || this.baseTargets[0]?.height !== h) {
      this.disposeBaseTargets()
      for (let i = 0; i < 2; i++) {
        const texture = this.texture()
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
        const fbo = gl.createFramebuffer()!
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
        this.baseTargets.push({ texture, fbo, width: w, height: h })
      }
    }
    const [t0, t1] = this.baseTargets
    const radius = Math.max(1, Math.round(BASE_RADIUS * Math.max(w, h)))
    gl.viewport(0, 0, w, h)
    gl.bindVertexArray(this.vao)
    const draw = (program: WebGLProgram, from: WebGLTexture, to: Target, set: (loc: (n: string) => WebGLUniformLocation | null) => void): void => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo)
      gl.useProgram(program)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, from)
      gl.uniform1i(gl.getUniformLocation(program, 'uInput'), 0)
      set((n) => gl.getUniformLocation(program, n))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    const box = (from: WebGLTexture, to: Target, dx: number, dy: number): void =>
      draw(programs.box, from, to, (loc) => {
        gl.uniform2f(loc('uStep'), dx / w, dy / h)
        gl.uniform1i(loc('uRadius'), radius)
      })
    // log2 luminance and its square, averaged over each small pixel's footprint
    draw(programs.down, input, t0, (loc) => gl.uniform2f(loc('uFootprint'), 1 / w, 1 / h))
    // Means of I and I² in the window
    box(t0.texture, t1, 1, 0)
    box(t1.texture, t0, 0, 1)
    // a = var / (var + eps), b = mean × (1 − a)
    draw(programs.coef, t0.texture, t1, (loc) => gl.uniform1f(loc('uEps'), BASE_EPS))
    // Means of a and b in the window: smooth coefficients, upsampled by the tone pass
    box(t1.texture, t0, 1, 0)
    box(t0.texture, t1, 0, 1)
    return t1.texture
  }

  /**
   * Noise reduction levels: the image in the stabilized opponent space, split into NR_LEVELS
   * edge-avoiding à-trous levels; each level's detail is soft-thresholded and what the threshold
   * removes is taken off. Returns the result (Y, C1, C2) for the denoise pass. `scratch` is the
   * main target the denoise pass writes to: free until then, so it holds every other step.
   */
  private denoiseLayer(input: WebGLTexture, params: EditParams, scratch: Target): WebGLTexture {
    const { gl } = this
    const programs = (this.nrPrograms ??= {
      split: this.linkBase(NR_SPLIT),
      smooth: this.linkBase(NR_SMOOTH),
      shrink: this.linkBase(NR_SHRINK)
    })
    if (!this.nrTargets.length) {
      for (let i = 0; i < 3; i++) {
        const texture = this.texture()
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, this.width, this.height, 0, gl.RGBA, gl.HALF_FLOAT, null)
        const fbo = gl.createFramebuffer()!
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
        this.nrTargets.push({ texture, fbo })
      }
    }
    // c: the smooth levels (ping-pong in x, y); acc: the result so far (ping-pong in z, scratch)
    const [x, y, z] = this.nrTargets
    gl.viewport(0, 0, this.width, this.height)
    gl.bindVertexArray(this.vao)
    const draw = (program: WebGLProgram, from: WebGLTexture, to: Target, set: (loc: (n: string) => WebGLUniformLocation | null) => void): void => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo)
      gl.useProgram(program)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, from)
      gl.uniform1i(gl.getUniformLocation(program, 'uInput'), 0)
      set((n) => gl.getUniformLocation(program, n))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    draw(programs.split, input, x, () => {})
    const sigma = this.measureNoise(x, params)
    const [sY, sC1, sC2] = sigma.map((s) => Math.max(s, NR_MIN_SIGMA))
    const sC = (sC1 + sC2) / 2
    const rangeY = 1 / (2 * (NR_RANGE * sY) ** 2)
    // Color Detail also stops at chroma edges (so colors do not bleed across them)
    const rangeC = (params.detail.colorDetail / 100) / (2 * (2 * NR_RANGE * sC) ** 2)
    const thresholds = denoiseThresholds(params.detail, sigma)
    let fine = x
    let coarse = y
    let acc: Target = x
    for (let level = 0; level < NR_LEVELS; level++) {
      const step = 2 ** level
      draw(programs.smooth, fine.texture, coarse, (loc) => {
        gl.uniform2f(loc('uStep'), step / this.width, step / this.height)
        gl.uniform2f(loc('uRange'), rangeY, rangeC)
      })
      const out = level % 2 === 0 ? z : scratch
      const fineTex = fine.texture
      const coarseTex = coarse.texture
      draw(programs.shrink, acc.texture, out, (loc) => {
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, fineTex)
        gl.uniform1i(loc('uFine'), 1)
        gl.activeTexture(gl.TEXTURE2)
        gl.bindTexture(gl.TEXTURE_2D, coarseTex)
        gl.uniform1i(loc('uCoarse'), 2)
        gl.uniform3f(loc('uThreshold'), ...thresholds[level])
      })
      acc = out
      ;[fine, coarse] = [coarse, fine]
    }
    // NR_LEVELS is odd, so the last level wrote to z (scratch is the denoise pass's own target)
    return z.texture
  }

  /**
   * Noise sigma of Y, C1, C2 (√ units) in a centre patch of the stabilized image: median absolute
   * diagonal (Haar HH) detail / 0.6745, which edges and texture barely change. Reading pixels back
   * waits for the GPU, so the result is kept until something before the denoise pass changes.
   */
  private measureNoise(stabilized: Target, p: EditParams): [number, number, number] {
    const key = JSON.stringify([p.negative, p.profile.camera, p.whiteBalance, p.tone.exposure])
    if (this.noise?.key === key) return this.noise.sigma
    const { gl } = this
    const w = Math.min(NR_PATCH, this.width) & ~1
    const h = Math.min(NR_PATCH, this.height) & ~1
    let sigma: [number, number, number] = [0, 0, 0]
    if (w >= 2 && h >= 2) {
      const px = new Float32Array(w * h * 4)
      gl.bindFramebuffer(gl.FRAMEBUFFER, stabilized.fbo)
      gl.readPixels((this.width - w) >> 1, (this.height - h) >> 1, w, h, gl.RGBA, gl.FLOAT, px)
      const n = (w / 2) * (h / 2)
      sigma = [0, 1, 2].map((c) => {
        const hh = new Float32Array(n)
        let k = 0
        for (let yy = 0; yy < h; yy += 2)
          for (let xx = 0; xx < w; xx += 2) {
            const at = (yy * w + xx) * 4 + c
            hh[k++] = Math.abs(px[at] - px[at + 4] - px[at + w * 4] + px[at + w * 4 + 4]) / 2
          }
        hh.sort()
        return hh[n >> 1] / 0.6745
      }) as [number, number, number]
    }
    this.noise = { key, sigma }
    return sigma
  }

  private disposeNrTargets(): void {
    const { gl } = this
    for (const t of this.nrTargets) {
      gl.deleteFramebuffer(t.fbo)
      gl.deleteTexture(t.texture)
    }
    this.nrTargets = []
  }

  private linkBase(frag: string): WebGLProgram {
    const { gl } = this
    const shader = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Base layer shader does not compile: ${gl.getShaderInfoLog(s)}`)
      return s
    }
    const program = gl.createProgram()!
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERT))
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, frag))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Base layer does not link: ${gl.getProgramInfoLog(program)}`)
    return program
  }

  private disposeBaseTargets(): void {
    const { gl } = this
    for (const t of this.baseTargets) {
      gl.deleteFramebuffer(t.fbo)
      gl.deleteTexture(t.texture)
    }
    this.baseTargets = []
  }

  private compile(def: PassDef): Program {
    const { gl } = this
    const shader = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`Shader "${def.name}" does not compile: ${gl.getShaderInfoLog(s)}`)
      }
      return s
    }
    const program = gl.createProgram()!
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERT))
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, def.frag))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Pass "${def.name}" does not link: ${gl.getProgramInfoLog(program)}`)
    }
    const names = Object.keys(def.uniforms(defaultParams(), { width: 1, height: 1, fullFrame: false, outWidth: 1, outHeight: 1, preview: null, baseline: 0, raw: null, camera: '', matchedExposure: () => 0, denoised: false }))
    return {
      def,
      program,
      input: gl.getUniformLocation(program, 'uInput'),
      locations: new Map(names.map((n) => [n, gl.getUniformLocation(program, n)]))
    }
  }
}

/** 0–65535 values to half floats 0–1 (when the GPU has no 16-bit normalized textures) */
function toHalf(data: Uint16Array): Uint16Array {
  const out = new Uint16Array(data.length)
  const f32 = new Float32Array(1)
  const u32 = new Uint32Array(f32.buffer)
  for (let i = 0; i < data.length; i++) {
    f32[0] = data[i] / 65535
    const x = u32[0]
    const e = ((x >> 23) & 0xff) - 127 + 15
    // Values here are 0–1: no overflow; tiny values become 0
    out[i] = e <= 0 ? 0 : (e << 10) | ((x >> 13) & 0x3ff)
  }
  return out
}
