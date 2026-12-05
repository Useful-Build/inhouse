import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { addDays, dayStartMs, DayTotals, daysBetween, isZone, localDate, MAX_RANGE_DAYS, rangeInstants } from './figures'
import { currencyExponent, MapError } from './shape'
import { call, dataClient } from './test-kit'

// Today build 2, PR 2: the brand-local day logic and exact sums behind the figure reads. Failure modes first:
// - a day boundary on a 23- or 25-hour day is an hour out, so an order lands on the wrong day or on two;
// - the buckets don't partition the orders (one counted twice, or lost) around a daylight saving change;
// - a minor-unit sum is off for a currency with no or three decimals (JPY, KWD), or drifts as a float;
// - a day nobody sold on reads as 0 where the reader must tell "none" from "not read" (absent here, never 0);
// - mixed currencies add up as if they were one.
// The oracles never call figures.ts: day names come from a different formatter, sums from BigInt over the generated minors.

const HOUR = 3_600_000
const ZONES = ['UTC', 'America/New_York', 'Europe/Berlin', 'Australia/Lord_Howe', 'Pacific/Auckland', 'Asia/Kolkata', 'America/Sao_Paulo', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'] as const
const zone = fc.constantFrom(...ZONES)
const date = fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2032, 11, 31) }).map(ms => new Date(ms).toISOString().slice(0, 10))

/** A different route to the local date than figures.ts uses (Swedish locale prints YYYY-MM-DD). */
const oracleDate = (ms: number, tz: string) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: tz })

describe('days across daylight saving (property)', () => {
  it.each([
    ['America/New_York', '2026-03-08', 23],
    ['America/New_York', '2026-11-01', 25],
    ['Europe/Berlin', '2026-03-29', 23],
    ['Europe/Berlin', '2026-10-25', 25],
    ['Australia/Lord_Howe', '2026-10-04', 23.5],
    ['Australia/Lord_Howe', '2026-04-05', 24.5],
    ['Pacific/Auckland', '2026-09-27', 23],
    ['Pacific/Auckland', '2026-04-05', 25],
    ['Asia/Kolkata', '2026-03-08', 24],
    ['UTC', '2026-03-29', 24],
  ])('%s on %s is %s hours long', (tz, day, hours) => {
    expect((dayStartMs(addDays(day, 1), tz) - dayStartMs(day, tz)) / HOUR).toBe(hours)
  })

  test.prop([zone, date])('a day is 23 to 25 hours and starts on its own local date', (tz, day) => {
    const start = dayStartMs(day, tz)
    const next = dayStartMs(addDays(day, 1), tz)
    expect(next - start).toBeGreaterThanOrEqual(23 * HOUR)
    expect(next - start).toBeLessThanOrEqual(25 * HOUR)
    expect(oracleDate(start, tz)).toBe(day)
    expect(oracleDate(start - 1000, tz) < day).toBe(true)
  })

  test.prop([zone, date, fc.integer({ min: 1, max: 31 }), fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 40 })])(
    'every instant of a range belongs to exactly one day of it, the day the other formatter names',
    (tz, from, n, fractions) => {
      const to = addDays(from, n)
      const { startMs, endMs } = rangeInstants({ from, to, tz })
      const days = Array.from({ length: n }, (_, i) => addDays(from, i))
      const starts = [...days, to].map(d => dayStartMs(d, tz))
      expect([...starts].sort((a, b) => a - b)).toEqual(starts)
      expect(starts[0]).toBe(startMs)
      expect(starts[n]).toBe(endMs)
      for (const f of fractions) {
        const ms = startMs + Math.floor(f * (endMs - startMs - 1))
        const holding = days.filter((_, i) => starts[i]! <= ms && ms < starts[i + 1]!)
        expect(holding).toEqual([oracleDate(ms, tz)])
        expect(localDate(ms, tz)).toBe(oracleDate(ms, tz))
      }
    },
  )

  it('walks the 23- and 25-hour days hour by hour without a day twice or none', () => {
    for (const [tz, from] of [['America/New_York', '2026-03-07'], ['America/New_York', '2026-10-31'], ['Europe/Berlin', '2026-03-28'], ['Europe/Berlin', '2026-10-24']] as const) {
      const { startMs, endMs } = rangeInstants({ from, to: addDays(from, 3), tz })
      const seen: string[] = []
      for (let ms = startMs; ms < endMs; ms += HOUR) {
        const d = localDate(ms, tz)
        if (seen[seen.length - 1] !== d) seen.push(d)
      }
      expect(seen).toEqual([from, addDays(from, 1), addDays(from, 2)])
    }
  })
})

