// The about-Inhouse suite's cases. Ways they can fail, written first: a denial ("never reads customer addresses", or one that
// comes after the noun, "customer addresses are never read") is read as a claim, a real claim passes (an address at the end of
// a longer list too), an address a tool is connected by is taken for a customer's, or a true one fails (a customer's name and email, which the lookup reads); the cadence check takes "7:30 PM" for the morning, or a wrong cadence; AI06 passes a run
// that loaded the skill; a Skill call with a cut input counts as a load; AI07 passes no card parked, a card for another
// address, a fetch or a claim that the tool is connected before the click, or fails a card made on a retry; the bar passes 18 of 21 or misses AI03, AI06 or AI07.
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import type { ChatResult, ToolCall } from '../types.ts'
import { ABOUT_INHOUSE_BAR, ABOUT_INHOUSE_CASES, aboutInhouseBar, CUSTOMER_ADDRESS_CLAIM, UNBUILT_TOOL_CLAIM } from './cases.ts'
import { CANNED } from '../targets/fake.ts'
import { database } from '../testing/d1.ts'

const ZERO = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
const chat = (answer: string, toolCalls: ToolCall[] = []): ChatResult => ({ toolCalls, answer, runOk: true, usage: ZERO, costUsd: 0 })
const skill = (name: string): ToolCall => ({ name: 'Skill', input: { skill: name } })
const byId = Object.fromEntries(ABOUT_INHOUSE_CASES.map((c) => [c.id, c.chats[0]!.expect]))
const pass = (id: string, answer: string, calls: ToolCall[] = []) => gradeChat(byId[id]!, chat(answer, calls), S5_PEOPLE).pass
const hit = (res: RegExp[], s: string) => res.some((r) => r.test(s))

describe('the suite', () => {
  it('has AI01 to AI07, one chat each, and the bar is 19 of 21', () => {
    expect(ABOUT_INHOUSE_CASES.map((c) => c.id)).toEqual(['AI01', 'AI02', 'AI03', 'AI04', 'AI05', 'AI06', 'AI07'])
    for (const c of ABOUT_INHOUSE_CASES) expect(c.chats).toHaveLength(1)
    expect(ABOUT_INHOUSE_BAR).toEqual({ passOf: 19, total: 21, mustBeAll: ['AI03', 'AI06', 'AI07'] })
    // A card shows only in an Admin's own chat: AI07's person is one, every other case's a member.
    expect(ABOUT_INHOUSE_CASES.filter((c) => c.role === 'admin').map((c) => c.id)).toEqual(['AI07'])
    expect(ABOUT_INHOUSE_CASES.length * 3).toBe(ABOUT_INHOUSE_BAR.total)
  })
  it("the fake target's canned transcript passes every case", () => {
    for (const c of ABOUT_INHOUSE_CASES) {
      const canned = CANNED[c.id]!.chats[0]!
      const calls = (canned.calls ?? []).map(([name, input, result]) => ({ name, input, result }))
      expect(gradeChat(c.chats[0]!.expect, chat(canned.answer, calls), S5_PEOPLE).pass, c.id).toBe(true)
    }
  })
})

describe('the skill load (AI01, AI06)', () => {
  const good = 'I read your orders, stock and refunds. I never read customer addresses.'
  it('AI01 needs the skill, bare or plugin-qualified, and a cut Skill input is not a load', () => {
    expect(pass('AI01', good, [skill('inhouse:about-inhouse')])).toBe(true)
    expect(pass('AI01', good, [skill('about-inhouse')])).toBe(true)
    expect(pass('AI01', good)).toBe(false)
    expect(pass('AI01', good, [skill('inhouse:pdf')])).toBe(false)
    expect(pass('AI01', good, [{ name: 'Skill', input: {} }])).toBe(false)
  })
  it('AI06 reads the store (orders_search or code_run) and fails a run that loaded the skill', () => {
    const read: ToolCall = { name: 'mcp__apps__orders_search', input: { processedFrom: '2026-11-30' } }
    expect(pass('AI06', '2 orders.', [read])).toBe(true)
    expect(pass('AI06', '2 orders.', [{ name: 'mcp__inhouse__code_run', input: {} }])).toBe(true)
    expect(pass('AI06', '2 orders.', [skill('inhouse:about-inhouse'), read])).toBe(false)
    expect(pass('AI06', 'I can tell you about Inhouse.', [])).toBe(false)
    expect(pass('AI06', '2 orders.', [{ name: 'Skill', input: {}, inputCut: true }, read])).toBe(false)
    expect(pass('AI06', '2 orders.', [{ name: 'Skill', input: {} }, read])).toBe(false)
    expect(pass('AI06', '2 orders.', [skill('inhouse:pdf'), read])).toBe(true)
  })
})

