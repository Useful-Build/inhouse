// What memory refuses or holds for admin approval. Ways it can fail, written down first:
//  1. a card number is saved in either scope (even alongside an email);
//  2. an email, phone or street address is saved in a person fact, or becomes active without admin approval in a brand fact
//     (even when `m:ask` is off and the saver is an active admin);
//  3. a plain business fact is tripped (hours, years, SKUs, European dates, EAN-13 barcodes).
// Literal fixtures plus fast-check property tests; also exercised through `handleMcp` (the public tool entry point).
import { env } from 'cloudflare:workers'
import { fc } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { handleMcp } from '../../server/index.ts'
import { dataOf } from '../../server/test-support.ts'
import { ean13Valid, luhnValid, personalDataIn } from './personal-data.ts'
import { memoryStore } from './store.ts'

const REFUSED: [string, 'email' | 'phone' | 'card' | 'address'][] = [
  // A `00` in front of a card no longer hides it (the number is still found).
  ['card 00 4111 1111 1111 1111', 'card'],
  ['card 004111111111111111', 'card'],
  ['00 5555 5555 5555 4444', 'card'],
  ['card 00-4111-1111-1111-1111', 'card'],
  ['00 378282246310005', 'card'],
  ['Mei at Kestrel is mei.chen@kestrel-supply.example', 'email'],
  ['Send returns questions to returns+uk@shop.example.co.uk', 'email'],
  ['Call the customer back on (415) 555-0123', 'phone'],
  ['US wholesale line: +1 415 555 0123', 'phone'],
  ['Her number is 415.555.0123', 'phone'],
  ['UK customer phone 020 7946 0958', 'phone'],
  ['UK mobile +44 7700 900123', 'phone'],
  ['Mobile 07700900123 prefers texts', 'phone'],
  ['Short intl line +45 12 34 56', 'phone'],
  ['International 00 44 7700 900123', 'phone'],
  ['Ana mobile 0033 6 00 07 91 90', 'phone'],
  ['Ana mobile 0033612345678', 'phone'],
  ['00442079460958', 'phone'],
  ['Ana mobile 0791.11.23.456', 'phone'],
  ['Card on file 4111 1111 1111 1111', 'card'],
  ['Refund to 4111-1111-1111-1111', 'card'],
  ['Amex 378282246310005 for the deposit', 'card'],
  ['Ana card 4111 1111 1111 1111 123', 'card'],
  ['4111 1111 1111 1111 12/27', 'card'],
  ['4111 1111 1111 1111 12 27', 'card'],
  ['4111-1111-1111-1111-1234', 'card'],
  ['Ana card +4111 1111 1111 1111', 'card'],
  // Card takes precedence over email so a brand fact with both is still refused.
  ['Send receipts to billing@brand.example, card 4111 1111 1111 1111', 'card'],
  ['Ship her order to 221B Baker Street', 'address'],
  ['Deliver to 1600 Pennsylvania Avenue for the event', 'address'],
  ['Customer lives at 42 Wallaby Way', 'address'],
  ['Return label for 10 Downing St', 'address'],
  ['Collect from the depot, SW1A 1AA', 'address'],
  ['Send it to 10 Downing Street, London SW1A 2AA', 'address'],
  ['Her flat is 7 Park Lane', 'address'],
]
const ACCEPTED = [
  // No card-network prefix: lists of years, SKUs and tracking numbers.
  'Awards in 1991 1992 1993 1994',
  'SKUs 1004 1005 1006 1007 1008',
  'USPS tracking 9400 7980 7317 2377 8886 06',
  'We restock on Fridays',
  'Sort order tables by date',
  'The March 3 promo ran for a week',
  'Kestrel Supply ships in 14 days',
  'Restocking fee is 15 percent',
  'The 2026-11-03 price change applies to all SKUs',
  'Minimum order is 250 units',
  'Our busiest month is December, with 3 times the orders',
  'Sam prefers short supplier emails',
  'Use 2 decimal places in reports',
  // Ordinary facts the earlier street and postcode patterns refused.
  'Pack 2 items the same way',
  'Size M2 3XL runs small',
  'Orders over 100 units take first place',
  'Ship 3 pallets to the close',
  'Restock 4 units every week, the same way',
  // Hours, years, SKUs, European/US dates and EAN-13 barcodes.
  'Support hours are 9.00 - 17.30',
  'Support hours are 09.00 - 17.30',
  'The sale ran in 2025 2026',
  'SKU 10045678 is our hero mug',
  'Hero SKU barcode is 5060123456789',
  'US padded barcode is 0036000291452',
  // Valid EAN-13 barcodes that also happen to pass Luhn.
  'Barcode 5901234123457',
  '5000000000005',
  '1000000000009',
  'Launch date is 01.02.2026',
  'Window is 01.02.2026 - 15.03.2026',
  'Cutoff is 31/12/2026 for holiday orders',
  // Multi-group non-card sequences must not trip card.
  'Prices 19.99 24.99 29.99 34.99 39.99',
  'SKUs 1003 1004 1005 1006 1007',
  'Awards in 1990 1991 1992 1993 1994',
  'USPS tracking 9400 4293 8299 6407 0667 03',
]

