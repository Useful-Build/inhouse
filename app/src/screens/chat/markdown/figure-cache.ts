// Figures already drawn (diagram.tsx), counted by size rather than by number (S-02b round 1): a figure can be up to
// MAX_SVG characters (diagram-protocol.ts), so a count alone could hold tens of megabytes. Oldest out first.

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
