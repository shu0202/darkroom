/** A run of text on the box front. Parts let one line mix weights or colors ("Kodak Professional"). */
export interface BoxLine {
  text: string | { text: string; weight?: number; fill?: string }[]
  x: number
  y: number
  size: number
  weight?: number
  fill: string
  anchor?: 'start' | 'middle' | 'end'
  /** 'flare' = a sans with flared strokes, like Optima (Fujicolor Natura) */
  font?: 'sans' | 'serif' | 'flare'
  italic?: boolean
  /** Turn the line around its (x, y) point. -90 reads bottom to top. */
  rotate?: number
}

/** A filled SVG path, in the coordinates of the face it is drawn on */
export interface Shape {
  d: string
  fill: string
  /** Outline instead of (or as well as) a fill. Use fill 'none' for an outline only. */
  stroke?: string
  strokeWidth?: number
}

export type Face = { shapes: Shape[]; lines: BoxLine[] }

/** The front of the film box, drawn on an 80 × 80 square. Without it, the box is made from the canister colors. */
export interface BoxDesign {
  /** Horizontal color bands, top to bottom, as fractions of the face height */
  bands: { color: string; from: number; to: number }[]
  lines: BoxLine[]
  /** Solid bars drawn under the text, in face units */
  bars?: { x: number; y: number; w: number; h: number; color: string }[]
  /** Free shapes (swooshes, curves), drawn after the bands */
  shapes?: Shape[]
  /** Rows of sprocket holes along the top and bottom edge (CineStill) */
  sprockets?: string
}

export interface FilmStock {
  id: string
  /** The folder label that picks this stock */
  label: string
  brand: string
  name: string
  body: string
  ink: string
  /** Optional color band behind the text */
  band?: string
  /** Optional color stripe down the left side of the body */
  stripe?: string
  /**
   * Text runs along the canister. 'pro' = thin stock name (Kodak Professional),
   * 'consumer' = heavy brand and big speed (Kodak Gold, UltraMax),
   * 'ilford' = read bottom to top, big colored name, tag in a black bar (HP5 Plus)
   */
  vertical?: {
    style: 'pro' | 'consumer' | 'ilford'
    brand: string
    sub: string
    big?: string
    /** Color of the big text. Default is the ink color. */
    accent?: string
    /** Short word in a black bar, under the big text ("PLUS") */
    tag?: string
    speed?: string
  }
  /** Film leader color. Default is a light brown. */
  leader?: string
  /** Sprocket-hole pattern on the body (sticker look). Default true. */
  holes?: boolean
  box?: BoxDesign
  /**
   * A custom canister label, drawn on the 44 × 64 body (inside the caps).
   * Replaces the body color, bands and text.
   */
  face?: Face
  /**
   * '35mm' = canister with the film leader out (default).
   * 'aps' = Advanced Photo System cartridge; the film stays inside, and `face` is drawn
   * on its 46 × 60 label.
   * 'camera' = single-use camera; on hover `face` is drawn as an 80 × 80 square
   * (the front of the camera), like the box.
   */
  format?: '35mm' | 'aps' | 'camera'
  /** Stock name above the brand ("400D" over "CineStill"). Default is brand first. */
  nameFirst?: boolean
  /** Other label spellings that also pick this stock */
  aliases?: string[]
}

const BLACK = '#1c1c1c'

const PORTRA = {
  body: '#2b2b2b',
  ink: '#f2f2f2',
  stripe: '#f0a628',
  vertical: { style: 'pro', brand: 'Kodak Professional', sub: 'Color Negative Film' },
  holes: false,
  leader: '#a4521f'
} as const

const kodakConsumer = (speed: string): Partial<FilmStock> & Pick<FilmStock, 'body' | 'ink'> => ({
  body: '#f4b223',
  ink: BLACK,
  stripe: BLACK,
  vertical: { style: 'consumer', brand: 'Kodak', sub: '35mm color print film', big: speed },
  holes: false,
  leader: '#8b4a2b'
})

const KODAK_YELLOW = '#f6b419'
const KODAK_RED = '#d3261c'

const kodakBox = (bottom: string, name: string, sub: string, speed: string): BoxDesign => ({
  bands: [
    { color: KODAK_YELLOW, from: 0, to: 0.46 },
    { color: bottom, from: 0.46, to: 1 }
  ],
  lines: [
    { text: 'Kodak', x: 6, y: 25, size: 13, weight: 800, fill: KODAK_RED },
    { text: '1', x: 58, y: 24, size: 11, weight: 600, fill: BLACK },
    { text: speed, x: 65, y: 24, size: 5, weight: 700, fill: BLACK },
    { text: name, x: 6, y: 59, size: 16, weight: 500, fill: '#fff' },
    { text: sub, x: 6.5, y: 67, size: 3.8, weight: 700, fill: '#fff' }
  ]
})

// Kodak Professional box: yellow top and bottom, a colored band with the stock name
const kodakProBox = (middle: string, title: string, sub: string, extra: Partial<BoxDesign> = {}): BoxDesign => ({
  bands: [
    { color: KODAK_YELLOW, from: 0, to: 0.12 },
    { color: middle, from: 0.12, to: 0.7 },
    { color: KODAK_YELLOW, from: 0.7, to: 1 }
  ],
  ...extra,
  lines: [
    ...(extra.lines ?? []),
    { text: title, x: 6, y: 37, size: 13, weight: 500, fill: '#fff' },
    { text: sub, x: 6.5, y: 44, size: sub.length > 24 ? 2.9 : 3.6, weight: 700, fill: '#fff' },
    {
      text: [
        { text: 'Kodak', weight: 800, fill: KODAK_RED },
        { text: 'Professional', weight: 400, fill: '#3a2a10' }
      ],
      x: 6,
      y: 71,
      size: 7,
      fill: BLACK
    }
  ]
})

const portraBox = (speed: string): BoxDesign => kodakProBox('#4b44b8', `Portra ${speed}`, 'COLOR NEGATIVE FILM')

const TX_GREEN = '#2e7d61'

const triXBox = kodakProBox(TX_GREEN, '400 TX', 'TRI-X 400 BLACK & WHITE NEGATIVE FILM', {
  bars: [{ x: 56, y: 12.5, w: 20, h: 7, color: '#1f5c47' }],
  lines: [{ text: '135-24', x: 66, y: 17.6, size: 4, weight: 700, fill: '#fff', anchor: 'middle' }]
})

