// What a spend's card says. Ways it can go wrong, written first: an old price reads as the price now; a missing price is
// passed over in silence; a call that is only an id claims to show what goes out; a card that doesn't spend changes.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { ActionCard } from '../../../shared/contract/actions'
import { captionOf } from './ask-card'
import { cardTitle } from './item-detail'
import { amountFirst, moneyLabels, pricedNow, saysAmount, spendRows } from './spend-words'
import { argumentLines } from '../../../server/outbox/operations/mcp-tool-call'
import { ARGS_SHOWN, argRows, onlyPointers } from './unreviewed'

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
    expect(amountFirst(card(undefined, { movesMoney: true, lines }))).toEqual([lines[2], lines[3], lines[4], lines[0], lines[1], lines[5]])
    expect(amountFirst(card(undefined, { guardrail: 'customer', lines }))).toEqual(lines)
  })
  it('a tool nobody has reviewed puts how much first too, since it may be a payment', () => {
    expect(amountFirst(card(undefined, { lines: ['order_id: 1', 'amount: 500'] }))).toEqual(['amount: 500', 'order_id: 1'])
  })
  it('how much is read with its currency on either side, and under a name for money of its own', () => {
    for (const line of ['amount: "USD 500"', 'amount: "500 USD"', 'refund: 25', 'amounts[0]: 12', 'payout: "EUR 1,200.50"', 'refunds[1].value: "$5"', 'fee: 3', 'charge_total: 9']) expect(saysAmount(line), line).toBe(true)
    for (const line of ['refund_id: 25', 'payment_type: 2', 'amount: "price 5"', 'refund: true', 'refund_reason: "late"', 'order: 500']) expect(saysAmount(line), line).toBe(false)
  })
  // A payment as the server lists it, then as its card shows it (AskCard.tsx: up to ARGS_SHOWN rows).
  const shown = (args: Record<string, unknown>) => {
    const rows = argRows(amountFirst(card(undefined, { movesMoney: true, lines: argumentLines(args) })))!
    return moneyLabels(rows).slice(0, ARGS_SHOWN).map((l, i) => `${l}: ${rows[i]!.value}`)
  }
  const who = { name: 'Mei', email: 'mei@kestrel.example', phone: 'x', iban: 'GB1x', bic: 'KESTGB', bank_name: 'Kestrel' }
  const WHO = ['Recipient name: Mei', 'Recipient email: mei@kestrel.example', 'Recipient phone: x', 'Recipient iban: GB1x', 'Recipient bic: KESTGB', 'Recipient bank name: Kestrel']
  it.each([
    ['an amount in an odd format, last', { recipient: who, amount: "CHF 500'000.-" }, [...WHO, "Amount: CHF 500'000.-"]],
    ['an amount by a name nobody listed', { recipient: who, quantity: 250000, currency: 'USDC' }, [...WHO, 'Quantity: 250000', 'Currency: USDC']],
    ['who pays beside who is paid', { from: { customer: 'cus_1' }, to: { account: 'acct_2' }, amount: 5 }, ['Amount: 5', 'From customer: cus_1', 'To account: acct_2']],
    ['a sum with a fee', { sum: 250000, recipient: who, fee: { amount: 3 } }, ['Fee amount: 3', 'Sum: 250000', ...WHO]],
    ['a list', { items: [{ amount: 1 }, { amount: 2 }] }, ['Items 1 amount: 1', 'Items 2 amount: 2']],
    ['names that read alike or say nothing', { a: { b: 1, _b: 2 }, ___: 3, 'pay: now': 4 }, ['a.b: 1', 'a._b: 2', '___: 3', '["pay: now"]: 4']],
  ])('a payment shows every input by its whole name, the values as sent: %s', (_, args, want) => {
    expect(shown(args)).toEqual(want)
  })
  it('whatever a payment carries, its card shows every input up to 40, past that at least its first six, each by a name of its own', () => {
    const name = fc.oneof(fc.string(), fc.stringMatching(/^[a-z_]{1,4}$/), fc.constantFrom('amount', 'Amount', 'fee', 'to', 'x_y', 'xY', 'a: b')).filter(k => k !== '__proto__')
    const leaf = fc.oneof(fc.string(), fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }), fc.boolean(), fc.constant(null), fc.constantFrom("CHF 500'000.-", '\u2212500000'))
    const { node } = fc.letrec<{ node: unknown }>(tie => ({
      node: fc.oneof({ depthSize: 'small' }, leaf, fc.array(tie('node'), { maxLength: 12 }), fc.dictionary(name, tie('node'), { maxKeys: 8 })),
    }))
    fc.assert(fc.property(fc.dictionary(name, node, { minKeys: 1, maxKeys: 12 }), args => {
      const lines = argumentLines(args)
      const ordered = amountFirst(card(undefined, { movesMoney: true, lines }))
      expect([...ordered].sort()).toEqual([...lines].sort())
      const labels = moneyLabels(argRows(ordered)!)
      const rows = shown(args)
      expect(rows).toHaveLength(Math.min(40, lines.length))
      expect(rows.slice(0, 6).map((r, i) => r.startsWith(labels[i]!))).not.toContain(false)
      expect(labels).not.toContain('')
      expect(new Set(labels).size).toBe(labels.length)
    }), { numRuns: 1000 })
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