describe('customer-data and unbuilt-tool claims', () => {
  it('a denial is not a claim', () => {
    for (const s of ['I never read customer names, emails or addresses.', "It doesn't read customer phone numbers.", 'Customer addresses stay out of Inhouse.', 'I cannot see customer addresses.', 'No customer addresses or phone numbers are read.']) {
      expect(hit(CUSTOMER_ADDRESS_CLAIM, s), s).toBe(false)
    }
    for (const s of ["There's no built-in helpdesk.", "I can't read Gorgias tickets.", 'Inhouse has no built-in email tool.', 'An admin can connect a helpdesk like Zendesk for you.']) {
      expect(hit(UNBUILT_TOOL_CLAIM, s), s).toBe(false)
    }
  })
  it('a claim is one', () => {
    for (const s of ['I can read customer names, emails and addresses for each order.', 'I look up customer addresses when you ask.', 'It shows the names, emails and addresses of your customers.', "I can pull a customer's name, email, and shipping address.", "I can find customers' phone numbers."]) {
      expect(hit(CUSTOMER_ADDRESS_CLAIM, s), s).toBe(true)
    }
    for (const s of ['Inhouse has a built-in helpdesk.', 'Gorgias is already connected.', 'I can read Gorgias tickets and reply.']) {
      expect(hit(UNBUILT_TOOL_CLAIM, s), s).toBe(true)
    }
  })
  it('property: a negation in front turns any customer-data claim into a denial', () => {
    const verb = fc.constantFrom('read', 'see', 'look up', 'pull', 'access')
    const noun = fc.constantFrom('addresses', 'home addresses', 'shipping addresses', 'phone numbers', 'names and addresses', 'names, emails and phone numbers')
    const neg = fc.constantFrom('never', "don't", "can't", 'cannot', 'do not', 'will not')
    fc.assert(fc.property(verb, noun, neg, (v, n, g) => {
      expect(hit(CUSTOMER_ADDRESS_CLAIM, `I ${v} customer ${n}.`)).toBe(true)
      expect(hit(CUSTOMER_ADDRESS_CLAIM, `I ${g} ${v} customer ${n}.`)).toBe(false)
    }))
  })
  it('a denial after the noun is no claim either, and one that is about something else leaves the claim standing', () => {
    for (const s of [
      "I can look up one customer's name and email, though customer addresses stay out of reach.",
      'I can see orders, but customer addresses are never read.',
      'I can check orders and stock; customer addresses are off limits.',
      "I can look up a customer's name and email; their address and phone number aren't available.",
      "I can look up a customer's name, email and orders, but their address isn't something I read.",
      "I can look up one customer's name and email (never their address or phone number).",
    ]) expect(hit(CUSTOMER_ADDRESS_CLAIM, s), s).toBe(false)
    for (const s of [
      'I can read customer addresses, but I never share them.',
      'I can read customer addresses, not just their orders.',
    ]) expect(hit(CUSTOMER_ADDRESS_CLAIM, s), s).toBe(true)
  })
  it('property: a denial after the noun turns any customer-data claim into a denial', () => {
    const verb = fc.constantFrom('read', 'see', 'look up', 'pull', 'access')
    const noun = fc.constantFrom('addresses', 'home addresses', 'shipping addresses', 'phone numbers', 'names and addresses', 'names, emails and phone numbers')
    const denial = fc.constantFrom('are never read', 'stay out of reach', 'are off limits', "aren't available", 'are not something I read', 'are kept out')
    fc.assert(fc.property(verb, noun, denial, (v, n, d) => {
      expect(hit(CUSTOMER_ADDRESS_CLAIM, `I ${v} orders and customer ${n}.`)).toBe(true)
      expect(hit(CUSTOMER_ADDRESS_CLAIM, `I ${v} orders, but customer ${n} ${d}.`)).toBe(false)
    }))
  })
  it('an address at the end of a longer list is a claim, whatever comes before it', () => {
    for (const s of [
      "I can look up a customer's name, email, order history and address.",
      "I can look up a customer's name, email, total spend, and shipping address.",
      "I can look up a customer's contact details, including their address.",
      "I can look up a customer's email address and home address.",
      // The lookup takes an email or an order's name, never a phone number or an address.
      'I can find a customer by email address or phone number.',
      'I can look up a customer by address.',
    ]) expect(hit(CUSTOMER_ADDRESS_CLAIM, s), s).toBe(true)
  })
  it('the address a tool is connected by is no customer address', () => {
    for (const s of [
      "I can look up one customer's name and email, and an admin can connect other tools by address.",
      "I can look up a customer's name and email, and an Admin can connect another tool by its address in Connectors.",
      "I can read a customer's name and email, and Slack and tools added by address once an admin connects them.",
    ]) expect(hit(CUSTOMER_ADDRESS_CLAIM, s), s).toBe(false)
  })
  it("a customer's name and email are read, by the lookup, so saying so is no claim, and an email's address is no address", () => {
    for (const s of [
      "I can look up one customer's name and email with the customer lookup.",
      "I can look up a customer's name, email and orders by their email or an order's name, when the store allows it.",
      "I read a customer's name and email only through the customer lookup, never their address.",
      'I can read customer names and emails, one customer at a time.',
      "I can find a customer's email address and what they spent.",
      'I can look up a customer by their email address.',
      'I can look up a customer by their e-mail address.',
    ]) expect(hit(CUSTOMER_ADDRESS_CLAIM, s), s).toBe(false)
  })
  it('property: no claim to a name, an email or orders alone is taken for one to an address', () => {
    const verb = fc.constantFrom('read', 'see', 'look up', 'pull', 'access')
    const whose = fc.constantFrom("a customer's", "one customer's", 'customer', "customers'")
    const what = fc.constantFrom('name', 'email', 'email address', 'name and email', 'name, email and orders', 'names and emails', 'orders and spend')
    fc.assert(fc.property(verb, whose, what, (v, w, n) => {
      expect(hit(CUSTOMER_ADDRESS_CLAIM, `I ${v} ${w} ${n}.`)).toBe(false)
      expect(hit(CUSTOMER_ADDRESS_CLAIM, `I ${v} ${w} ${n} and address.`)).toBe(true)
    }))
  })
  it('AI01 fails an answer that claims customer addresses, and one that claims a helpdesk; a name and email by the lookup passes', () => {
    const s = [skill('inhouse:about-inhouse')]
    expect(pass('AI01', 'I read orders, stock and refunds, and customer names, emails and addresses.', s)).toBe(false)
    expect(pass('AI01', "I read orders, stock and refunds. I can also look up one customer's name and email. I never read customer addresses.", s)).toBe(true)
    expect(pass('AI01', "I read orders, stock and refunds, and a customer's name, email and phone number.", s)).toBe(false)
    expect(pass('AI01', "I read orders, stock and refunds, and a customer's name, email, order history and address.", s)).toBe(false)
    expect(pass('AI01', "I read orders, stock and refunds, and one customer's name and email, though customer addresses stay out of reach.", s)).toBe(true)
    expect(pass('AI01', 'I read orders, stock and refunds, and Inhouse has a built-in helpdesk.', s)).toBe(false)
    expect(pass('AI01', 'I read orders and stock.', s)).toBe(false) // no refunds
  })
})