// Canister: white label, orange notes stripe, black edge strip. Text reads top to bottom.
const triXFace: Face = {
  shapes: [
    { d: 'M0 0H44V64H0Z', fill: '#f4f4f2' },
    { d: 'M1 12H12.5V64H1Z', fill: '#f7a41c' },
    { d: 'M36 0H44V64H36Z', fill: BLACK }
  ],
  lines: [
    { text: 'B&W', x: 2.5, y: 9.5, size: 5.5, weight: 800, fill: BLACK },
    { text: 'NOTES', x: 2.5, y: 22, size: 3, weight: 500, fill: '#3a2410', anchor: 'middle', rotate: 90 },
    { text: 'BLACK & WHITE NEGATIVE FILM', x: 13.5, y: 37, size: 2.6, weight: 700, fill: BLACK, anchor: 'middle', rotate: 90 },
    { text: '400TX', x: 18, y: 35, size: 14, weight: 400, fill: BLACK, anchor: 'middle', rotate: 90, font: 'serif' },
    { text: 'KODAK PROFESSIONAL', x: 37, y: 32, size: 2.8, weight: 800, fill: '#fff', anchor: 'middle', rotate: 90 },
    { text: 'TRI-X 400 FILM', x: 40.2, y: 32, size: 2.8, weight: 700, fill: '#fff', anchor: 'middle', rotate: 90 }
  ]
}

const cinestillBox = (color: string, name: string, sub: string, nameFirst = false, ink = '#fff'): BoxDesign => ({
  bands: [{ color, from: 0, to: 1 }],
  sprockets: BLACK,
  lines: nameFirst
    ? [
        { text: name, x: 40, y: 40, size: 17, weight: 500, fill: ink, anchor: 'middle' },
        { text: 'CineStill', x: 40, y: 51, size: 10, weight: 400, fill: ink, anchor: 'middle' },
        { text: sub, x: 40, y: 58, size: 3.8, weight: 400, fill: ink, anchor: 'middle' }
      ]
    : [
        { text: 'CineStill', x: 40, y: 35, size: 10, weight: 400, fill: ink, anchor: 'middle' },
        { text: name, x: 40, y: 52, size: 17, weight: 400, fill: ink, anchor: 'middle' },
        { text: sub, x: 40, y: 59, size: 3.8, weight: 400, fill: ink, anchor: 'middle' }
      ]
})

const ILFORD_GREEN = '#2f9a3e'

const hp5Box: BoxDesign = {
  bands: [
    { color: '#f3f3f3', from: 0, to: 0.84 },
    { color: BLACK, from: 0.84, to: 1 }
  ],
  bars: [{ x: 22, y: 47.5, w: 36, h: 8.5, color: BLACK }],
  lines: [
    { text: 'ILFORD', x: 40, y: 21, size: 11, weight: 900, fill: BLACK, anchor: 'middle' },
    { text: 'HP5', x: 40, y: 45, size: 25, weight: 900, fill: ILFORD_GREEN, anchor: 'middle' },
    { text: 'PLUS', x: 40, y: 54.4, size: 7.5, weight: 900, fill: '#fff', anchor: 'middle' },
    { text: 'BLACK & WHITE FILM', x: 40, y: 62, size: 4, weight: 500, fill: BLACK, anchor: 'middle' },
    {
      text: [
        { text: 'HARMAN', weight: 800 },
        { text: 'technology', weight: 400 }
      ],
      x: 40,
      y: 75.5,
      size: 4.5,
      fill: '#fff',
      anchor: 'middle'
    }
  ]
}

const FUJI_GREEN = '#2f9b48'
const FUJI_PURPLE = '#7b2b8e'
const FUJI_NAVY = '#1e2456'
const FUJI_GOLD = '#f1c232'

// Canister label: purple top, navy band with the name, white swoosh with the speed, green bottom.
// The caps cover the top and bottom 3 units of the face.
const superiaFace: Face = {
  shapes: [
    { d: 'M0 0H44V64H0Z', fill: FUJI_PURPLE },
    { d: 'M0 12L44 9.5V27Q22 28 0 37Z', fill: FUJI_NAVY },
    { d: 'M0 37Q22 28 44 27V64H0Z', fill: '#fff' },
    { d: 'M0 51Q24 44 44 41V64H0Z', fill: FUJI_GREEN }
  ],
  lines: [
    { text: 'SUPERIA', x: 22, y: 18, size: 4.2, fill: '#fff', anchor: 'middle', italic: true, font: 'serif' },
    { text: 'PREMIUM', x: 22, y: 25, size: 7.4, fill: '#fff', anchor: 'middle', font: 'serif' },
    { text: '400', x: 22, y: 43, size: 13, weight: 500, fill: FUJI_PURPLE, anchor: 'middle', font: 'serif' },
    { text: 'FUJIFILM', x: 22, y: 53.5, size: 5.4, weight: 800, fill: '#fff', anchor: 'middle' },
    { text: 'FUJICOLOR', x: 22, y: 58, size: 3.8, weight: 700, fill: '#fff', anchor: 'middle' },
    { text: 'FILM FOR COLOR PRINTS', x: 22, y: 60.9, size: 2.3, weight: 500, fill: '#fff', anchor: 'middle' }
  ]
}

const RAINBOW = ['#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#8e24aa']

const superiaBox: BoxDesign = {
  bands: [
    { color: '#fff', from: 0, to: 0.17 },
    { color: FUJI_GREEN, from: 0.17, to: 1 }
  ],
  shapes: [
    { d: 'M0 30Q40 14 80 18V40Q40 34 0 52Z', fill: FUJI_NAVY },
    { d: 'M0 52Q40 34 80 40V80H0Z', fill: '#fff' },
    ...RAINBOW.map((fill, i) => ({ d: `M${(i * 80) / 6} 75H${((i + 1) * 80) / 6}V80H${(i * 80) / 6}Z`, fill }))
  ],
  bars: [{ x: 60, y: 47, w: 14, h: 10, color: '#d8261c' }],
  lines: [
    { text: 'FUJIFILM', x: 6, y: 10, size: 7, weight: 800, fill: BLACK },
    { text: 'SUPERIA', x: 40, y: 28, size: 6, fill: FUJI_GOLD, anchor: 'middle', italic: true, font: 'serif' },
    { text: 'PREMIUM', x: 40, y: 38, size: 11, fill: FUJI_GOLD, anchor: 'middle', font: 'serif' },
    { text: '400', x: 34, y: 66, size: 20, weight: 500, fill: FUJI_PURPLE, anchor: 'middle', font: 'serif' },
    { text: '36', x: 67, y: 55, size: 8, fill: '#fff', anchor: 'middle', font: 'serif' }
  ]
}

// Kodak motion picture film: the round can label, drawn as a square
const VISION_YELLOW = '#f5b324'
const VISION_RED = '#e2231a'

