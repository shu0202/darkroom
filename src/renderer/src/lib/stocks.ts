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
  /** Text runs along the canister, like on Kodak Professional stocks */
  vertical?: { brand: string; sub: string }
  /** Film leader color. Default is a light brown. */
  leader?: string
  /** Sprocket-hole pattern on the body (sticker look). Default true. */
  holes?: boolean
  /** Other label spellings that also pick this stock */
  aliases?: string[]
}

const BLACK = '#1c1c1c'

const PORTRA = {
  body: '#2b2b2b',
  ink: '#f2f2f2',
  stripe: '#f0a628',
  vertical: { brand: 'Kodak Professional', sub: 'Color Negative Film' },
  holes: false,
  leader: '#a4521f'
}

// Colors are close to the real canisters, not exact
export const STOCKS: FilmStock[] = [
  { id: 'cinestill-800t', label: 'CineStill 800T', brand: 'CineStill', name: '800T', body: '#d8432f', ink: '#fff', aliases: ['800T'] },
  { id: 'cinestill-50d', label: 'CineStill 50D', brand: 'CineStill', name: '50D', body: '#3b82c4', ink: '#fff', aliases: ['50D'] },
  { id: 'cinestill-400d', label: 'CineStill 400D', brand: 'CineStill', name: '400D', body: '#ec8a2c', ink: '#fff', aliases: ['400D'] },
  { id: 'portra-160', label: 'Portra 160', brand: 'Kodak', name: 'Portra 160', ...PORTRA },
  { id: 'portra-400', label: 'Portra 400', brand: 'Kodak', name: 'Portra 400', ...PORTRA },
  { id: 'portra-800', label: 'Portra 800', brand: 'Kodak', name: 'Portra 800', ...PORTRA },
  { id: 'gold-200', label: 'Gold 200', brand: 'Kodak', name: 'Gold 200', body: '#f6c11c', ink: '#fff', band: '#cf3328' },
  { id: 'ektar-100', label: 'Ektar 100', brand: 'Kodak', name: 'Ektar 100', body: '#f6c11c', ink: '#fff', band: '#e2621f' },
  { id: 'ultramax-400', label: 'UltraMax 400', brand: 'Kodak', name: 'UltraMax 400', body: '#f6c11c', ink: '#fff', band: '#2c5bb0' },
  { id: 'tri-x-400', label: 'Tri-X 400', brand: 'Kodak', name: 'Tri-X 400', body: '#f4c400', ink: '#f4c400', band: BLACK, aliases: ['Tri-X', 'TX400'] },
  { id: 'hp5-plus', label: 'HP5 Plus', brand: 'Ilford', name: 'HP5 Plus', body: '#efefef', ink: '#fff', band: BLACK, aliases: ['HP5', 'HP5+', 'HP5 Plus 400', 'HP5 400'] },
  { id: 'superia-400', label: 'Superia 400', brand: 'Fujifilm', name: 'Superia 400', body: '#2e9455', ink: '#fff', aliases: ['Fuji Superia 400'] }
]

// "Kodak Portra 400", "portra-400" and "Portra400" all match the same stock
const key = (s: string): string => s.toLowerCase().replace(/[^a-z0-9+]/g, '')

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

export const stockOf =(label: string): FilmStock | undefined => byKey.get(key(label))

/** The first label that names a film stock decides the canister */
export function stockFor(labels?: string[]): FilmStock | undefined {
  for (const l of labels ?? []) {
    const s = stockOf(l)
    if (s) return s
  }
  return undefined
}
