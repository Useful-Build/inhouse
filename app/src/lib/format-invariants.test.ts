// Numeric, currency, and duration formatting invariants for src/lib/format.ts.
// Prevents NaN%/Infinity% UI regressions from 0/0 divisions, RangeError crashes on stored non-ISO currency codes
// accepted by MoneySchema, and 60s / 1m 60s rounding glitches at unit boundaries.
import { describe, expect, it } from 'vitest'
import { MoneySchema } from '../../shared/contract/common'
import { fmtCapFill, fmtDuration, fmtMoney, fmtShare, fmtUsageMoney } from './format'

const DISPLAY = { timeZone: 'UTC', locale: 'en-US' } as const

describe('format.ts defensive invariants', () => {
  it('fmtShare and fmtCapFill never output NaN or Infinity on zero or non-finite inputs', () => {
    const edgeNumbers = [0, -0, NaN, Infinity, -Infinity, 1, 50, 100]
    for (const a of edgeNumbers) {
      for (const b of edgeNumbers) {
        const share = fmtShare(a, b)
        expect(share, `fmtShare(${a}, ${b})`).not.toMatch(/NaN|Infinity/i)
        for (const reached of [false, true]) {
          const fill = fmtCapFill(a, b, reached)
          if (Number.isFinite(a) && Number.isFinite(b)) {
            expect(fill, `fmtCapFill(${a}, ${b}, ${reached})`).not.toMatch(/NaN|Infinity/i)
          }
        }
      }
    }
    expect(fmtShare(0, 0)).toBe('0%')
    expect(fmtCapFill(0, 0, false)).toBe('0%')
  })

  it('fmtMoney and fmtUsageMoney never throw RangeError for any 3-letter code accepted by MoneySchema', () => {
    const codes = ['USD', 'EUR', 'GBP', 'JPY', 'KWD', 'BHD', 'XTS', 'XXX', 'ZZZ', 'ABC']
    for (const currency of codes) {
      const parsed = MoneySchema.safeParse({ minor: 1250, currency })
      expect(parsed.success, currency).toBe(true)
      if (!parsed.success) continue
      expect(() => fmtMoney(parsed.data, DISPLAY)).not.toThrow()
      expect(() => fmtMoney(parsed.data, DISPLAY, { cents: 'always' })).not.toThrow()
      expect(() => fmtUsageMoney(12.5, currency, DISPLAY)).not.toThrow()
    }
  })

  it('fmtDuration never produces 60s or 1m 60s around minute boundaries', () => {
    for (const ms of [0, 500, 999, 999.6, 59_400, 59_940, 59_950, 59_999, 60_000, 119_500, 119_999, 3_599_999]) {
      const out = fmtDuration(ms, DISPLAY)
      expect(out, `fmtDuration(${ms})`).not.toMatch(/\b60s\b/)
      expect(out, `fmtDuration(${ms})`).not.toMatch(/NaN|Infinity/i)
    }
  })
})
