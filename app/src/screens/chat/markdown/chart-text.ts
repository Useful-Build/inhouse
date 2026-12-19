// The chart card's helpers that hold no React: what a still-open block's header lines have said so far (the card shows
// them while the block streams), and how its lazy chunks treat a module that comes back undefined.
import { CHART_MAX_TEXT_LENGTH } from '../../../../shared/chart-fence'

/**
 * The header lines a still-open block has finished so far: its title, subtitle and source show while it streams. Only
 * whole lines (the last may still be coming), and only up to the first line that isn't `key: value` (the CSV).
 */
export function peekChartText(source: string): { title?: string; subtitle?: string; source?: string } {
  const out: { title?: string; subtitle?: string; source?: string } = {}
  let i = 0
  for (let end = source.indexOf('\n'); end >= 0; i = end + 1, end = source.indexOf('\n', i)) {
    const line = source.slice(i, end).trim()
    if (line === '') continue
    const colon = line.indexOf(':')
    const key = colon < 0 ? '' : line.slice(0, colon).trimEnd().toLowerCase()
    if (!/^[a-z][a-z0-9_-]*$/.test(key)) break
    const value = line.slice(colon + 1).trim().slice(0, CHART_MAX_TEXT_LENGTH)
    if (key === 'title' || key === 'subtitle' || key === 'source') out[key] = value
  }
  return out
}

/**
 * A lazy chunk's module, or, when it comes back undefined (Vite's preload helper does after App.tsx handles a
 * `vite:preloadError` and reloads the stale tab), a wait that never ends: the stand-in stays up until the reload, as
 * `lazyRoute` (lib/lazy-route.tsx) does. A failed load still rejects, into `ChartBoundary`.
 */
export function moduleOrWait<M>(m: M | undefined): Promise<M> {
  return m === undefined ? new Promise<never>(() => {}) : Promise.resolve(m)
}
