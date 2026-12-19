// Chart series colours: which CSS token a series takes from a named palette or a named colour. The token values live
// in index.css (light and dark), so a series colour follows the theme with no code change. The names are the chart block
// reader's own (shared/chart-block.ts): the token tables below must name every one of them, and nothing else.
import { COLOR_NAMES, PALETTE_NAMES, type ColorName, type PaletteName } from '../../shared/chart-block'

export { COLOR_NAMES, PALETTE_NAMES, type ColorName, type PaletteName }

// One token per slot, in the palette's fixed order. A palette never cycles: a series past the last slot takes the
// grey below, so the ninth series reads as the same unsorted remainder as a folded "Other".
export const PALETTE_TOKENS: Readonly<Record<PaletteName, readonly string[]>> = {
  brand: ['--app-chart-brand-1', '--app-chart-brand-2', '--app-chart-brand-3', '--app-chart-brand-4', '--app-chart-brand-5', '--app-chart-brand-6', '--app-chart-brand-7', '--app-chart-brand-8'],
  vivid: ['--app-chart-vivid-1', '--app-chart-vivid-2', '--app-chart-vivid-3', '--app-chart-vivid-4', '--app-chart-vivid-5', '--app-chart-vivid-6', '--app-chart-vivid-7', '--app-chart-vivid-8'],
  soft: ['--app-chart-soft-1', '--app-chart-soft-2', '--app-chart-soft-3', '--app-chart-soft-4', '--app-chart-soft-5', '--app-chart-soft-6'],
  warm: ['--app-chart-warm-1', '--app-chart-warm-2', '--app-chart-warm-3', '--app-chart-warm-4', '--app-chart-warm-5', '--app-chart-warm-6'],
  cool: ['--app-chart-cool-1', '--app-chart-cool-2', '--app-chart-cool-3', '--app-chart-cool-4', '--app-chart-cool-5', '--app-chart-cool-6'],
  mono: ['--app-chart-mono-1', '--app-chart-mono-2', '--app-chart-mono-3', '--app-chart-mono-4', '--app-chart-mono-5', '--app-chart-mono-6'],
}

export const COLOR_TOKENS: Readonly<Record<ColorName, string>> = {
  blue: '--app-chart-blue',
  indigo: '--app-chart-indigo',
  sky: '--app-chart-sky',
  teal: '--app-chart-teal',
  green: '--app-chart-green',
  lime: '--app-chart-lime',
  yellow: '--app-chart-yellow',
  amber: '--app-chart-amber',
  orange: '--app-chart-orange',
  coral: '--app-chart-coral',
  red: '--app-chart-red',
  pink: '--app-chart-pink',
  magenta: '--app-chart-magenta',
  violet: '--app-chart-violet',
  brown: '--app-chart-brown',
  grey: '--app-chart-grey',
}

// The colour a series takes past the end of its palette: the named grey, the same token a folded remainder uses.
export const CHART_OTHER_COLOR = 'var(--app-chart-grey)'

/**
 * The colour of every series in a chart, as a CSS `var(--app-...)` per series name.
 *
 * Pass every series of the chart in its original order, hidden ones included, and filter the result when drawing:
 * a series keeps the colour of its place in that full list, so toggling one off in the legend never recolours the
 * rest (colour follows the entity, not its rank among the visible). A name in `overrides` takes its named colour
 * instead of its slot, at any position. An unknown palette or colour name is a programming error by the caller and
 * throws, rather than silently drawing in a wrong colour.
 *
 * Series names are the block's CSV headers, so they are untrusted text: lookups only ever read own keys, and the
 * result has no prototype, so a series called `constructor` or `__proto__` gets its colour like any other.
 */
export function seriesColors(
  palette: PaletteName,
  seriesNames: readonly string[],
  overrides: Readonly<Partial<Record<string, ColorName>>> = {},
): Record<string, string> {
  if (!Object.hasOwn(PALETTE_TOKENS, palette)) {
    throw new Error(`Unknown chart palette "${palette}" (known: ${PALETTE_NAMES.join(', ')})`)
  }
  const slots = PALETTE_TOKENS[palette]
  const colors: Record<string, string> = Object.create(null)
  seriesNames.forEach((name, index) => {
    const named = Object.hasOwn(overrides, name) ? overrides[name] : undefined
    if (named !== undefined) {
      if (!Object.hasOwn(COLOR_TOKENS, named)) {
        throw new Error(`Unknown chart colour "${named}" for series "${name}" (known: ${COLOR_NAMES.join(', ')})`)
      }
      colors[name] = `var(${COLOR_TOKENS[named]})`
    } else {
      colors[name] = index < slots.length ? `var(${slots[index]})` : CHART_OTHER_COLOR
    }
  })
  return colors
}
