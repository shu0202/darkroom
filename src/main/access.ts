import path from 'node:path'

// The renderer may only read files below folders the user picked in a dialog
const roots = new Set<string>()

export function allowRoot(dir: string): string {
  const abs = path.resolve(dir)
  roots.add(abs)
  return abs
}

export function rootFor(target: string): string | null {
  const abs = path.resolve(target)
  let best: string | null = null
  for (const root of roots) {
    const rel = path.relative(root, abs)
    const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
    // Prefer the deepest root, so breadcrumbs start at the folder the user opened last
    if (inside && (!best || root.length > best.length)) best = root
  }
  return best
}

export function assertAllowed(target: unknown): string {
  if (typeof target !== 'string' || !target) throw new Error('Invalid path')
  const abs = path.resolve(target)
  if (!rootFor(abs)) throw new Error('Path is outside the opened folders')
  return abs
}