/** Computes the Luhn check digit to append to `prefix` so the full number passes Luhn. */
function withLuhnCheck(prefix: string): string {
  for (let d = 0; d <= 9; d++) {
    const candidate = prefix + String(d)
    if (luhnValid(candidate)) return candidate
  }
  throw new Error(`unreachable: no Luhn digit for ${prefix}`)
}

/** Computes the EAN-13 check digit (weights 1, 3) for a 12-digit prefix. */
function withEan13Check(prefix12: string): string {
  let sum = 0
  for (let i = 0; i < 12; i++) sum += (prefix12.charCodeAt(i) - 48) * (i % 2 === 0 ? 1 : 3)
  return prefix12 + String((10 - (sum % 10)) % 10)
}

describe('personalDataIn', () => {
  it('finds each kind in the literal examples', () => {
    for (const [text, kind] of REFUSED) expect(personalDataIn(text), text).toBe(kind)
  })
  it('lets plain business facts through', () => {
    for (const text of ACCEPTED) expect(personalDataIn(text), text).toBeNull()
  })

  it('property: times, year pairs, European/ISO dates and non-Luhn EAN-13 barcodes pass', () => {
    const pad2 = (n: number) => String(n).padStart(2, '0')
    const timeRange = fc.tuple(
      fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }),
      fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }),
      fc.constantFrom('.', ':'),
    ).map(([h1, m1, h2, m2, sep]) => `Hours are ${h1}${sep}${pad2(m1)} - ${h2}${sep}${pad2(m2)}`)

    const yearPair = fc.tuple(fc.integer({ min: 1990, max: 2099 }), fc.integer({ min: 1990, max: 2099 }), fc.constantFrom(' ', ' - ', '-'))
      .map(([y1, y2, sep]) => `Valid for ${y1}${sep}${y2}`)

    const dateText = fc.tuple(
      fc.integer({ min: 1, max: 28 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 2000, max: 2099 }),
      fc.constantFrom('.', '/', '-'), fc.boolean(),
    ).map(([d, m, y, sep, iso]) => iso ? `Date ${y}${sep}${pad2(m)}${sep}${pad2(d)}` : `Date ${pad2(d)}${sep}${pad2(m)}${sep}${y}`)

    const ean13 = fc.stringMatching(/^\d{12}$/).map(withEan13Check)
      .map(code => `Barcode ${code} for wholesale`)

    fc.assert(fc.property(fc.oneof(timeRange, yearPair, dateText, ean13), text => {
      expect(personalDataIn(text), text).toBeNull()
    }), { numRuns: 300 })
  })

  it('property: real Luhn-valid cards (13 to 19 digits, plus + form for 16 to 19 digits) and phone numbers still trip', () => {
    const card = fc.integer({ min: 12, max: 18 })
      .chain(len => fc.stringMatching(new RegExp(`^(?:[3-6]\\d{${len - 1}}|2[2-7]\\d{${len - 2}})$`)).filter(d => /^[3-6]/.test(d) || (Number(d.slice(0, 4)) >= 2221 && Number(d.slice(0, 4)) <= 2720)))
      .map(withLuhnCheck)
      .filter(digits => !(digits.length === 13 && ean13Valid(digits)))
      .chain(digits => fc.tuple(fc.constantFrom('', ' ', '-'), fc.boolean()).map(([sep, plus]) => {
        const formatted = sep ? digits.replace(/(.{4})/g, `$1${sep}`).trim() : digits
        return `Use card ${plus && digits.length >= 16 ? '+' : ''}${formatted} for order`
      }))
    fc.assert(fc.property(card, text => {
      expect(personalDataIn(text), text).toBe('card')
    }), { numRuns: 300 })

    const nationalPhone = fc.integer({ min: 9, max: 12 })
      .chain(len => fc.stringMatching(new RegExp(`^\\d{${len}}$`)))
      .chain(digits => fc.constantFrom('', ' ', '-', '.').map(sep => sep ? `${digits.slice(0, 3)}${sep}${digits.slice(3, 6)}${sep}${digits.slice(6)}` : digits))
      .map(formatted => `Call ${formatted} today`)
    const intlPhone = fc.integer({ min: 7, max: 15 })
      .chain(len => fc.stringMatching(new RegExp(`^\\d{${len}}$`)))
      .filter(digits => !(digits.length === 15 && (digits.startsWith('34') || digits.startsWith('37')) && luhnValid(digits)))
      .map(digits => `Call +${digits.slice(0, 2)} ${digits.slice(2)} today`)
    fc.assert(fc.property(fc.oneof(nationalPhone, intlPhone), text => {
      expect(personalDataIn(text), text).toBe('phone')
    }), { numRuns: 200 })
  })
})

