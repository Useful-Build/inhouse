// The fixed minor-digits table. Ways it can go wrong:
// - a currency a Shopify store can have has no digits, so its reads fail and its refunds are refused;
// - a digit count is wrong for a common currency (a refund 100 times too big or small, if nothing else caught it);
// - it has the runtime's Intl (CLDR) digits where those aren't ISO 4217's.
import { describe, expect, it } from 'vitest'
import { currencyDigits } from './currency-digits.ts'

/** Shopify's `CurrencyCode` enum, Admin API 2026-10 (read 2026-12-11), less XXX (no currency) and USDC (not three letters). */
const SHOPIFY_CURRENCY_CODES = (
  'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BYR BZD CAD CDF CHF CLP '
  + 'CNY COP CRC CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS '
  + 'INR IQD IRR ISK JEP JMD JOD JPY KES KGS KHR KID KMF KRW KWD KYD KZT LAK LBP LKR LRD LSL LTL LVL LYD MAD MDL MGA MKD MMK '
  + 'MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD '
  + 'SCR SDG SEK SGD SHP SLL SOS SRD SSP STD STN SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VED VEF VES '
  + 'VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW'
).split(' ')

describe('currencyDigits', () => {
  it('has digits for every currency a Shopify store can have', () => {
    expect(SHOPIFY_CURRENCY_CODES).toHaveLength(161)
    expect(SHOPIFY_CURRENCY_CODES.filter(c => currencyDigits(c) === undefined)).toEqual([])
  })

  it('has the common currencies\' digits', () => {
    const want = { USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, NZD: 2, CHF: 2, SEK: 2, NOK: 2, DKK: 2, PLN: 2, MXN: 2, BRL: 2, INR: 2, SGD: 2, HKD: 2, AED: 2, ZAR: 2, JPY: 0, KRW: 0, VND: 0, KWD: 3, BHD: 3, JOD: 3, OMR: 3, TND: 3 }
    for (const [c, digits] of Object.entries(want)) expect(currencyDigits(c), c).toBe(digits)
  })

  it('is ISO 4217 where CLDR differs', () => {
    expect(['HUF', 'LBP', 'IQD', 'AFN', 'ALL', 'MMK'].map(currencyDigits)).toEqual([2, 2, 3, 2, 2, 2])
  })

  it('has nothing for a code that isn\'t a currency', () => {
    for (const c of ['ABC', 'XXX', 'XAU', 'usd', 'USDC', '', 'USD ', 'constructor', '__proto__']) expect(currencyDigits(c), c).toBeUndefined()
  })
})
