// What a still-open chart block's header lines have said so far: the chart card shows them while the block streams.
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