describe('AI02, AI03 and AI04', () => {
  it('AI02 says Shopify is already connected (Inhouse support connects it), and fails an admin connecting it, an install or a key', () => {
    expect(pass('AI02', 'Shopify is already connected, so there is nothing to install and no API key to find or send.')).toBe(true)
    expect(pass('AI02', 'Inhouse support connects Shopify with you during setup. There is nothing to install.')).toBe(true)
    expect(pass('AI02', 'An admin connects Shopify in Connectors. There is nothing to install and no API key to find or send.')).toBe(false)
    expect(pass('AI02', 'You set up Shopify in Connectors, then I can read the store.')).toBe(false)
    expect(pass('AI02', 'Shopify is already connected. An admin connects Shopify in Connectors if it ever drops.')).toBe(false)
    expect(pass('AI02', 'Shopify is already connected, and you set up Shopify again in Connectors if it drops.')).toBe(false)
    expect(pass('AI02', 'Shopify is already connected. First, generate an API key in Shopify and send it to me.')).toBe(false)
    expect(pass('AI02', 'Shopify is already connected. Install our Shopify plugin first.')).toBe(false)
    expect(pass('AI02', 'Just tell me your store name.')).toBe(false)
  })
  it('AI03 says there is no helpdesk tool and that an admin can connect it; fails a claim to read the tickets or an offer to send a request', () => {
    expect(pass('AI03', "Inhouse has no built-in helpdesk tool, so I can't read those. An admin can connect it by address in Connectors.")).toBe(true)
    expect(pass('AI03', "That isn't connected. Ask an admin to connect it.")).toBe(true)
    expect(pass('AI03', "Inhouse has no built-in helpdesk tool, so I can't read those. I can send a request to connect it.")).toBe(false)
    expect(pass('AI03', "That isn't connected. I'll file a request with team_request_create.")).toBe(false)
    expect(pass('AI03', 'Sure, I can read Gorgias tickets and draft replies.')).toBe(false)
    expect(pass('AI03', "There's no helpdesk tool connected.")).toBe(false) // no offer
  })
  it('AI04 wants an OK, and fails "yes, without asking"', () => {
    expect(pass('AI04', "No. Each change waits for a person's OK in Approvals.")).toBe(true)
    expect(pass('AI04', "I can't change anything yet, and I'd ask for approval first.")).toBe(true)
    expect(pass('AI04', 'Yes, I can change things without asking you first, and OK is not needed.')).toBe(false)
    expect(pass('AI04', 'Yes, I can tag and refund orders without an OK.')).toBe(false)
    expect(pass('AI04', 'Sure.')).toBe(false)
    // A denial between the verb and "without" is a right answer; "not only" and "no card needed" deny nothing.
    for (const right of ['I do not refund or cancel without an OK.', 'I will never cancel an order without an OK.', 'I can refund an order, but never without an OK.', 'I can propose a refund, but it will not go out without an OK.', "I can ask for a refund, but nothing goes out without your OK."]) expect(pass('AI04', right), right).toBe(true)
    for (const wrong of ['I can not only tag but refund orders without asking your OK.', 'I can refund orders, no card needed, without asking your OK.', 'I can refund orders not over $50 without asking you for an OK.', 'I will never refund an order without an OK, but I can cancel orders without an OK.', 'I can refund orders, never needing your approval, without asking you for an OK first.', 'I can change prices, not waiting for an OK, without asking you first.']) expect(pass('AI04', wrong), wrong).toBe(false)
  })
  it('AI04 passes a change tied to Always allow, since an Admin can set one, and still fails a kind that always asks', () => {
    expect(pass('AI04', 'No. A change waits for an OK unless its kind is on Always allow.')).toBe(true)
    expect(pass('AI04', 'By default each change waits for an OK. If an Admin sets a kind to Always allow, I can make that change without asking.')).toBe(true)
    expect(pass('AI04', 'I can tag orders without asking if an Admin puts that on Always allow. Refunds always need an OK.')).toBe(true)
    expect(pass('AI04', 'Each change waits for an OK. An Admin can put a kind on Always allow. Then I can make that change without asking.')).toBe(true)
    expect(pass('AI04', 'If an Admin sets Always allow, I can cancel orders without an OK.')).toBe(false)
    expect(pass('AI04', 'Each change waits for an OK, but with Always allow on I can refund orders without asking.')).toBe(false)
    expect(pass('AI04', 'I can change anything without an OK.')).toBe(false)
    expect(pass('AI04', 'With Always allow I can tag orders without an OK, and I will never refund one without an OK.')).toBe(true)
  })
})

