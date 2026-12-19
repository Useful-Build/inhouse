// Holds the chart tokens in index.css to the rules they were chosen under, recomputed here from the stylesheet's own
// values: every categorical slot inside its mode's lightness band and at or above the chroma floor, adjacent slots far
// enough apart in OKLab for normal and colour-blind vision, no two slots of a palette alike anywhere in the order, the
// ramps monotone and one hue. The values are read by token name from index.css (the tokens palette.ts hands out), so
// a changed hex is judged by the same rules here and needs no second copy to drift from.
// @ts-expect-error node types are not in the app tsconfig; this test only reads the stylesheet beside it.
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import {
  CHART_OTHER_COLOR, COLOR_NAMES, COLOR_TOKENS, PALETTE_NAMES, PALETTE_TOKENS, seriesColors, type ColorName, type PaletteName,
} from './palette.ts'

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

function tokenValues(mode: 'light' | 'dark'): Map<string, string> {
  const values = new Map<string, string>()
  const selector = mode === 'light' ? ':root' : '.dark'
  for (const block of css.matchAll(/^(:root|\.dark)\s*\{([^{}]*)\}/gm)) {
    if (block[1] !== selector) continue
    for (const decl of block[2].matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/g)) {
      values.set(decl[1], decl[2])
    }
  }
  return values
}

const light = tokenValues('light')
const dark = tokenValues('dark')
const hexOf = (mode: 'light' | 'dark', token: string): string => {
  const hex = (mode === 'light' ? light : dark).get(token)
  if (!hex) throw new Error(`no ${mode} value for ${token} in index.css`)
  return hex
}

// -- colour maths (sRGB hex to OKLab/OKLCH, WCAG contrast, Machado colour-blind simulation) --------------------------

const s2lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const linOf = (hex: string): [number, number, number] =>
  ([1, 3, 5].map((i) => s2lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number])

function oklabOf(hex: string): [number, number, number] {
  const [r, g, b] = linOf(hex)
  const cone = (x: number): number => Math.cbrt(x)
  const l = cone(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = cone(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = cone(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ]
}

const oklchOf = (hex: string): { L: number; C: number; H: number } => {
  const [L, a, b] = oklabOf(hex)
  return { L, C: Math.hypot(a, b), H: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 }
}

const deltaE = (a: string, b: string): number => {
  const pa = oklabOf(a)
  const pb = oklabOf(b)
  return 100 * Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2])
}

// Colour-blind simulation at full severity, in linear RGB before the OKLab conversion, as the palette validator does.
const MACHADO = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
} as const

function cvdDeltaE(a: string, b: string): number {
  const simulate = (hex: string, matrix: readonly (readonly number[])[]): string => {
    const rgb = linOf(hex)
    const lin = matrix.map((row) =>
      Math.max(0, Math.min(1, row.reduce((sum, coeff, j) => sum + coeff * rgb[j], 0))),
    ) as [number, number, number]
    const encode = (c: number): number => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055))
    return `#${lin.map((c) => encode(c).toString(16).padStart(2, '0')).join('')}`
  }
  return Math.min(
    deltaE(simulate(a, MACHADO.protan), simulate(b, MACHADO.protan)),
    deltaE(simulate(a, MACHADO.deutan), simulate(b, MACHADO.deutan)),
  )
}

