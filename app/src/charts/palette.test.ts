// Pins the chart tokens in index.css and the rules they were chosen under, recomputed here from the hex values:
// every categorical slot inside its mode's lightness band, at or above the chroma floor, and far enough from its
// neighbours in OKLab (normal vision, and under simulated colour blindness) to tell apart side by side. Reading the
// values out of the stylesheet means the tokens and this test cannot drift apart silently: changing a hex here
// fails until the pin below changes with it, on purpose.
/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { COLOR_NAMES, PALETTE_NAMES, seriesColors, type ColorName, type PaletteName } from './palette.ts'

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

function tokenValues(mode: 'light' | 'dark'): Map<string, string> {
  const values = new Map<string, string>()
  const selector = mode === 'light' ? ':root' : '.dark'
  for (const block of css.matchAll(/(:root|\.dark)\s*\{([^{}]*)\}/g)) {
    if (block[1] !== selector) continue
    for (const decl of block[2].matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/g)) {
      if (decl[1].startsWith('--app-chart-')) values.set(decl[1], decl[2])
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

// -- the pinned values ------------------------------------------------------------------------------------------------
// Stored without the leading # (added back when comparing): the stylesheet is the only file that writes these as
// colours, and the tokens lint keeps it that way.

const slotTokens = (name: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `--app-chart-${name}-${i + 1}`)

const PALETTES: Record<PaletteName, { tokens: string[]; light: string[]; dark: string[] }> = {
  brand: {
    tokens: slotTokens('brand', 8),
    light: ['2d3bea', 'f47230', '00b894', 'f2a600', 'ee7fac', '008a17', '0e9bd8', 'ec4647'],
    dark: ['7880ff', 'e76624', '00a888', 'd28e05', 'e24d8b', '0aac23', '3aa6e0', 'eb6263'],
  },
  vivid: {
    tokens: slotTokens('vivid', 8),
    light: ['4459ba', 'ee4300', '008f8e', 'd19800', '8b3a82', '41a600', '00799e', 'eb5f42'],
    dark: ['4785ff', 'b84400', '00b2b1', '7b6500', 'dc51b1', '247700', '00a7c2', 'f64033'],
  },
  soft: {
    tokens: slotTokens('soft', 6),
    light: ['0f73bb', 'd38e22', '028777', 'cc81d3', '22612f', '9082df'],
    dark: ['5e89de', 'a1551e', '00b0a5', '944f74', '5ea664', '7664ab'],
  },
  warm: {
    tokens: slotTokens('warm', 6),
    light: ['a93287', 'bc8b00', 'a50023', 'd37e00', 'b01785', 'ba8726'],
    dark: ['c91f8f', '8a6100', 'f65f84', '915100', 'd459aa', '806d00'],
  },
  cool: {
    tokens: slotTokens('cool', 6),
    light: ['6844b8', '009d98', '1b38cf', '59a200', '007596', '00c8b1'],
    dark: ['8078e5', '008a78', '4c9cff', '008552', '00acd4', '00805e'],
  },
  mono: {
    tokens: slotTokens('mono', 6),
    light: ['8facf1', '7296ed', '567fea', '3b66e6', '2248e3', '152fcd'],
    dark: ['aec4f5', '8facf1', '7094ed', '527be9', '355fe6', '1d40de'],
  },
}

const NAMED: Record<ColorName, [string, string]> = {
  blue: ['005dca', '4087ee'],
  indigo: ['5152c1', '757de2'],
  sky: ['0090a8', '01aac6'],
  teal: ['009488', '00a295'],
  green: ['00853c', '4fa866'],
  lime: ['6e9200', '83a730'],
  yellow: ['cdb000', 'b19700'],
  amber: ['b37900', 'cb8900'],
  orange: ['c56000', 'db6b00'],
  coral: ['ce5247', 'e17366'],
  red: ['c01242', 'e14660'],
  pink: ['c06099', 'd075ab'],
  magenta: ['a543b5', 'c063cf'],
  violet: ['7853c5', '9a7de3'],
  brown: ['7c4100', 'a7652d'],
  grey: ['7a7a7a', '8c8c8c'],
}

const SEQ = {
  tokens: slotTokens('seq', 7),
  light: ['9db7f1', '82a2ed', '678cea', '4c76e6', '335de2', '1d40de', '142ebf'],
  dark: ['baccf5', '9db7f1', '80a1ed', '648ae9', '4972e5', '2e58e1', '1a3ad9'],
}

const DIV = {
  tokens: ['--app-chart-div-negative', '--app-chart-div-mid', '--app-chart-div-positive'],
  light: ['375ecf', '858585', 'bd1f3d'],
  dark: ['5078e5', '7a7a7a', 'd64556'],
}

const SURFACE = { light: 'ffffff', dark: '1a1a1a' } as const
const BAND = { light: [0.43, 0.78], dark: [0.48, 0.7] } as const

describe('chart tokens in index.css', () => {
  test('every palette, named colour, ramp and diverging value is pinned in both modes', () => {
    for (const palette of PALETTE_NAMES) {
      const { tokens, light: lightHexes, dark: darkHexes } = PALETTES[palette]
      tokens.forEach((token, i) => {
        expect(hexOf('light', token), token).toBe(`#${lightHexes[i]}`)
        expect(hexOf('dark', token), token).toBe(`#${darkHexes[i]}`)
      })
    }
    for (const name of COLOR_NAMES) {
      const [lightHex, darkHex] = NAMED[name]
      expect(hexOf('light', `--app-chart-${name}`), name).toBe(`#${lightHex}`)
      expect(hexOf('dark', `--app-chart-${name}`), name).toBe(`#${darkHex}`)
    }
    SEQ.tokens.forEach((token, i) => {
      expect(hexOf('light', token), token).toBe(`#${SEQ.light[i]}`)
      expect(hexOf('dark', token), token).toBe(`#${SEQ.dark[i]}`)
    })
    DIV.tokens.forEach((token, i) => {
      expect(hexOf('light', token), token).toBe(`#${DIV.light[i]}`)
      expect(hexOf('dark', token), token).toBe(`#${DIV.dark[i]}`)
    })
  })

  test('categorical palettes sit in the lightness band, clear the chroma floor and separate adjacent slots', () => {
    for (const palette of PALETTE_NAMES) {
      if (palette === 'mono') continue // a one-hue ramp, checked as an ordinal ramp below
      const { tokens } = PALETTES[palette]
      for (const mode of ['light', 'dark'] as const) {
        const hexes = tokens.map((token) => hexOf(mode, token))
        const [lo, hi] = BAND[mode]
        for (const hex of hexes) {
          const { L, C } = oklchOf(hex)
          expect(L, `${palette} ${mode} ${hex} lightness`).toBeGreaterThanOrEqual(lo)
          expect(L, `${palette} ${mode} ${hex} lightness`).toBeLessThanOrEqual(hi)
          expect(C, `${palette} ${mode} ${hex} chroma`).toBeGreaterThanOrEqual(0.1)
        }
        for (let i = 0; i + 1 < hexes.length; i++) {
          expect(deltaE(hexes[i], hexes[i + 1]), `${palette} ${mode} ${hexes[i]} to ${hexes[i + 1]}`).toBeGreaterThanOrEqual(15)
          expect(cvdDeltaE(hexes[i], hexes[i + 1]), `${palette} ${mode} ${hexes[i]} to ${hexes[i + 1]} colour-blind`).toBeGreaterThanOrEqual(6)
        }
      }
    }
  })

  test('mono is a one-hue ordinal ramp: monotone lightness with visible steps in both modes', () => {
    // A ramp cannot also meet the categorical spacing above: six steps at least 15 apart along one hue need a
    // lightness range wider than the dark band. Its steps are far enough apart to read as steps, which is the
    // property a ramp is judged by.
    const { tokens } = PALETTES.mono
    for (const mode of ['light', 'dark'] as const) {
      const ramp = tokens.map((token) => oklchOf(hexOf(mode, token)))
      for (let i = 0; i + 1 < ramp.length; i++) {
        expect(ramp[i].L - ramp[i + 1].L, `mono ${mode} step ${i + 1}`).toBeGreaterThanOrEqual(0.06)
      }
      const hues = ramp.map((step) => step.H)
      const spread = Math.max(...hues) - Math.min(...hues)
      expect(Math.min(spread, 360 - spread), `mono ${mode} hue spread`).toBeLessThanOrEqual(40)
    }
  })

  test('named colours sit in the band and clear 3:1 on their surface, except the light yellow step', () => {
    for (const name of COLOR_NAMES) {
      for (const mode of ['light', 'dark'] as const) {
        const hex = hexOf(mode, `--app-chart-${name}`)
        const { L, C } = oklchOf(hex)
        const [lo, hi] = BAND[mode]
        expect(L, `${name} ${mode} lightness`).toBeGreaterThanOrEqual(lo)
        expect(L, `${name} ${mode} lightness`).toBeLessThanOrEqual(hi)
        if (name !== 'grey') expect(C, `${name} ${mode} chroma`).toBeGreaterThanOrEqual(0.1)
        // Yellow cannot be both recognisably yellow and 3:1 on white inside the band, so its light step relies on
        // the chart's labels and table view; every other named step clears 3:1.
        if (!(name === 'yellow' && mode === 'light')) {
          expect(contrast(hex, '#' + SURFACE[mode]), `${name} ${mode} contrast`).toBeGreaterThanOrEqual(3)
        }
      }
    }
    expect(contrast(hexOf('light', '--app-chart-yellow'), '#' + SURFACE.light)).toBeLessThan(3)
  })

  test('the sequential ramp is one hue stepping light to dark', () => {
    for (const mode of ['light', 'dark'] as const) {
      const ramp = SEQ.tokens.map((token) => oklchOf(hexOf(mode, token)))
      for (let i = 0; i + 1 < ramp.length; i++) {
        expect(ramp[i].L - ramp[i + 1].L, `seq ${mode} step ${i + 1}`).toBeGreaterThanOrEqual(0.055)
      }
      const hues = ramp.map((step) => step.H)
      const spread = Math.max(...hues) - Math.min(...hues)
      expect(Math.min(spread, 360 - spread), `seq ${mode} hue spread`).toBeLessThanOrEqual(40)
    }
  })

  test('the diverging triple is blue and red either side of a neutral grey midpoint', () => {
    for (const mode of ['light', 'dark'] as const) {
      const [negative, mid, positive] = DIV.tokens.map((token) => oklchOf(hexOf(mode, token)))
      expect(negative.H).toBeGreaterThanOrEqual(230)
      expect(negative.H).toBeLessThanOrEqual(290)
      expect(positive.H >= 350 || positive.H <= 40).toBe(true)
      expect(mid.C).toBeLessThan(0.02)
      expect(contrast(hexOf(mode, DIV.tokens[0]), '#' + SURFACE[mode])).toBeGreaterThanOrEqual(3)
      expect(contrast(hexOf(mode, DIV.tokens[2]), '#' + SURFACE[mode])).toBeGreaterThanOrEqual(3)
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

  test('an unknown palette or colour name throws instead of drawing in a wrong colour', () => {
    expect(() => seriesColors('nope' as PaletteName, ['Web'])).toThrow(/Unknown chart palette/)
    expect(() => seriesColors('brand', ['Web'], { Web: 'hotpink' as ColorName })).toThrow(/Unknown chart colour/)
  })
})