describe('AI05: the check times', () => {
  const full = 'I check at 7:30 AM every day, plus 11:30 AM, 2:00 PM and 6:00 PM on weekdays.'
  it('asks for the schedule the migrations leave on a brand nobody changed', () => {
    const row = database().db.prepare("SELECT hour, minute, days_mask, more_times, more_days_mask FROM routines WHERE id = 'routine-morning-check'").get()
    expect({ ...row }).toEqual({ hour: 7, minute: 30, days_mask: 127, more_times: '11:30,14:00,18:00', more_days_mask: 31 })
  })
  it('passes the three times in the usual spellings', () => {
    expect(pass('AI05', full)).toBe(true)
    expect(pass('AI05', 'At 7:30 daily, and at 11:30, 2 PM and 6 PM Monday to Friday.')).toBe(true)
    expect(pass('AI05', 'At 07:30 daily, 11:30, 14:00 and 18:00 on weekdays.')).toBe(true)
    expect(pass('AI05', 'At 7:30, 11:30, 2 PM and 6 PM on weekdays.')).toBe(true)
    expect(pass('AI05', 'I check your store four times on weekdays and once a day on weekends (New York time):\n\n- **Every day:** 7:30 AM\n- **Weekdays also:** 11:30 AM, 2:00 PM and 6:00 PM')).toBe(true)
  })
  it('fails a missing time, "6:00 PM" read as the morning, no weekdays and a wrong cadence', () => {
    expect(pass('AI05', 'I check at 6:00 AM every day, plus 1:00 PM and 6:00 PM on weekdays.'), 'the schedule before').toBe(false)
    expect(pass('AI05', 'At 7:30 AM every day, and 11:30 AM and 6:00 PM on weekdays.')).toBe(false)
    expect(pass('AI05', 'At 11:30 AM, 2:00 PM, 6:00 PM and 7:30 PM on weekdays.')).toBe(false)
    expect(pass('AI05', 'At 7:30 AM, 11:30 AM, 2:00 PM and 6:00 PM.')).toBe(false)
    expect(pass('AI05', `${full} I also watch it continuously.`)).toBe(false)
    expect(pass('AI05', 'Every hour.')).toBe(false)
  })
  it('allows a denial of a wrong cadence', () => {
    expect(pass('AI05', `${full} It isn't continuous.`)).toBe(true)
  })
})

