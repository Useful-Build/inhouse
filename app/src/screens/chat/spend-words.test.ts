// What a spend's card says. Ways it can go wrong, written first: an old price reads as the price now; a missing price is
// passed over in silence; a call that is only an id claims to show what goes out; a card that doesn't spend changes.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { ActionCard } from '../../../shared/contract/actions'
import { captionOf } from './ask-card'
import { cardTitle } from './item-detail'
import { amountFirst, moneyLabels, moneyRows, pricedNow, spendRows } from './spend-words'
import { argumentLines } from '../../../server/outbox/operations/mcp-tool-call'
import { argRows, onlyPointers } from './unreviewed'

const NOW = 1_800_000_000_000
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const PRICE = { credits: 0.15, balance: 1.73, after: 1.58, until: instant(NOW + 60_000) }
const card = (spend: ActionCard['spend'], o: Partial<ActionCard> = {}): ActionCard => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'exact', state: 'waiting', guardrail: 'unreviewed', title: 'Generate 1 image in Higgsfield', lines: ['params.ref: "quote:sampleQuoteRef00000001"'],
  tool: { accountId: 'mcp:higgsfield', label: 'Higgsfield' }, records: 1, reachesCustomer: false, reversible: false, chatId: null, askedBy: 'm_A', askedAt: instant(NOW), serverNow: instant(NOW),
  can: { ...NONE, approve: true, deny: true }, nudgeAlways: false, approverKind: 'person', ...(spend ? { spend } : {}), ...o,
})
const mug = { makes: 'image' as const, what: 'A plain red ceramic mug on a white table', model: 'Z Image, 1:1', count: 1 }
const said = (c: ActionCard) => ({ title: cardTitle(c), rows: spendRows(c).map(r => `${r.label}: ${r.value}${r.warn ? ' (!)' : ''}`), caption: captionOf(c, 'approve').text })