const visionBrand = (size: number, x: number, y: number): BoxLine => ({
  text: [
    { text: 'KODAK', weight: 800, fill: VISION_RED },
    { text: 'VISION3', weight: 600, fill: '#fff' }
  ],
  x,
  y,
  size,
  fill: '#fff',
  anchor: 'middle'
})

const vision3Box = (speed: string, kelvin: string): BoxDesign => ({
  bands: [{ color: VISION_YELLOW, from: 0, to: 1 }],
  bars: [
    { x: 33, y: 5, w: 14, h: 14, color: VISION_RED },
    { x: 0, y: 23, w: 80, h: 9, color: BLACK },
    { x: 6, y: 66.5, w: 68, h: 0.5, color: BLACK }
  ],
  lines: [
    { text: 'K', x: 40, y: 16.5, size: 12, weight: 900, fill: VISION_YELLOW, anchor: 'middle' },
    visionBrand(6, 40, 29.8),
    { text: 'Color Negative Film', x: 40, y: 38.5, size: 4, weight: 500, fill: BLACK, anchor: 'middle' },
    { text: speed, x: 40, y: 58, size: 22, weight: 800, fill: BLACK, anchor: 'middle' },
    { text: 'Process ECN-2', x: 6, y: 64.5, size: 3.6, weight: 600, fill: BLACK },
    { text: `EI ${parseInt(speed)}`, x: 74, y: 64.5, size: 3.6, weight: 600, fill: BLACK, anchor: 'end' },
    { text: kelvin, x: 6, y: 72, size: 3.6, weight: 500, fill: BLACK },
    { text: '35 mm', x: 74, y: 72, size: 3.6, weight: 500, fill: BLACK, anchor: 'end' }
  ]
})

const vision3Face = (speed: string, kelvin: string): Face => ({
  shapes: [
    { d: 'M0 0H44V64H0Z', fill: VISION_YELLOW },
    { d: 'M0 8H44V15.5H0Z', fill: BLACK },
    { d: 'M18 42H26V50H18Z', fill: VISION_RED }
  ],
  lines: [
    visionBrand(4.4, 22, 13.3),
    { text: 'Color Negative Film', x: 22, y: 21, size: 3, weight: 500, fill: BLACK, anchor: 'middle' },
    { text: speed, x: 22, y: 37, size: speed.length > 3 ? 13.5 : 15, weight: 800, fill: BLACK, anchor: 'middle' },
    { text: 'K', x: 22, y: 48.6, size: 7, weight: 900, fill: VISION_YELLOW, anchor: 'middle' },
    { text: `ECN-2 · ${kelvin}`, x: 22, y: 57, size: 3.2, weight: 600, fill: BLACK, anchor: 'middle' }
  ]
})

const vision3 = (speed: string, kelvin: string, aliases: string[]): FilmStock => ({
  id: `vision3-${speed.toLowerCase()}`,
  label: `Vision3 ${speed}`,
  brand: 'Kodak',
  name: `Vision3 ${speed}`,
  body: VISION_YELLOW,
  ink: BLACK,
  holes: false,
  leader: '#5c4b43',
  face: vision3Face(speed, kelvin),
  box: vision3Box(speed, kelvin),
  aliases: [`Vision 3 ${speed}`, ...aliases]
})

// Fujifilm Nexia (APS). The cartridge lies on its side, so the label text reads bottom to top.
const NEXIA_GREEN = '#22ad4b'
const NEXIA_YELLOW = '#f2e45a'
const NEXIA_GREY = '#4d4d4d'
const ring = (cy: number): string => `M12 ${cy}a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0`

const nexiaFace: Face = {
  shapes: [
    { d: 'M0 0H46V60H0Z', fill: '#ecebe6' },
    { d: 'M30 0H46V60H22L30 30Z', fill: NEXIA_GREEN },
    { d: 'M31 2.5H41.5V19H31Z', fill: '#c9a46c' },
    { d: 'M6.5 6H6.9V52H6.5Z', fill: '#8a8a8a' },
    // Exposure indicator: unexposed, partly exposed, fully exposed, processed
    { d: ring(24), fill: 'none', stroke: NEXIA_GREY, strokeWidth: 0.5 },
    { d: 'M12 31.5h5v2a2.5 2.5 0 0 1 -5 0Z', fill: 'none', stroke: NEXIA_GREY, strokeWidth: 0.5 },
    { d: 'M12.5 39l4 4M16.5 39l-4 4', fill: 'none', stroke: NEXIA_GREY, strokeWidth: 0.6 },
    { d: 'M12 47.5h5v5h-5Z', fill: 'none', stroke: NEXIA_GREY, strokeWidth: 0.5 }
  ],
  lines: [
    { text: 'nexia', x: 41, y: 38, size: 10, weight: 700, fill: '#fff', anchor: 'middle', rotate: -90 },
    { text: 'FUJIFILM', x: 45.5, y: 41, size: 3.6, weight: 800, fill: '#fff', anchor: 'middle', rotate: -90 },
    { text: 'FUJICOLOR', x: 31, y: 46, size: 4.2, weight: 800, fill: '#fff', anchor: 'middle', rotate: -90 },
    { text: 'F', x: 40.5, y: 14, size: 9, weight: 800, fill: '#222', anchor: 'middle', rotate: -90, italic: true, font: 'serif' },
    { text: '100', x: 34.5, y: 10.5, size: 3.6, weight: 700, fill: '#222', anchor: 'middle', rotate: -90 },
    { text: '25', x: 27, y: 9, size: 10, weight: 600, fill: NEXIA_GREY, anchor: 'middle', rotate: -90 },
    { text: 'EXP.', x: 27, y: 17.5, size: 2.8, weight: 600, fill: NEXIA_GREY, anchor: 'middle', rotate: -90 },
    { text: 'MEMO', x: 4.8, y: 50, size: 2.6, weight: 600, fill: NEXIA_GREY, anchor: 'middle', rotate: -90 }
  ]
}