describe('ranges', () => {
  it('refuses an empty range, one past 31 days and a date that is not one', () => {
    expect(() => rangeInstants({ from: '2026-11-02', to: '2026-11-02', tz: 'UTC' })).toThrow(MapError)
    expect(() => rangeInstants({ from: '2026-11-03', to: '2026-11-02', tz: 'UTC' })).toThrow(MapError)
    expect(() => rangeInstants({ from: '2026-10-01', to: addDays('2026-10-01', MAX_RANGE_DAYS + 1), tz: 'UTC' })).toThrow(MapError)
    expect(() => rangeInstants({ from: '2026-10-01', to: addDays('2026-10-01', MAX_RANGE_DAYS), tz: 'UTC' })).not.toThrow()
    expect(() => rangeInstants({ from: '2026-02-30', to: '2026-03-02', tz: 'UTC' })).toThrow(MapError)
  })

  it('knows zones', () => {
    expect(isZone('Europe/Berlin')).toBe(true)
    expect(isZone('Mars/Olympus')).toBe(false)
    expect(isZone('')).toBe(false)
  })

  test.prop([date, fc.integer({ min: -400, max: 400 })])('addDays and daysBetween agree', (d, n) => {
    expect(daysBetween(d, addDays(d, n))).toBe(n)
  })
})

// ---------- exact sums in minor units ----------

const CURRENCIES = ['USD', 'JPY', 'KWD'] as const
/** Shopify's Decimal for a minor amount: the currency's fraction digits, and one digit for a currency with none ("1500.0"). */
function decimal(minor: bigint, currency: string): string {
  const exponent = currencyExponent(currency)
  const neg = minor < 0n
  const digits = (neg ? -minor : minor).toString().padStart(exponent + 1, '0')
  return `${neg ? '-' : ''}${digits.slice(0, digits.length - exponent)}.${exponent ? digits.slice(digits.length - exponent) : '0'}`
}

type Sale = { at: number; minor: bigint; cancelled: boolean; test: boolean }
const sale = (startMs: number, endMs: number): fc.Arbitrary<Sale> =>
  fc.record({
    at: fc.integer({ min: startMs, max: endMs - 1 }),
    // Up to a million major units: sums of 250 stay well inside the safe integers for KWD's three decimals.
    minor: fc.bigInt({ min: 0n, max: 1_000_000_000n }),
    cancelled: fc.boolean(),
    test: fc.boolean(),
  })

const node = (s: Sale, currency: string) => ({
  processedAt: new Date(s.at).toISOString(),
  cancelledAt: s.cancelled ? new Date(s.at + 1000).toISOString() : null,
  test: s.test,
  totalPriceSet: { shopMoney: { amount: decimal(s.minor, currency), currencyCode: currency } },
})
const page = (nodes: unknown[], hasNextPage = false) => ({ orders: { nodes, pageInfo: { hasNextPage, endCursor: hasNextPage ? 'abc' : null } } })