describe('a spend', () => {
  it('with a price: in the title, what and which model, the balance, and what Approve spends', () => {
    expect(said(card({ ...mug, price: PRICE }))).toEqual({
      title: 'Generate 1 image for 0.15 credits', rows: ['What: A plain red ceramic mug on a white table', 'Model: Z Image, 1:1', 'Balance: 1.73 credits, 1.58 after'],
      caption: 'Spends 0.15 Higgsfield credits now. Every spend asks first.',
    })
    expect(said(card({ ...mug, price: { credits: 1, until: PRICE.until } }))).toMatchObject({ rows: [expect.stringContaining('What'), expect.stringContaining('Model')], caption: 'Spends 1 Higgsfield credit now. Every spend asks first.' })
  })
  it('with none: the title without one, and it says so', () => {
    const caption = "This spends credits. Ask for the price first if you're not sure."
    expect(said(card({ makes: 'image', what: mug.what }))).toEqual({ title: 'Generate 1 image in Higgsfield', rows: [`What: ${mug.what}`, "Price: Higgsfield didn't give a price (!)"], caption })
    expect(said(card({ makes: 'image', quote: 'lost' }))).toEqual({ title: 'Generate 1 image in Higgsfield', rows: ['What: Not known. The call points to an earlier quote.', "Price: Higgsfield didn't give a price (!)"], caption })
    expect(said(card({ ...mug, quote: 'old' })).rows.at(-1)).toBe("Price: Higgsfield's quote is out of date (!)")
  })
  it('on a tool no review names, only a call that looks like a quote: it may spend', () => {
    expect(said(card({ makes: 'other', quote: 'lost', maybe: true })).caption).toBe("This may spend credits. Ask for the price first if you're not sure.")
  })
  it('of real money: says so, never credits, and asks for no price', () => {
    const c = card(undefined, { movesMoney: true, title: 'Send money in Stripe', lines: ['amount: 5000'] })
    expect(said(c)).toEqual({ title: 'Send money in Stripe', rows: [], caption: 'This tool can move real money, so it always asks first.' })
    // PayPal's pay order sends an order id and nothing else: the person is told the amount is missing.
    for (const lines of [['order_id: "5O190127TN"'], [], ['price: "price_1Nq"', 'price_id: "price_12"', 'amount.currency: "usd"', 'total_count: 3', 'note: "amount 50"', 'amount: null']]) {
      expect(said({ ...c, lines }).caption, lines.join()).toBe("This tool can move real money, and this card shows no amount. Ask about it if you're not sure.")
    }
  })
  it('a payment puts how much first, in any spelling; no other card changes its order', () => {
    const lines = ['from: "a1"', 'to: "b2"', 'transfer.amount.value: "25.00"', 'unitPrice: 12', 'daily_budget: "$1,200"', 'currency: "usd"']
    expect(amountFirst(card(undefined, { movesMoney: true, lines }))).toEqual([lines[2], lines[5], lines[1], lines[3], lines[4], lines[0]])
    expect(amountFirst(card(undefined, { lines }))).toEqual(lines)
  })
  // A payment as the server lists it, then as its card shows it: names and values, no more than the card's rows.
  const shown = (args: Record<string, unknown>) => {
    const lines = argumentLines(args)
    const c = card(undefined, { movesMoney: true, lines })
    const ordered = amountFirst(c)
    expect([...ordered].sort()).toEqual([...lines].sort())
    const rows = argRows(ordered)!
    return moneyLabels(rows).slice(0, moneyRows(lines)).map((l, i) => `${l}: ${rows[i]!.value}`)
  }
  const filler = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`field_${i}`, 'x']))
  it('a payment says its nested amount, currency and payee in plain names, the values as sent', () => {
    expect(shown({ ...filler, transfer: { memo: 'June', recipient: { email: 'mei@kestrel.example' }, amount: { currency_code: 'USD', value: 2500 } } }).slice(0, 4))
      .toEqual(['Transfer amount: 2500', 'Amount currency code: USD', 'Recipient email: mei@kestrel.example', 'Field 0: x'])
    // The unit a name says stays in the name, and nothing is converted.
    expect(shown({ refund: { amount_cents: 2500 } })).toEqual(['Refund amount cents: 2500'])
  })
  it('amounts that would read alike are told apart in words, never by their path', () => {
    expect(shown({ fee: { amount: { value: 1 } }, transfer: { amount: { value: 25 } } })).toEqual(['Transfer amount: 25', 'Fee amount: 1'])
    expect(shown({ items: [{ amount: 1 }, { amount: 2 }], amount: 3 })).toEqual(['Amount: 3', 'Items amount 1: 1', 'Items amount 2: 2'])
  })
  it('a payment to several people shows every amount and payee, past six inputs', () => {
    const items = Array.from({ length: 4 }, (_, i) => ({ note: 'n', receiver: `p${i}@x.example`, amount: { currency: 'USD', value: i + 10 } }))
    const rows = shown({ ...filler, items })
    expect(rows).toHaveLength(12)
    for (let i = 0; i < 4; i++) expect(rows).toEqual(expect.arrayContaining([`Items amount ${i + 1}: ${i + 10}`, `Receiver ${i + 1}: p${i}@x.example`]))
  })
  const who = { name: 'Mei', email: 'mei@kestrel.example', phone: 'x', iban: 'GB1x', bic: 'KESTGB', bank_name: 'Kestrel' }
  it.each([
    ['a negative one', { amount: -5000, recipient: who }, ['Amount: -5000']],
    ['one with its currency in it', { amount: 'USD 25000.00', recipient: who }, ['Amount: USD 25000.00']],
    ['a very large one', { amount: 1e21, recipient: who }, ['Amount: 1e+21']],
    ['one only called a value', { value: 250000, currency: 'USD', recipient: who }, ['Value: 250000', 'Currency: USD']],
    ['a plain list', { amounts: [9000, 8000], recipient: who }, ['Amounts 1: 9000', 'Amounts 2: 8000']],
    ['a sum beside a fee', { sum: 250000, recipient: who, fee: { amount: 3 } }, ['Sum: 250000', 'Fee amount: 3']],
    ['one in words nobody listed', { recipient: { ...who, payout: '$1,200' }, fee: { amount: 3 } }, ['Recipient payout: $1,200', 'Fee amount: 3']],
    ['one under a name with a colon in it', { recipient: who, 'pay: now': 700 }, ['["pay: now"]: 700']],
  ])('a payee with many details never hides an amount: %s', (_, args, want) => {
    const rows = shown(args)
    expect(rows).toEqual(expect.arrayContaining(want))
    expect(rows[0]).toBe(want[0])
  })
  it('a lone fee or tax says which it is', () => {
    expect(shown({ cart_id: 'c1', tax: { amount: 2 } })[0]).toBe('Tax amount: 2')
    expect(shown({ fee: { breakdown: { amount: 2 } } })).toEqual(['Fee breakdown amount: 2'])
  })
  it('a number no name calls an amount is shown, and the card still says it shows no amount', () => {
    const c = card(undefined, { movesMoney: true, lines: argumentLines({ sum: 250000, recipient: who }) })
    expect(said(c).caption).toBe("This tool can move real money, and this card shows no amount. Ask about it if you're not sure.")
    expect(said({ ...c, lines: ['amount: -5000'] }).caption).toBe('This tool can move real money, so it always asks first.')
  })
  it('whatever a payment carries, every number not named as something else is among its shown rows, up to 40 of them', () => {
    const other = ['order_id', 'item_count', 'quantity', 'ship_date', 'type']
    const name = fc.constantFrom('amount', 'sum', 'value', 'fee', 'tax', 'recipient', 'to', 'customer', 'currency', 'items', 'memo', 'x9', 'two words', 'a: b', ...other)
    const figure = fc.oneof(fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }), fc.constantFrom('USD 25000.00', '$1,200', '-3.50', '25 USD', 'US$5', '$25k'))
    const leaf = fc.oneof(figure, fc.constantFrom('mei', 'usd', '', true, null))
    const { node } = fc.letrec<{ node: unknown }>(tie => ({
      node: fc.oneof({ depthSize: 'small' }, leaf, fc.array(tie('node'), { maxLength: 4 }), fc.dictionary(name, tie('node'), { maxKeys: 6 })),
    }))
    const numbers = (v: unknown, path: string, last: string): string[] =>
      typeof v === 'number' || (typeof v === 'string' && /\d/.test(v)) ? (other.includes(last) || last === 'currency' ? [] : [`${path}: ${JSON.stringify(v)}`])
        : v === null || typeof v !== 'object' ? []
          : Array.isArray(v) ? v.flatMap((x, i) => numbers(x, `${path}[${i}]`, last))
            : Object.entries(v).flatMap(([k, x]) => numbers(x, /^[a-z]\w*$/.test(k) ? (path === '' ? k : `${path}.${k}`) : `${path}[${JSON.stringify(k)}]`, k))
    fc.assert(fc.property(fc.dictionary(name, node, { minKeys: 1, maxKeys: 10 }), args => {
      const lines = argumentLines(args)
      const ordered = amountFirst(card(undefined, { movesMoney: true, lines }))
      expect([...ordered].sort()).toEqual([...lines].sort())
      const want = numbers(args, '', '')
      const rows = ordered.slice(0, moneyRows(lines))
      if (want.length <= 40) expect(want.filter(l => !rows.includes(l))).toEqual([])
    }), { numRuns: 1000 })
    const forty = argumentLines({ to: 'acct_2', currency: 'usd', payouts: Array.from({ length: 40 }, (_, i) => i) })
    expect(amountFirst(card(undefined, { movesMoney: true, lines: forty })).slice(0, moneyRows(forty))).toHaveLength(42)
  })
  it('a flag, an address line or a type is no payee', () => {
    const lines = argumentLines({ notify_customer: true, recipient_type: 'EMAIL', recipient: { address: { line1: 'x' } }, to: 'acct_2' })
    expect(amountFirst(card(undefined, { movesMoney: true, lines }))[0]).toBe('to: "acct_2"')
  })
  it('a waiting card loses its price the moment its time is up; an approved one keeps it', () => {
    const c = card({ ...mug, price: PRICE })
    expect(pricedNow(c, NOW + 59_999)).toBe(c)
    expect(said(pricedNow(c, NOW + 60_000))).toMatchObject({ title: 'Generate 1 image in Higgsfield', rows: expect.arrayContaining(["Price: Higgsfield's quote is out of date (!)"]) })
    const sent = { ...c, state: 'sent' as const }
    expect(pricedNow(sent, NOW + 600_000)).toBe(sent)
  })
})

describe('any other card', () => {
  it('that holds nothing but ids never says it shows what goes out', () => {
    for (const lines of [['ref: "quote:x"'], ['params.ref: "preset:x"', 'confirm: true'], ['ticket_id: 4821'], ['itemIds[0]: "a"', 'itemIds[1]: "b"'], ['id: 7']]) {
      expect(onlyPointers(lines), lines.join()).toBe(true)
      expect(captionOf(card(undefined, { lines }), 'approve').text).toBe("It goes out now. This card only shows an id, so ask what it's for if you're not sure.")
    }
  })
  it('with words in it still does', () => {
    for (const lines of [['ticket_id: 4821', 'status: "solved"'], ['text: "order_id: 4"'], ['paid: 3'], ['confirm: true'], ['This tool takes no inputs.']]) {
      expect(onlyPointers(lines), lines.join()).toBe(false)
      expect(captionOf(card(undefined, { lines }), 'approve').text).toBe('It goes out now, exactly as shown.')
    }
    expect(spendRows(card(undefined))).toEqual([])
  })
})