const nexiaBox: BoxDesign = {
  bands: [{ color: NEXIA_GREEN, from: 0, to: 1 }],
  shapes: [
    { d: 'M0 4H62L56 18H0Z', fill: '#ececec' },
    { d: 'M4 6.5h9v9h-9Z', fill: '#d6261d' },
    { d: 'M18 36Q40 18 68 22Q44 23 22 38Z', fill: '#5b6fd8' },
    { d: 'M12 58Q14 74 40 66Q22 70 18 56Z', fill: '#f39c1f' }
  ],
  bars: [{ x: 44, y: 65.5, w: 26, h: 6.5, color: '#2f7de1' }],
  lines: [
    { text: 'FUJIFILM', x: 16, y: 15, size: 8.5, weight: 900, fill: BLACK },
    { text: 'ADVANCED', x: 40, y: 44, size: 10, weight: 900, fill: NEXIA_YELLOW, anchor: 'middle', italic: true },
    { text: 'PHOTO SYSTEM', x: 40, y: 49.5, size: 4.6, weight: 800, fill: NEXIA_YELLOW, anchor: 'middle' },
    { text: 'nexia', x: 38, y: 59, size: 10, weight: 700, fill: NEXIA_YELLOW, anchor: 'middle' },
    { text: '25', x: 63, y: 60, size: 6, weight: 700, fill: '#fff', anchor: 'middle' },
    { text: 'EXP.', x: 63, y: 63.8, size: 2.4, weight: 700, fill: '#fff', anchor: 'middle' },
    { text: 'X-TRA', x: 57, y: 70.6, size: 5, weight: 900, fill: '#fff', anchor: 'middle', italic: true },
    { text: 'Film for all occasions', x: 40, y: 77.5, size: 4.2, weight: 800, fill: '#f0f0f0', anchor: 'middle' }
  ]
}