function contrast(a: string, b: string): number {
  const luminance = (hex: string): number => {
    const [r, g, b] = linOf(hex)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// -- the rules ---------------------------------------------------------------------------------------------------------

const MODES = ['light', 'dark'] as const
type Mode = (typeof MODES)[number]
// A chart draws on the answer card. The thresholds are the palette validator's (lightness band per mode, chroma floor,
// adjacent normal-vision and colour-blind floors, ordinal step gap). ALL_PAIRS_FLOOR is ours: below it two slots of one
// palette read as one colour in a legend; the brand palette's closest pair (dark orange and red, slots 2 and 8) sits
// just above it.
const SURFACE = { light: hexOf('light', '--card'), dark: hexOf('dark', '--card') } as const
const BAND = { light: [0.43, 0.78], dark: [0.48, 0.7] } as const
const CHROMA_FLOOR = 0.1
const ADJACENT_FLOOR = 15
const CVD_FLOOR = 8
const ALL_PAIRS_FLOOR = 6
const ORDINAL_STEP = 0.06
// Sixteen hues cannot all sit 15 apart inside one lightness band, so named colours are held to a lower pairwise floor:
// any two of them still read as two colours, though hue neighbours (blue and indigo) are a weaker pair than a palette.
const NAMED_FLOOR = 8

const SEQ_TOKENS = Array.from({ length: 7 }, (_, i) => `--app-chart-seq-${i + 1}`)
const DIV_TOKENS = ['--app-chart-div-negative', '--app-chart-div-mid', '--app-chart-div-positive']
const hexesOf = (mode: Mode, tokens: readonly string[]): string[] => tokens.map((token) => hexOf(mode, token))

function hueSpread(hexes: readonly string[]): number {
  const hues = hexes.map((hex) => oklchOf(hex).H)
  const spread = Math.max(...hues) - Math.min(...hues)
  return spread > 180 ? 360 - spread : spread
}

function expectOrdinalRamp(label: string, mode: Mode, hexes: readonly string[]): void {
  const L = hexes.map((hex) => oklchOf(hex).L)
  const direction = Math.sign(L[1] - L[0])
  for (let i = 0; i + 1 < L.length; i++) {
    expect(direction * (L[i + 1] - L[i]), `${label} ${mode} step ${i + 1} to ${i + 2}`).toBeGreaterThanOrEqual(ORDINAL_STEP)
  }
  expect(hueSpread(hexes), `${label} ${mode} hue spread`).toBeLessThanOrEqual(40)
}

describe('chart tokens in index.css', () => {
  test('every token palette.ts hands out, and every ramp token, has a light and a dark value, and no other chart token exists', () => {
    const used = [...Object.values(PALETTE_TOKENS).flat(), ...Object.values(COLOR_TOKENS), ...SEQ_TOKENS, ...DIV_TOKENS]
    for (const mode of MODES) {
      for (const token of used) expect(hexOf(mode, token), `${mode} ${token}`).toMatch(/^#[0-9a-f]{6}$/)
      const declared = [...(mode === 'light' ? light : dark).keys()].filter((token) => token.startsWith('--app-chart-'))
      expect(declared.sort(), mode).toEqual([...new Set(used)].sort())
    }
    expect(CHART_OTHER_COLOR).toBe(`var(${COLOR_TOKENS.grey})`)
  })

  test('categorical palettes sit in the band, clear the chroma floor and keep their slots apart', () => {
    for (const palette of PALETTE_NAMES) {
      if (palette === 'mono') continue
      for (const mode of MODES) {
        const hexes = hexesOf(mode, PALETTE_TOKENS[palette])
        const [lo, hi] = BAND[mode]
        for (const hex of hexes) {
          const { L, C } = oklchOf(hex)
          expect(L, `${palette} ${mode} ${hex} lightness`).toBeGreaterThanOrEqual(lo)
          expect(L, `${palette} ${mode} ${hex} lightness`).toBeLessThanOrEqual(hi)
          expect(C, `${palette} ${mode} ${hex} chroma`).toBeGreaterThanOrEqual(CHROMA_FLOOR)
        }
        for (let i = 0; i < hexes.length; i++) {
          for (let j = i + 1; j < hexes.length; j++) {
            const pair = `${palette} ${mode} slots ${i + 1} and ${j + 1}`
            expect(deltaE(hexes[i], hexes[j]), pair).toBeGreaterThanOrEqual(j === i + 1 ? ADJACENT_FLOOR : ALL_PAIRS_FLOOR)
            if (j === i + 1) expect(cvdDeltaE(hexes[i], hexes[j]), `${pair} colour-blind`).toBeGreaterThanOrEqual(CVD_FLOOR)
          }
        }
      }
    }
  })

  test('mono is a one-hue ordinal ramp whose palest step still shows on the surface', () => {
    for (const mode of MODES) {
      const hexes = hexesOf(mode, PALETTE_TOKENS.mono)
      expectOrdinalRamp('mono', mode, hexes)
      for (const hex of hexes) expect(contrast(hex, SURFACE[mode]), `mono ${mode} ${hex}`).toBeGreaterThanOrEqual(2)
    }
  })

  test('named colours sit in the band, keep a real hue (grey none) and stay apart from each other', () => {
    for (const mode of MODES) {
      const [lo, hi] = BAND[mode]
      const hexes = COLOR_NAMES.map((name) => hexOf(mode, COLOR_TOKENS[name]))
      COLOR_NAMES.forEach((name, i) => {
        const { L, C } = oklchOf(hexes[i])
        expect(L, `${name} ${mode} lightness`).toBeGreaterThanOrEqual(lo)
        expect(L, `${name} ${mode} lightness`).toBeLessThanOrEqual(hi)
        if (name === 'grey') expect(C, `grey ${mode} chroma`).toBeLessThan(0.02)
        else expect(C, `${name} ${mode} chroma`).toBeGreaterThanOrEqual(CHROMA_FLOOR)
        // Light named colours lean on labels and the table view under 3:1, as the palette's light slots do; none may
        // fade into the surface, and on dark every one clears 3:1.
        expect(contrast(hexes[i], SURFACE[mode]), `${name} ${mode} contrast`).toBeGreaterThanOrEqual(mode === 'light' ? 2 : 3)
        for (let j = i + 1; j < hexes.length; j++) {
          expect(deltaE(hexes[i], hexes[j]), `${name} and ${COLOR_NAMES[j]} ${mode}`).toBeGreaterThanOrEqual(NAMED_FLOOR)
        }
      })
    }
  })

  test('the sequential ramp is one hue that starts at the surface end, so a small value recedes in both modes', () => {
    for (const mode of MODES) {
      const hexes = hexesOf(mode, SEQ_TOKENS)
      expectOrdinalRamp('seq', mode, hexes)
      const [first, last] = [oklchOf(hexes[0]).L, oklchOf(hexes[hexes.length - 1]).L]
      expect(mode === 'light' ? first > last : first < last, `seq ${mode} runs from the surface end`).toBe(true)
      expect(contrast(hexes[0], SURFACE[mode]), `seq ${mode} first step`).toBeGreaterThanOrEqual(2)
    }
  })

  test('the diverging triple is blue and red either side of a grey that sits near the surface', () => {
    for (const mode of MODES) {
      const [negative, mid, positive] = hexesOf(mode, DIV_TOKENS)
      const neg = oklchOf(negative)
      const pos = oklchOf(positive)
      expect(neg.H, `${mode} negative hue`).toBeGreaterThanOrEqual(230)
      expect(neg.H, `${mode} negative hue`).toBeLessThanOrEqual(290)
      expect(pos.H >= 350 || pos.H <= 40, `${mode} positive hue ${pos.H}`).toBe(true)
      expect(oklchOf(mid).C, `${mode} midpoint chroma`).toBeLessThan(0.02)
      expect(contrast(mid, SURFACE[mode]), `${mode} midpoint against the surface`).toBeLessThan(1.5)
      expect(contrast(negative, SURFACE[mode]), `${mode} negative contrast`).toBeGreaterThanOrEqual(3)
      expect(contrast(positive, SURFACE[mode]), `${mode} positive contrast`).toBeGreaterThanOrEqual(3)
    }
  })
})

describe('seriesColors', () => {
  test('assigns palette slots in order', () => {
    expect(seriesColors('brand', ['Web', 'App', 'Store'])).toEqual({
      Web: 'var(--app-chart-brand-1)',
      App: 'var(--app-chart-brand-2)',
      Store: 'var(--app-chart-brand-3)',
    })
    expect(seriesColors('warm', ['Only'])).toEqual({ Only: 'var(--app-chart-warm-1)' })
  })

  test('an override named colour wins over the slot, at any position', () => {
    expect(seriesColors('brand', ['Web', 'App'], { Web: 'teal', App: 'coral' })).toEqual({
      Web: 'var(--app-chart-teal)',
      App: 'var(--app-chart-coral)',
    })
  })

  test('past the end of a palette a series takes the grey remainder colour, never a cycled slot', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const colors = seriesColors('soft', names)
    expect(colors.f).toBe('var(--app-chart-soft-6)')
    expect(colors.g).toBe('var(--app-chart-grey)')
    // An override still applies past the end.
    expect(seriesColors('soft', names, { g: 'red' }).g).toBe('var(--app-chart-red)')
  })

  test('a series keeps its colour when another is hidden, as long as every series is passed in order', () => {
    const all = seriesColors('brand', ['Web', 'App', 'Store'])
    const visible = { Web: all.Web, Store: all.Store }
    expect(visible).toEqual({
      Web: 'var(--app-chart-brand-1)',
      Store: 'var(--app-chart-brand-3)',
    })
  })

  test('a series named like an Object member gets its colour like any other', () => {
    const names = ['constructor', '__proto__', 'toString', 'hasOwnProperty']
    // Built from entries: an object literal's own toString clashes with Object's in the type checker.
    const colors = seriesColors('brand', names, Object.fromEntries<ColorName>([['toString', 'teal']]))
    expect(Object.keys(colors)).toEqual(names)
    expect(colors.constructor).toBe('var(--app-chart-brand-1)')
    expect(colors['__proto__']).toBe('var(--app-chart-brand-2)')
    expect(colors.toString).toBe('var(--app-chart-teal)')
    expect(colors.hasOwnProperty).toBe('var(--app-chart-brand-4)')
  })

  test('every palette assigns its slots once each in order, then the grey', () => {
    for (const palette of PALETTE_NAMES) {
      const slots = PALETTE_TOKENS[palette]
      const names = Array.from({ length: slots.length + 2 }, (_, i) => `s${i}`)
      const colors = seriesColors(palette, names)
      slots.forEach((token, i) => expect(colors[`s${i}`], `${palette} slot ${i + 1}`).toBe(`var(${token})`))
      expect(colors[`s${slots.length}`], `${palette} past the end`).toBe(CHART_OTHER_COLOR)
      expect(colors[`s${slots.length + 1}`], `${palette} past the end`).toBe(CHART_OTHER_COLOR)
    }
  })

  test('an unknown palette or colour name throws instead of drawing in a wrong colour', () => {
    expect(() => seriesColors('nope' as PaletteName, ['Web'])).toThrow(/Unknown chart palette/)
    expect(() => seriesColors('brand', ['Web'], { Web: 'hotpink' as ColorName })).toThrow(/Unknown chart colour/)
    expect(() => seriesColors('constructor' as PaletteName, ['Web'])).toThrow(/Unknown chart palette/)
    expect(() => seriesColors('brand', ['Web'], { Web: 'toString' as ColorName })).toThrow(/Unknown chart colour/)
  })
})
