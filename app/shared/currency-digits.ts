// How many minor units make a currency's major unit, as a digit count (USD 2: 2490 cents is 24.90; JPY 0; KWD 3), for
// everywhere this app turns a shop's decimal amount into whole minor units and back: the hub's Shopify reads and writes,
// the approval card's words and the app's money fields. So a stored minor amount (a ceiling, a waiting card's amount)
// means the same to the server, the hub and the page, today and after a runtime update.
//
// Fixed here, never read from the runtime's Intl data: that's CLDR's, which isn't ISO 4217 (CLDR has HUF, LBP, IQD, AFN,
// ALL and MMK at 0) and has changed between ICU versions. No imports: the hub bundles this file too.
//
// Source: ISO 4217 list one, published 2026-09-17 (six-group.com), every currency with numeric minor units. Then the codes
// Shopify's `CurrencyCode` enum (Admin API 2026-10, read 2026-12-11) still lists outside it: withdrawn ISO codes at their
// last ISO digits, and JEP and KID (not ISO 4217; each at par with GBP and AUD, 2 digits). Shopify's XXX (no currency)
// and USDC (not a three-letter code) have none.
//
// Both lists are refreshed by hand: when ISO publishes a new list one or Shopify's enum gains a currency, add its code
// here and move the test's pinned enum to that API version (until then a write in it is refused, never misread).
const ISO_4217: readonly (readonly [digits: number, codes: string])[] = [
  [0, 'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF'],
  [2, 'AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE '
    + 'CHF CHW CNY COP COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD '
    + 'HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK '
    + 'MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD '
    + 'RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH '
    + 'USD USN UYU UZS VED VES WST XAD XCD XCG YER ZAR ZMW ZWG'],
  [3, 'BHD IQD JOD KWD LYD OMR TND'],
  [4, 'CLF UYW'],
]
const SHOPIFY_EXTRA: readonly (readonly [digits: number, codes: string])[] = [
  [0, 'BYR'],
  [2, 'ANG BGN HRK LTL LVL SLL STD VEF JEP KID'],
]

const TABLE: ReadonlyMap<string, number> = new Map(
  [...ISO_4217, ...SHOPIFY_EXTRA].flatMap(([digits, codes]) => codes.split(' ').map(code => [code, digits] as const)),
)

/** The currency's minor digits, or undefined for a code the table doesn't have (any text that isn't one of its codes). */
export function currencyDigits(code: string): number | undefined {
  return TABLE.get(code)
}