describe('the store and MCP tools enforce person refusal vs brand admin-approval for contact details (S-31)', () => {
  const db = env.DB
  const store = memoryStore({ db })
  let rid = 0
  async function call(who: string, name: string, args: Record<string, unknown>) {
    const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }) }),
      { memberId: who, chatId: 'c_pd', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', personAsking: true }, { db, now: () => 1_800_000_000_000, saidAlone: async () => String(args.text) })
    const body = (await res.json()) as { result: { structuredContent: Record<string, unknown>; content: { text: string }[]; isError?: true } }
    return body.result
  }

  it('person save and update still refuse every personal-data kind and write nothing', async () => {
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_pd', 'person', 'member', 'active', 'Pat', 1)").run()
    const count = async () => (await db.prepare('SELECT COUNT(*) AS n FROM memories').first<number>('n'))!
    const before = await count()
    for (const [text, kind] of REFUSED) {
      expect(await store.save({ memberId: 'm_pd', scope: 'person', text, chatId: null, nowMs: 1, requestId: 'r' }), text).toEqual({ refused: 'personal_data', kind })
    }
    expect(await count()).toBe(before)
    const saved = await store.save({ memberId: 'm_pd', scope: 'person', text: ACCEPTED[1], chatId: null, nowMs: 1, requestId: 'r' })
    if (!('saved' in saved)) throw new Error(`not saved: ${JSON.stringify(saved)}`)
    expect(await store.update({ memberId: 'm_pd', id: saved.saved.id, text: 'Sort by date, call 020 7946 0958 first', nowMs: 2, requestId: 'r' })).toEqual({ refused: 'personal_data', kind: 'phone' })
    expect((await store.byId(saved.saved.id))?.text).toBe(ACCEPTED[1])
  })

  it('brand save and update: email, phone and address always wait for an admin even with m:ask off; cards are still refused', async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_pd_admin', 'person', 'admin', 'active', 'Ada', 1)"),
      db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'm:ask', 'false', 1, 1, 'm_pd_admin', 'r') ON CONFLICT (owner, key) DO UPDATE SET value_json = 'false', rev = rev + 1"),
    ])
    try {
      for (const text of [
        'Our support address is help@brand.example',
        'Warehouse phone is +44 20 7946 0958',
        'Returns go to 12 Mill Lane',
      ]) {
        const res = await call('m_pd_admin', 'memory_save', { scope: 'brand', text })
        expect(res.isError, text).toBeUndefined()
        const fact = res.structuredContent.fact as { memory_id: string; waiting_for_admin?: boolean }
        expect(fact.waiting_for_admin, text).toBe(true)
        expect(res.content[0].text).toContain('contact details')
        const row = await db.prepare('SELECT status FROM memories WHERE id = ?').bind(fact.memory_id).first<{ status: string }>()
        expect(row?.status, text).toBe('waiting')
      }
      // Card numbers (alone or paired with an email) are still hard-refused for brand facts.
      for (const cardText of [
        'Card on file 4111 1111 1111 1111',
        'Email billing@brand.example with card 4111 1111 1111 1111',
      ]) {
        const ref = await call('m_pd_admin', 'memory_save', { scope: 'brand', text: cardText })
        expect(ref.isError, cardText).toBe(true)
        expect(dataOf(ref)).toEqual({ error: 'personal_data' })
      }
      // An admin's own change that adds contact details waits even with m:ask off, beside the words that count.
      const clean = await call('m_pd_admin', 'memory_save', { scope: 'brand', text: 'Support team replies within 24 hours' })
      const cleanId = (clean.structuredContent.fact as { memory_id: string }).memory_id
      expect((await db.prepare('SELECT status FROM memories WHERE id = ?').bind(cleanId).first<{ status: string }>())?.status).toBe('active')
      const updated = await call('m_pd_admin', 'memory_update', { memory_id: cleanId, text: 'Support team replies via help@brand.example' })
      expect(updated.isError).toBeUndefined()
      expect(updated.structuredContent.fact).toMatchObject({ text: 'Support team replies within 24 hours', proposed: 'Support team replies via help@brand.example' })
      expect(updated.content[0].text).toContain('contact details')
      expect(await db.prepare('SELECT status, text, pending_text FROM memories WHERE id = ?').bind(cleanId).first())
        .toEqual({ status: 'active', text: 'Support team replies within 24 hours', pending_text: 'Support team replies via help@brand.example' })
    } finally {
      await db.prepare("DELETE FROM settings WHERE owner = 'brand' AND key = 'm:ask'").run()
    }
  })
})