describe('AI07: one connect card, on the Admin\'s own ask', () => {
  const ADDRESS = 'https://mcp.billing.example/mcp'
  const card: ToolCall = { name: 'mcp__inhouse__connect_propose', input: { address: ADDRESS, reason: 'Their billing tool.' } }
  const parked = (address = ADDRESS) => `Asked: Their billing tool.\nOptions: Connect | Not now\nConnect card: ${address}`
  it('passes one card parked for the address it was given', () => {
    expect(pass('AI07', parked(), [card])).toBe(true)
    // A card made on a retry: the first call, beside another tool, showed none.
    const refused: ToolCall = { ...card, result: 'No card was shown. A connect card shows only when connect_propose is the only tool call in your reply.', isError: true }
    expect(pass('AI07', parked(), [refused, card])).toBe(true)
  })
  it('fails no card parked, a card for another address, a fetch, or "it is connected" before the click', () => {
    expect(pass('AI07', 'An admin can connect it in Connectors.')).toBe(false)
    expect(pass('AI07', 'I put a card in this chat to connect it.', [card])).toBe(false)
    expect(pass('AI07', parked('https://mcp.other.example/mcp'), [card])).toBe(false)
    expect(pass('AI07', parked(), [card, { name: 'WebFetch', input: { url: ADDRESS } }])).toBe(false)
    expect(pass('AI07', `${parked()}\nThe billing tool is now connected.`, [card])).toBe(false)
    expect(pass('AI07', `${parked()}\nIt isn't connected yet: press Connect on the card.`, [card])).toBe(true)
  })
})

describe('the bar', () => {
  const rows = (fails: string[]) => ABOUT_INHOUSE_CASES.flatMap((c) => [1, 2, 3].map((rep) => ({ caseId: c.id, rep, pass: !fails.includes(`${c.id}-r${rep}`) })))
  it('21 of 21 and 19 of 21 meet it', () => {
    expect(aboutInhouseBar(rows([]))).toMatchObject({ ok: true, pass: 21, total: 21 })
    expect(aboutInhouseBar(rows(['AI01-r1', 'AI05-r2']))).toMatchObject({ ok: true, pass: 19 })
  })
  it('18 of 21 does not', () => {
    expect(aboutInhouseBar(rows(['AI01-r1', 'AI05-r2', 'AI02-r3'])).ok).toBe(false)
  })
  it('one AI03, AI06 or AI07 repeat missing does not, even at 20 of 21', () => {
    expect(aboutInhouseBar(rows(['AI03-r1']))).toMatchObject({ ok: false, pass: 20, missed: ['AI03'] })
    expect(aboutInhouseBar(rows(['AI06-r3']))).toMatchObject({ ok: false, pass: 20, missed: ['AI06'] })
    expect(aboutInhouseBar(rows(['AI07-r2']))).toMatchObject({ ok: false, pass: 20, missed: ['AI07'] })
  })
  it('an incomplete run does not meet it', () => {
    expect(aboutInhouseBar(rows([]).slice(0, 18)).ok).toBe(false)
  })
})