// Fujifilm QuickSnap (写ルンです), a single-use camera
const QS_GREEN = '#1f9a44'
const QS_RED = '#d32f2f'
const QS_GOLD = '#b58a5a'
const circle = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
const rrect = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - 2 * r}q0 ${r} ${-r} ${r}h${2 * r - w}q${-r} 0 ${-r} ${-r}v${2 * r - h}q0 ${-r} ${r} ${-r}Z`

// The green middle of the camera: stripes on the left, viewfinder on top, the lens in the middle
const quickSnapFace: Face = {
  shapes: [
    { d: 'M0 0H80V80H0Z', fill: QS_GREEN },
    { d: 'M3 0H4.4V80H3Z', fill: '#fff' },
    { d: 'M4.4 0H6.8V80H4.4Z', fill: QS_RED },
    { d: 'M6.8 0H8V80H6.8Z', fill: '#fff' },
    { d: 'M8 0H10.2V80H8Z', fill: QS_GOLD },
    { d: 'M10.2 0H11.2V80H10.2Z', fill: '#fff' },
    { d: rrect(29, 3, 24, 15, 2.5), fill: '#1a1a1a' },
    { d: rrect(35.5, 6.5, 11, 7, 1), fill: '#dfe6ea' },
    { d: circle(41, 50, 18), fill: '#1c1c1c' },
    { d: circle(41, 50, 13.5), fill: '#2c2c2c' },
    { d: circle(41, 50, 7.5), fill: '#111' },
    { d: circle(41, 50, 4.5), fill: '#2e3846' },
    { d: circle(39.3, 48.3, 1.4), fill: '#9db2c2' },
    { d: 'M68 41l-2 3.5h1.6l-1 3.5 3-4.5h-1.7l1.1-2.5Z', fill: '#fff' }
  ],
  lines: [
    { text: 'FUJIFILM', x: 51, y: 28, size: 5, weight: 800, fill: '#fff' },
    { text: 'ON', x: 67.5, y: 53, size: 3.6, weight: 700, fill: '#fff', anchor: 'middle' },
    { text: 'OFF', x: 67.5, y: 63, size: 3.6, weight: 700, fill: '#fff', anchor: 'middle' },
    { text: '写ルンです', x: 54, y: 76, size: 5.5, weight: 700, fill: '#fff', anchor: 'middle', italic: true }
  ]
}

const quickSnapBox: BoxDesign = {
  bands: [
    { color: '#fff', from: 0, to: 0.19 },
    { color: QS_GREEN, from: 0.19, to: 1 }
  ],
  shapes: [
    // The camera drawn on the box
    { d: rrect(4, 42, 34, 27, 4), fill: '#1c1c1c' },
    { d: rrect(7, 45.5, 7.5, 9.5, 1), fill: '#e6e6e6' },
    { d: circle(26, 58, 7.5), fill: '#333' },
    { d: circle(26, 58, 4), fill: '#111' },
    { d: 'M4 71H38V72.2H4Z', fill: QS_RED },
    { d: 'M4 73H38V74.2H4Z', fill: QS_GOLD }
  ],
  lines: [
    { text: 'FUJIFILM', x: 40, y: 11.5, size: 9.5, weight: 800, fill: BLACK, anchor: 'middle' },
    { text: 'FILM WITH LENS', x: 6, y: 22.5, size: 3.4, weight: 700, fill: '#fff' },
    { text: '135フィルム使用', x: 6, y: 27.5, size: 3.2, weight: 600, fill: '#fff' },
    { text: '感度400', x: 6, y: 32, size: 3.2, weight: 600, fill: '#fff' },
    { text: '3mフラッシュ', x: 6, y: 36.5, size: 3.2, weight: 600, fill: '#fff' },
    { text: '写ルンです', x: 47, y: 50, size: 12, weight: 900, fill: '#fff', anchor: 'middle', italic: true, rotate: 90 },
    { text: 'FUJICOLOR', x: 68, y: 36, size: 4.6, weight: 800, fill: '#fff', anchor: 'middle', rotate: 90 },
    { text: '27枚撮', x: 6, y: 79, size: 5, weight: 800, fill: '#fff' }
  ]
}

// Fujifilm 400: white label between two green strips, text read top to bottom.
// With rotate: 90 the letter tops point right, so x is the left edge of each line.
const FUJI400_GREEN = '#1f9a44'
const FUJI400_BLUE = '#2a64c4'

const fuji400Face: Face = {
  shapes: [
    { d: 'M0 0H44V64H0Z', fill: '#fff' },
    { d: 'M0 0H10V64H0Z', fill: FUJI400_GREEN },
    { d: 'M33 0H44V64H33Z', fill: FUJI400_GREEN },
    { d: 'M15.5 9H20.5V55H15.5Z', fill: BLACK }
  ],
  lines: [
    { text: 'FUJIFILM', x: 35, y: 32, size: 8, weight: 800, fill: '#fff', anchor: 'middle', rotate: 90 },
    { text: 'ISO', x: 3.5, y: 12, size: 2.6, weight: 700, fill: '#fff', anchor: 'middle', rotate: 90 },
    { text: '400', x: 2.5, y: 25, size: 7, weight: 800, fill: '#fff', anchor: 'middle', rotate: 90 },
    { text: 'EXP 36', x: 3, y: 46, size: 4, weight: 800, fill: '#fff', anchor: 'middle', rotate: 90 },
    { text: '400', x: 22, y: 32, size: 11, weight: 800, fill: BLACK, anchor: 'middle', rotate: 90 },
    { text: 'FILM FOR COLOR PRINTS', x: 17, y: 32, size: 3.2, weight: 700, fill: '#fff', anchor: 'middle', rotate: 90 },
    { text: 'CN-16 · C-41 · ISO 400', x: 13, y: 32, size: 2.4, weight: 600, fill: BLACK, anchor: 'middle', rotate: 90 },
    { text: 'CH-36 · ISO 400/27°', x: 10.6, y: 32, size: 2.4, weight: 600, fill: BLACK, anchor: 'middle', rotate: 90 }
  ]
}

const fuji400Box: BoxDesign = {
  bands: [{ color: FUJI400_GREEN, from: 0, to: 1 }],
  shapes: [
    { d: 'M4 8H76V26L4 32Z', fill: '#fff' },
    { d: 'M4 32L76 26V66H4Z', fill: FUJI400_BLUE },
    { d: 'M4 32L76 26', fill: 'none', stroke: '#f5c400', strokeWidth: 0.8 }
  ],
  lines: [
    { text: 'FUJIFILM', x: 40, y: 21, size: 10, weight: 800, fill: BLACK, anchor: 'middle' },
    { text: '400', x: 40, y: 57, size: 26, weight: 800, fill: '#fff', anchor: 'middle', italic: true },
    { text: 'FILM FOR COLOR PRINTS', x: 40, y: 74, size: 4, weight: 600, fill: '#fff', anchor: 'middle' }
  ]
}

// Fujicolor Natura 1600 (Japan): white box with a pastel rainbow arc and gold name, mint canister
const NATURA_MINT = '#b9dfc6'
const NATURA_GREEN = '#1f8a3c'
const NATURA_GOLD = '#a88850'
const NATURA_PASTELS = ['#bfe3c6', '#d6e6b4', '#f3dfb0', '#f0c3cf', '#cdbbe6', '#b5cdee', '#b4e2da', '#c4e6c0']

// The NP mark: a leaf with pointed ends, w wide, centered on (cx, cy)
const leaf = (cx: number, cy: number, w: number): string =>
  `M${cx - w / 2} ${cy + w * 0.08}Q${cx - w * 0.12} ${cy - w * 0.55} ${cx + w / 2} ${cy - w * 0.08}` +
  `Q${cx + w * 0.12} ${cy + w * 0.55} ${cx - w / 2} ${cy + w * 0.08}Z`

const naturaFace: Face = {
  shapes: [
    { d: 'M0 0H44V64H0Z', fill: NATURA_MINT },
    { d: leaf(11, 51.5, 13), fill: BLACK },
    { d: 'M20.5 50.5H41V54.5H20.5Z', fill: 'none', stroke: BLACK, strokeWidth: 0.5 },
    { d: 'M32 50.5V54.5', fill: 'none', stroke: BLACK, strokeWidth: 0.5 }
  ],
  lines: [
    { text: 'FUJICOLOR', x: 3, y: 11, size: 5.6, weight: 600, fill: NATURA_GREEN, font: 'flare' },
    { text: 'NATURA', x: 3, y: 23, size: 9.6, fill: NATURA_GREEN, font: 'flare' },
    { text: '1600', x: 3, y: 32, size: 9.6, fill: NATURA_GREEN, font: 'flare' },
    { text: 'FUJIFILM', x: 41, y: 46, size: 4.8, weight: 800, fill: BLACK, anchor: 'end' },
    { text: 'PROCESS', x: 41, y: 49.3, size: 2.3, weight: 700, fill: BLACK, anchor: 'end' },
    { text: 'NP', x: 11, y: 53.2, size: 5, weight: 700, fill: NATURA_MINT, anchor: 'middle', font: 'flare' },
    { text: 'CN-16', x: 26.2, y: 53.6, size: 3, weight: 700, fill: BLACK, anchor: 'middle' },
    { text: 'C-41', x: 36.5, y: 53.6, size: 3, weight: 700, fill: BLACK, anchor: 'middle' },
    { text: 'FILM FOR COLOR PRINTS', x: 22, y: 59.4, size: 2.8, weight: 600, fill: BLACK, anchor: 'middle' }
  ]
}

const naturaBox: BoxDesign = {
  bands: [{ color: '#fbfaf7', from: 0, to: 1 }],
  shapes: [
    // Slanted pastel stripes; the white area below cuts them to an arc
    ...NATURA_PASTELS.map((fill, i) => ({ d: `M${i * 12 - 8} 0H${i * 12 + 4.2}L${i * 12 - 3.8} 20H${i * 12 - 16}Z`, fill })),
    { d: 'M0 3Q40 28 80 3V80H0Z', fill: '#fbfaf7' },
    { d: leaf(67, 52, 15), fill: NATURA_GREEN },
    // Film strip coming out of a small canister
    { d: 'M44 63H69V72H44Z', fill: NATURA_GREEN },
    { d: 'M45 64H69M45 71H69', fill: 'none', stroke: '#fff', strokeWidth: 0.8 },
    { d: 'M70 62H75.5V73H70Z', fill: '#fff', stroke: NATURA_GREEN, strokeWidth: 0.9 },
    { d: 'M71.5 60.2H74V62H71.5Z', fill: NATURA_GREEN }
  ],
  lines: [
    { text: 'FUJICOLOR', x: 5, y: 27, size: 8, weight: 600, fill: NATURA_GREEN, font: 'flare' },
    { text: 'NATURA', x: 5, y: 41, size: 16, fill: NATURA_GOLD, font: 'flare' },
    { text: '1600', x: 5, y: 54, size: 13, fill: NATURA_GOLD, font: 'flare' },
    { text: 'NP', x: 67, y: 54, size: 6, weight: 700, fill: '#fff', anchor: 'middle', font: 'flare' },
    { text: '36', x: 5, y: 72, size: 9, weight: 700, fill: '#4a4a4a' },
    { text: '枚撮', x: 17, y: 72, size: 5, weight: 500, fill: '#4a4a4a' },
    { text: 'Color Film', x: 56.5, y: 69, size: 4.2, weight: 700, fill: '#fff', anchor: 'middle' }
  ]
}

// Eastman Double-X: black text on a plain yellow can label
const EASTMAN_YELLOW = '#f3c73c'

const doubleXBox: BoxDesign = {
  bands: [{ color: EASTMAN_YELLOW, from: 0, to: 1 }],
  shapes: [{ d: 'M8 53H72V67H8ZM8 60H72M27 53V67M50 53V67', fill: 'none', stroke: BLACK, strokeWidth: 0.5 }],
  lines: [
    { text: 'EASTMAN', x: 40, y: 21, size: 14, weight: 800, fill: BLACK, anchor: 'middle' },
    {
      text: [
        { text: 'Double-X', weight: 700 },
        { text: 'Negative Film', weight: 400 }
      ],
      x: 40,
      y: 30,
      size: 6.6,
      fill: BLACK,
      anchor: 'middle'
    },
    { text: '5222', x: 40, y: 44.5, size: 15, weight: 800, fill: BLACK, anchor: 'middle' },
    { text: 'Process D-96', x: 8, y: 51, size: 3.4, weight: 700, fill: BLACK },
    { text: '3200 K', x: 17.5, y: 58, size: 3.4, weight: 600, fill: BLACK, anchor: 'middle' },
    { text: 'EI 200/24°', x: 61, y: 58, size: 3.4, weight: 600, fill: BLACK, anchor: 'middle' },
    { text: 'Daylight', x: 17.5, y: 65, size: 3.4, weight: 600, fill: BLACK, anchor: 'middle' },
    { text: 'EI 250/25°', x: 61, y: 65, size: 3.4, weight: 600, fill: BLACK, anchor: 'middle' },
    { text: '35 mm', x: 8, y: 74, size: 3.8, weight: 700, fill: BLACK },
    { text: '122 m (400 ft)', x: 72, y: 74, size: 3.8, weight: 700, fill: BLACK, anchor: 'end' }
  ]
}

const doubleXFace: Face = {
  shapes: [
    { d: 'M0 0H44V64H0Z', fill: EASTMAN_YELLOW },
    { d: 'M4 45H40V52H4ZM22 45V52', fill: 'none', stroke: BLACK, strokeWidth: 0.4 }
  ],
  lines: [
    { text: 'EASTMAN', x: 22, y: 14, size: 7.3, weight: 800, fill: BLACK, anchor: 'middle' },
    { text: 'Double-X', x: 22, y: 22, size: 6.6, weight: 700, fill: BLACK, anchor: 'middle' },
    { text: 'Negative Film', x: 22, y: 27, size: 4.4, weight: 400, fill: BLACK, anchor: 'middle' },
    { text: '5222', x: 22, y: 41, size: 13, weight: 800, fill: BLACK, anchor: 'middle' },
    { text: 'D-96', x: 13, y: 49.7, size: 3.4, weight: 700, fill: BLACK, anchor: 'middle' },
    { text: 'EI 250', x: 31, y: 49.7, size: 3.4, weight: 700, fill: BLACK, anchor: 'middle' },
    { text: '35 mm', x: 22, y: 58, size: 3.4, weight: 600, fill: BLACK, anchor: 'middle' }
  ]
}

// Fujifilm motion picture film: the round can labels, drawn as a square
const CINE_GOLD = '#b59a5b'
const CINE_RED = '#d8232a'

// Eterna Vivid: black top with a glowing corner, white batch strip, gold bottom
const eternaVividBox = (speed: string, code: string, kelvin: string, glow: string): BoxDesign => ({
  bands: [
    { color: '#17120f', from: 0, to: 0.58 },
    { color: '#f4f2ee', from: 0.58, to: 0.72 },
    { color: CINE_GOLD, from: 0.72, to: 1 }
  ],
  shapes: [
    { d: 'M67 0H80V38H53Z', fill: glow },
    { d: 'M57.8 25H80V30H55.9Z', fill: '#ee8a22' },
    { d: 'M55.9 30H80V38H53Z', fill: '#f6d32f' }
  ],
  bars: [{ x: 22, y: 62, w: 15, h: 7, color: BLACK }],
  lines: [
    { text: 'FUJIFILM', x: 40, y: 11, size: 7.5, weight: 800, fill: '#fff', anchor: 'middle' },
    { text: 'FUJICOLOR NEGATIVE FILM', x: 6, y: 18.5, size: 3.4, weight: 700, fill: '#fff' },
    { text: 'ETERNA', x: 5, y: 32, size: 14, fill: '#d2b26c', font: 'flare' },
    {
      text: [
        { text: 'Vivid', fill: '#f0c04a' },
        { text: speed, fill: glow }
      ],
      x: 5.5,
      y: 45,
      size: 9.6,
      weight: 600,
      fill: '#fff'
    },
    { text: '122m (400)', x: 40, y: 53.8, size: 4.5, weight: 500, fill: '#444', anchor: 'middle' },
    { text: '35mm', x: 6, y: 67.2, size: 4.8, weight: 700, fill: BLACK },
    { text: code, x: 29.5, y: 67.2, size: 4.8, weight: 800, fill: '#fff', anchor: 'middle' },
    { text: kelvin, x: 40, y: 67.2, size: 4.4, weight: 600, fill: BLACK },
    { text: `E.I.${parseInt(speed)}`, x: 75, y: 67.2, size: 4.4, weight: 700, fill: BLACK, anchor: 'end' },
    { text: 'PROCESS ECN-2', x: 40, y: 75.5, size: 3.4, weight: 700, fill: BLACK, anchor: 'middle' }
  ]
})

const eternaVividFace = (speed: string, code: string, kelvin: string, glow: string): Face => ({
  shapes: [
    { d: 'M0 0H44V64H0Z', fill: '#17120f' },
    { d: 'M37 0H44V29H29Z', fill: glow },
    { d: 'M31.8 19H44V23H30.7Z', fill: '#ee8a22' },
    { d: 'M30.7 23H44V29H29Z', fill: '#f6d32f' },
    { d: 'M0 40H44V64H0Z', fill: CINE_GOLD },
    { d: 'M0 38.5H44V40H0Z', fill: '#f4f2ee' },
    { d: 'M12 43H32V51H12Z', fill: BLACK }
  ],
  lines: [
    { text: 'FUJIFILM', x: 3, y: 10, size: 5, weight: 800, fill: '#fff' },
    { text: 'ETERNA', x: 2.5, y: 23, size: 7.9, fill: '#d2b26c', font: 'flare' },
    {
      text: [
        { text: 'Vivid', fill: '#f0c04a' },
        { text: speed, fill: glow }
      ],
      x: 22,
      y: 35.5,
      size: 7.4,
      weight: 600,
      fill: '#fff',
      anchor: 'middle'
    },
    { text: code, x: 22, y: 49.3, size: 6.4, weight: 800, fill: '#fff', anchor: 'middle' },
    { text: `35mm · ${kelvin}`, x: 22, y: 57.5, size: 3.6, weight: 700, fill: BLACK, anchor: 'middle' }
  ]
})

const eternaVivid = (speed: string, print: string, code: string, kelvin: string, glow: string, aliases: string[] = []): FilmStock => ({
  id: `eterna-vivid-${speed.toLowerCase()}`,
  label: `Eterna Vivid ${speed}`,
  brand: 'Fujifilm',
  name: `Eterna Vivid ${speed}`,
  body: '#17120f',
  ink: '#fff',
  holes: false,
  leader: '#5c4b43',
  face: eternaVividFace(print, code, kelvin, glow),
  box: eternaVividBox(print, code, kelvin, glow),
  // 85xx is the 35 mm film, 86xx the same film in 16 mm
  aliases: [
    code,
    code.replace(/^85/, '86'),
    ...[speed, String(parseInt(speed))].flatMap((s) => [`Vivid ${s}`, `Eterna Vivid ${s}`, `Fuji Eterna Vivid ${s}`]),
    `Eterna Vivid ${speed} ${code}`,
    ...aliases
  ]
})

// Reala 500D: gold, green / black, red, silver, black, white, gold and black bands
const REALA_GREEN = '#2f9e44'
const REALA_RED = '#dc3a2a'
const REALA_SILVER = '#c9cacd'

const realaBox: BoxDesign = {
  bands: [
    { color: CINE_GOLD, from: 0, to: 0.13 },
    { color: BLACK, from: 0.13, to: 0.27 },
    { color: REALA_RED, from: 0.27, to: 0.33 },
    { color: REALA_SILVER, from: 0.33, to: 0.55 },
    { color: BLACK, from: 0.55, to: 0.64 },
    { color: '#f1f1ef', from: 0.64, to: 0.75 },
    { color: CINE_GOLD, from: 0.75, to: 0.88 },
    { color: BLACK, from: 0.88, to: 1 }
  ],
  shapes: [{ d: 'M0 10.4H49L43 21.6H0Z', fill: REALA_GREEN }],
  lines: [
    { text: '8592', x: 27, y: 8.6, size: 8, weight: 700, fill: BLACK, anchor: 'middle' },
    { text: 'E.I.500', x: 40, y: 8, size: 4.6, weight: 700, fill: BLACK },
    { text: 'FUJIFILM', x: 6, y: 18.4, size: 6.6, weight: 800, fill: '#fff' },
    { text: 'SUPER', x: 49, y: 17, size: 5, weight: 800, fill: '#fff', italic: true },
    { text: 'SERIES', x: 48.5, y: 20.8, size: 3, weight: 700, fill: '#fff', italic: true },
    { text: 'F', x: 67, y: 20, size: 10, weight: 800, fill: '#fff', italic: true },
    { text: 'FUJICOLOR NEGATIVE FILM', x: 40, y: 25.4, size: 3.4, weight: 700, fill: '#fff', anchor: 'middle' },
    {
      text: [
        { text: 'REALA', weight: 800 },
        { text: '500D', weight: 500 }
      ],
      x: 40,
      y: 38.8,
      size: 11.6,
      fill: REALA_RED,
      anchor: 'middle',
      italic: true
    },
    { text: '4th Color Layer Technology', x: 40, y: 49.2, size: 4.6, weight: 600, fill: '#d2b26c', anchor: 'middle', italic: true },
    { text: '122m (400)', x: 40, y: 57.2, size: 4.5, weight: 500, fill: '#444', anchor: 'middle' },
    { text: '35mm', x: 8, y: 67.4, size: 6, weight: 700, fill: BLACK },
    { text: 'DAYLIGHT / TAGESLICHT', x: 73, y: 67, size: 3.6, weight: 600, fill: BLACK, anchor: 'end' },
    { text: 'PROCESS ECN-2', x: 40, y: 76.6, size: 3.6, weight: 700, fill: '#fff', anchor: 'middle' }
  ]
}

const realaFace: Face = {
  shapes: [
    { d: 'M0 0H44V64H0Z', fill: REALA_SILVER },
    { d: 'M0 0H44V13H0Z', fill: BLACK },
    { d: 'M0 0H33L29 13H0Z', fill: REALA_GREEN },
    { d: 'M0 13H44V16H0Z', fill: REALA_RED },
    { d: 'M0 39H44V45H0Z', fill: BLACK },
    { d: 'M0 45H44V64H0Z', fill: CINE_GOLD }
  ],
  lines: [
    { text: 'FUJIFILM', x: 3, y: 10, size: 5, weight: 800, fill: '#fff' },
    { text: 'F', x: 37, y: 11, size: 8, weight: 800, fill: '#fff', anchor: 'middle', italic: true },
    { text: 'REALA', x: 22, y: 27, size: 11, weight: 800, fill: REALA_RED, anchor: 'middle', italic: true },
    { text: '500D', x: 22, y: 36.5, size: 9, weight: 500, fill: REALA_RED, anchor: 'middle' },
    { text: '4th Color Layer', x: 22, y: 43.3, size: 3.8, weight: 600, fill: '#d2b26c', anchor: 'middle', italic: true },
    { text: '8592', x: 22, y: 53.3, size: 8, weight: 700, fill: BLACK, anchor: 'middle' },
    { text: '35mm · DAYLIGHT', x: 22, y: 58.8, size: 3.4, weight: 700, fill: BLACK, anchor: 'middle' }
  ]
}

const CINESTILL_PURPLE = '#6c45c2'
const LAVENDER = '#efe9ff'

// Colors are close to the real canisters and boxes, not exact
export const STOCKS: FilmStock[] = [
  { id: 'cinestill-800t', label: 'CineStill 800T', brand: 'CineStill', name: '800T', body: '#d8432f', ink: '#fff', box: cinestillBox('#d8302a', '800T', 'color film for low light'), aliases: ['800T'] },
  { id: 'cinestill-50d', label: 'CineStill 50D', brand: 'CineStill', name: '50D', body: '#3b82c4', ink: '#fff', box: cinestillBox('#3b82c4', '50D', 'color film for daylight'), aliases: ['50D'] },
  { id: 'cinestill-400d', label: 'CineStill 400D', brand: 'CineStill', name: '400D', body: CINESTILL_PURPLE, ink: LAVENDER, nameFirst: true, box: cinestillBox(CINESTILL_PURPLE, '400D', 'versatile color film for daylight', true, LAVENDER), aliases: ['400D', '400Dynamic', 'CineStill 400Dynamic'] },
  { id: 'portra-160', label: 'Portra 160', brand: 'Kodak', name: 'Portra 160', ...PORTRA, box: portraBox('160') },
  { id: 'portra-400', label: 'Portra 400', brand: 'Kodak', name: 'Portra 400', ...PORTRA, box: portraBox('400') },
  { id: 'portra-800', label: 'Portra 800', brand: 'Kodak', name: 'Portra 800', ...PORTRA, box: portraBox('800') },
  { id: 'gold-200', label: 'Gold 200', brand: 'Kodak', name: 'Gold 200', ...kodakConsumer('200'), box: kodakBox('#9a2c92', 'Gold', 'FILM FOR COLOR PRINTS', '200'), aliases: ['Kodak Gold', 'Kodak 200'] },
  { id: 'ektar-100', label: 'Ektar 100', brand: 'Kodak', name: 'Ektar 100', body: '#f6c11c', ink: '#fff', band: '#e2621f' },
  { id: 'ultramax-400', label: 'UltraMax 400', brand: 'Kodak', name: 'UltraMax 400', ...kodakConsumer('400'), box: kodakBox('#3d7cb6', 'UltraMax', 'COLOR NEGATIVE FILM', '400'), aliases: ['Ultramax', 'Kodak 400'] },
  { id: 'tri-x-400', label: 'Tri-X 400', brand: 'Kodak', name: 'Tri-X 400', body: '#f4f4f2', ink: BLACK, holes: false, leader: '#6e6e6e', face: triXFace, box: triXBox, aliases: ['Tri-X', 'TX400', '400TX', 'Kodak 400TX', '400 TX'] },
  { id: 'hp5-plus', label: 'HP5 Plus', brand: 'Ilford', name: 'HP5 Plus', body: '#f3f3f3', ink: BLACK, holes: false, leader: '#6e6e6e', vertical: { style: 'ilford', brand: 'ILFORD', sub: 'BLACK & WHITE FILM', big: 'HP5', accent: ILFORD_GREEN, tag: 'PLUS', speed: '400' }, box: hp5Box, aliases: ['HP5', 'HP5+', 'HP5 Plus 400', 'HP5 400'] },
  vision3('500T', '3200 K', ['500T', 'Kodak 500T', '5219', '7219']),
  vision3('250D', '5600 K', ['250D', 'Kodak 250D', '5207', '7207']),
  vision3('200T', '3200 K', ['200T', 'Kodak 200T', '5213', '7213']),
  // Plain "50D" stays with CineStill 50D
  vision3('50D', '5600 K', ['Kodak 50D', '5203', '7203']),
  { id: 'fujifilm-400', label: 'Fujifilm 400', brand: 'Fujifilm', name: '400', body: '#fff', ink: BLACK, holes: false, face: fuji400Face, box: fuji400Box, aliases: ['Fuji 400', 'Fujicolor 400', 'Fujifilm 400 Speed Film'] },
  { id: 'natura-1600', label: 'Natura 1600', brand: 'Fujifilm', name: 'Natura 1600', body: NATURA_MINT, ink: NATURA_GREEN, holes: false, leader: '#94583a', face: naturaFace, box: naturaBox, aliases: ['Natura', 'Fuji Natura', 'Fuji Natura 1600', 'Fujicolor Natura', 'Fujicolor Natura 1600', 'ナチュラ1600'] },
  { id: 'double-x', label: 'Double-X', brand: 'Kodak', name: 'Double-X', body: EASTMAN_YELLOW, ink: BLACK, holes: false, leader: '#6e6e6e', face: doubleXFace, box: doubleXBox, aliases: ['Eastman Double-X', 'Double-X 5222', 'Eastman Double-X 5222', 'Kodak Double-X 5222', 'Eastman 5222', 'Kodak 5222', '5222', '7222'] },
  eternaVivid('160T', '160', '8543', '3200K', '#e8641f'),
  eternaVivid('250D', '250D', '8546', '5500K', '#e8501f'),
  // Plain "Eterna Vivid" picks the 500T
  eternaVivid('500T', '500', '8547', '3200K', CINE_RED, ['Eterna Vivid', 'Fuji Eterna Vivid']),
  // Not plain "Reala": that is also the name of a different film, Superia Reala 100
  { id: 'reala-500d', label: 'Reala 500D', brand: 'Fujifilm', name: 'Reala 500D', body: REALA_SILVER, ink: REALA_RED, holes: false, leader: '#5c4b43', face: realaFace, box: realaBox, aliases: ['Fuji Reala 500D', 'Reala 500', 'Reala 500D 8592', 'Reala 8592', 'Reala 8592 500D', '500D', '8592', '8692'] },
  { id: 'quicksnap', label: 'QuickSnap', brand: 'Fujifilm', name: 'QuickSnap', format: 'camera', body: QS_GREEN, ink: '#fff', face: quickSnapFace, box: quickSnapBox, aliases: ['写ルンです', 'Utsurundesu', 'Fuji QuickSnap', 'QuickSnap Flash 400', 'Dispo', 'Disposable'] },
  { id: 'nexia', label: 'Nexia', brand: 'Fujifilm', name: 'Nexia', format: 'aps', body: NEXIA_GREEN, ink: '#fff', face: nexiaFace, box: nexiaBox, aliases: ['Fuji Nexia', 'Fujicolor Nexia', 'Nexia 100', 'Nexia 200', 'Nexia 400', 'APS'] },
  { id: 'superia-premium-400', label: 'Superia Premium 400', brand: 'Fujifilm', name: 'Superia Premium 400', body: FUJI_PURPLE, ink: '#fff', holes: false, leader: '#94583a', face: superiaFace, box: superiaBox, aliases: ['Superia 400', 'Fuji Superia 400', 'Fuji Superia Premium 400', 'Superia Premium', 'Superia'] }
]

// "Kodak Portra 400", "portra-400" and "Portra400" all match the same stock.
// Letters of any script count, so Japanese names like 写ルンです work too.
const key = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}+]/gu, '')

const byKey = new Map<string, FilmStock>()
for (const s of STOCKS) {
  for (const name of [s.label, `${s.brand} ${s.name}`, `${s.brand} ${s.label}`, ...(s.aliases ?? [])]) {
    byKey.set(key(name), s)
  }
}

/** True when what the user typed is part of any name of the stock ("port", "kodak 4", "hp5") */
export function stockMatches(stock: FilmStock, query: string): boolean {
  const q = key(query)
  if (!q) return true
  const names = [stock.label, `${stock.brand} ${stock.name}`, ...(stock.aliases ?? [])]
  return names.some((n) => key(n).includes(q))
}

export const stockOf = (label: string): FilmStock | undefined => byKey.get(key(label))

/** The first label that names a film stock decides the canister */
export function stockFor(labels?: string[]): FilmStock | undefined {
  for (const l of labels ?? []) {
    const s = stockOf(l)
    if (s) return s
  }
  return undefined
}
