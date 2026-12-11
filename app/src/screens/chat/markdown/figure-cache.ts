// Figures already drawn (diagram.tsx), counted by size rather than by number (S-02b round 1): a figure can be up to
// MAX_SVG characters (diagram-protocol.ts), so a count alone could hold tens of megabytes. Oldest out first. And each
// figure's size for the tab, so a figure drawing again (a chat opened again, a reload) holds its box (`figureSizes`).

/** How many characters of figures the cache holds at most: about four of the largest, or hundreds of usual ones. */
export const FIGURE_CACHE_CHARS = 8_000_000

/** A cache of figures by key, holding at most `maxChars` characters of them (the newest alone if it is bigger). */
export function figureCache(maxChars = FIGURE_CACHE_CHARS) {
  const figures = new Map<string, string>()
  let chars = 0
  return {
    get: (key: string) => figures.get(key),
    set(key: string, svg: string) {
      const old = figures.get(key)
      if (old !== undefined) {
        chars -= old.length
        figures.delete(key)
      }
      figures.set(key, svg)
      chars += svg.length
      for (const [oldest, figure] of figures) {
        if (chars <= maxChars || figures.size === 1) break
        figures.delete(oldest)
        chars -= figure.length
      }
    },
    /** How many figures, and how many characters of them, it holds. */
    get size() { return { figures: figures.size, chars } },
  }
}

/** A figure's natural size in CSS pixels (its svg's own width and height). */
export interface FigureSize { w: number; h: number }

/** The figure's natural size, from its root's own width and height (tidySvg sets both from the viewBox); undefined without both. */
export function figureSizeOf(svg: string): FigureSize | undefined {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0] ?? ''
  const w = Number(/\swidth="([\d.]+)"/.exec(root)?.[1] ?? 0)
  const h = Number(/\sheight="([\d.]+)"/.exec(root)?.[1] ?? 0)
  return w > 0 && h > 0 ? { w, h } : undefined
}

/** How many figure sizes the tab keeps; past it the oldest go first. */
export const FIGURE_SIZES_KEPT = 500
/** The sizes' one entry in the tab's session storage. */
export const FIGURE_SIZES_KEY = 'inhouse.figure-sizes'

/**
 * A short hash of a figure's key (cyrb53): the sizes are kept by it, so no diagram source is stored. Two figures sharing
 * one only reserve the other's box while drawing; the figure itself is never taken from it.
 */
export function figureHash(key: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

const isSize = (v: unknown): v is [string, number, number] =>
  Array.isArray(v) && v.length === 3 && typeof v[0] === 'string' && typeof v[1] === 'number' && v[1] > 0 && typeof v[2] === 'number' && v[2] > 0

/**
 * Each figure's size by its key, kept for the tab (session storage, so a reload still knows it), so a figure drawing
 * again reserves its own box. Holds only a hash of each key and two numbers. A storage that can't be read or written
 * (full, or turned off) leaves the sizes in this page only: a box reserved is a nicety, never worth an error on screen.
 */
export function figureSizes(storage: Pick<Storage, 'getItem' | 'setItem'> | null, kept = FIGURE_SIZES_KEPT) {
  const sizes = new Map<string, FigureSize>()
  let raw: string | null = null
  try { raw = storage?.getItem(FIGURE_SIZES_KEY) ?? null } catch (e) { console.warn('Inhouse: could not read the diagram sizes kept for this tab.', e) }
  if (raw !== null) {
    let parsed: unknown = null
    try { parsed = JSON.parse(raw) } catch (e) { console.warn('Inhouse: the diagram sizes kept for this tab are not JSON; starting over.', e) }
    if (Array.isArray(parsed)) for (const v of parsed) if (isSize(v)) sizes.set(v[0], { w: v[1], h: v[2] })
  }
  return {
    get: (key: string): FigureSize | undefined => sizes.get(figureHash(key)),
    set(key: string, size: FigureSize) {
      const hash = figureHash(key)
      const old = sizes.get(hash)
      sizes.delete(hash)
      sizes.set(hash, size)
      // The same size drawn again: newest now, kept with the next size that changes (no write per draw).
      if (old && old.w === size.w && old.h === size.h) return
      for (const oldest of sizes.keys()) {
        if (sizes.size <= kept) break
        sizes.delete(oldest)
      }
      try { storage?.setItem(FIGURE_SIZES_KEY, JSON.stringify([...sizes].map(([k, s]) => [k, s.w, s.h]))) } catch (e) { console.warn('Inhouse: could not keep the diagram sizes for this tab.', e) }
    },
  }
}