describe('figures_sales_page sums (property)', () => {
  const world = zone.chain(tz =>
    fc.tuple(fc.constant(tz), date, fc.integer({ min: 1, max: 31 })).chain(([tz, from, n]) => {
      const { startMs, endMs } = rangeInstants({ from, to: addDays(from, n), tz })
      return fc.record({ tz: fc.constant(tz), from: fc.constant(from), to: fc.constant(addDays(from, n)), currency: fc.constantFrom(...CURRENCIES), sales: fc.array(sale(startMs, endMs), { maxLength: 60 }) })
    }),
  )

  test.prop([world], { numRuns: 150 })('the days partition the counted orders and each sum is the BigInt sum of its orders', async w => {
    const r = await call('figures_sales_page', { tz: w.tz, from: w.from, to: w.to }, dataClient(page(w.sales.map(s => node(s, w.currency)))))
    if (!r.ok) throw new Error(r.error.code)
    const v = r.value as { days: { date: string; minor: number; orders: number }[]; currency: string | null; mixedCurrency: boolean }
    const counted = w.sales.filter(s => !s.cancelled && !s.test)
    const oracle = new Map<string, { minor: bigint; orders: number }>()
    for (const s of counted) {
      const d = oracleDate(s.at, w.tz)
      const e = oracle.get(d) ?? { minor: 0n, orders: 0 }
      oracle.set(d, { minor: e.minor + s.minor, orders: e.orders + 1 })
    }
    expect(v.days.map(d => d.date)).toEqual([...oracle.keys()].sort())
    for (const d of v.days) {
      expect(d.minor, d.date).toBe(Number(oracle.get(d.date)!.minor))
      expect(d.orders, d.date).toBe(oracle.get(d.date)!.orders)
      expect(d.orders).toBeGreaterThan(0) // a day with no counted order is absent, never a 0
    }
    expect(v.days.reduce((t, d) => t + d.orders, 0)).toBe(counted.length)
    expect(v.mixedCurrency).toBe(false)
    expect(v.currency).toBe(counted.length === 0 ? null : w.currency)
  })

  test.prop([fc.constantFrom(...CURRENCIES), fc.constantFrom(...CURRENCIES), fc.integer({ min: 0, max: 20 })])('two currencies on a page: counts stay, no sum is given', async (a, b, n) => {
    const at = Date.UTC(2026, 10, 10, 12)
    const nodes = Array.from({ length: n }, (_, i) => node({ at, minor: BigInt(100 + i), cancelled: false, test: false }, i % 2 === 0 ? a : b))
    const r = await call('figures_sales_page', { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' }, dataClient(page(nodes)))
    if (!r.ok) throw new Error(r.error.code)
    const v = r.value as { days: { minor: number | null; orders: number }[]; currency: string | null; mixedCurrency: boolean }
    const mixed = n >= 2 && a !== b
    expect(v.mixedCurrency).toBe(mixed)
    if (mixed) {
      expect(v.currency).toBeNull()
      expect(v.days).toEqual([{ date: '2026-11-10', minor: null, orders: n }])
    }
  })

  it('sums that pass the safe integers are refused, not rounded', async () => {
    const nodes = Array.from({ length: 2 }, () => ({
      processedAt: '2026-11-10T12:00:00Z',
      cancelledAt: null,
      test: false,
      totalPriceSet: { shopMoney: { amount: '90071992547409.91', currencyCode: 'USD' } },
    }))
    expect(await call('figures_sales_page', { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' }, dataClient(page(nodes)))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
  })

  it('an order outside the asked range is refused', async () => {
    const nodes = [node({ at: Date.UTC(2026, 10, 12), minor: 100n, cancelled: false, test: false }, 'USD')]
    expect(await call('figures_sales_page', { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' }, dataClient(page(nodes)))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
  })
})

describe('DayTotals', () => {
  it('sums exactly up to the safe integers and refuses past them', () => {
    const fits = new DayTotals()
    for (let i = 0; i < 1000; i++) fits.add('2026-11-02', { minor: 9_000_000_000_000, currency: 'JPY' })
    fits.add('2026-11-01', { minor: 5, currency: 'JPY' })
    expect(fits.days()).toEqual([
      { date: '2026-11-01', minor: 5, count: 1 },
      { date: '2026-11-02', minor: 9_000_000_000_000_000, count: 1000 },
    ])
    const over = new DayTotals()
    for (let i = 0; i < 1000; i++) over.add('2026-11-02', { minor: 9_100_000_000_000, currency: 'JPY' })
    expect(() => over.days()).toThrow(MapError)
  })
})
