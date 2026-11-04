import { defaultParams, MAX_POINT_COLORS, MIX_RANGES, type ColorWheel, type EditParams } from '../../../../shared/edits'
import { curvesLut, LUT_SIZE } from '../curves'
import { hueOffset, pointRef, toGl, whiteBalanceMatrix } from './color'
import { frameSize, outputSize, warpMatrix } from './geometry'

/**
 * WebGL2 edit pipeline. The source is sampled as sRGB (the GPU decodes it to linear light),
 * every pass works in linear light on float textures, and the last pass encodes to sRGB.
 *
 *   source ─► develop ─► tone ─► curves ─► color ─► output ─► canvas
 *   develop: white balance, exposure · tone: contrast, brightness, highlights / shadows / whites / blacks
 *   curves · color: vibrance, saturation, color mixer, color balance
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
}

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

export const PASSES: PassDef[] = [
  {
    name: 'develop',
    frag: `${HEAD}
uniform mat3 uWhite;
uniform float uGain;
void main() {
  vec3 c = texture(uInput, vUv).rgb;
  outColor = vec4(uWhite * c * uGain, 1.0);
}`,
    uniforms: (p) => ({
      uWhite: { kind: 'mat3', value: toGl(whiteBalanceMatrix(p.whiteBalance.temperature, p.whiteBalance.tint)) },
      uGain: f(Math.pow(2, p.tone.exposure))
    })
  },
  {
    name: 'tone',
    frag: `${HEAD}
uniform float uContrast;   // slope in log2 space around 18% grey; 1 = no change
uniform float uBrightness; // midtone exponent on perceptual luminance; 1 = no change
uniform vec4 uLight;       // highlights, shadows, whites, blacks; −1 … +1
void main() {
  vec3 c = max(texture(uInput, vUv).rgb, 0.0);
  float y = max(dot(c, LUMA), 1e-6);
  float t = 0.18 * pow(y / 0.18, uContrast);
  // Curve fixes black and white; above white it continues straight so highlights stay smooth
  float e = pow(t, 1.0 / 2.2);
  e = e <= 1.0 ? pow(e, uBrightness) : 1.0 + uBrightness * (e - 1.0);
  // Shadows / highlights: bumps that are zero at black and white and peak at 1/3 and 2/3.
  // 0.9 keeps the curve rising everywhere (no tone reversals), even with both at ±100.
  if (e < 1.0) e += 0.9 * (uLight.y * e * (1.0 - e) * (1.0 - e) + uLight.x * e * e * (1.0 - e));
  // Whites / blacks move the end points, like levels
  float black = -0.1 * uLight.w;
  float white = 1.0 - 0.15 * uLight.z;
  e = max((e - black) / (white - black), 0.0);
  t = pow(e, 2.2);
  // Scale all channels by the same factor, so hues do not shift
  outColor = vec4(c * (t / y), 1.0);
}`,
    uniforms: (p) => ({
      uContrast: f(1 + (p.tone.contrast / 100) * 0.6),
      uBrightness: f(Math.pow(2, -p.tone.brightness / 100)),
      uLight: { kind: '4f', value: [p.light.highlights / 100, p.light.shadows / 100, p.light.whites / 100, p.light.blacks / 100] }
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
  private histogramProgram: Program | null = null
  private histogramTarget: (Target & { width: number; height: number }) | null = null
  private outputTarget: (Target & { width: number; height: number }) | null = null
  private sampled: [number, number, number] | null = null
  private width = 0
  private height = 0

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

  /** Uploads a new source image and sizes the intermediate textures to it. */
  setSource(image: TexImageSource & { width: number; height: number }): void {
    const { gl } = this
    this.disposeTextures()
    this.width = image.width
    this.height = image.height
    // The canvas gets its size in render(); an export never draws to it, so it stays small

    this.source = this.texture()
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)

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
      preview: opts.preview ?? null
    }
    gl.viewport(0, 0, this.width, this.height)
    gl.bindVertexArray(this.vao)

    let input = this.source!
    this.programs.forEach((p, i) => {
      if (opts.sampleBefore?.pass === p.def.name && i > 0) {
        this.sampled = this.readAround(this.targets[(i - 1) % 2].fbo, opts.sampleBefore.u, opts.sampleBefore.v)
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
        else {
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
    const names = Object.keys(def.uniforms(defaultParams(), { width: 1, height: 1, fullFrame: false, outWidth: 1, outHeight: 1, preview: null }))
    return {
      def,
      program,
      input: gl.getUniformLocation(program, 'uInput'),
      locations: new Map(names.map((n) => [n, gl.getUniformLocation(program, n)]))
    }
  }
}
