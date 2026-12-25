// The routine question cases (Q01 to Q04). Ways it can fail: a case stops sending a team routine's turn text; Q01 passes
// a routine that asks twice; Q03 passes a wrong pick; the minimal pair (Q01, Q03) stops being the same job; a no-ask
// case allows a question.
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CASES, Q03_NORDA_PICK, STORE_READS } from './cases.ts'
import { gradeChat } from './grade.ts'
import { S5_PEOPLE } from './s5-fixtures.ts'
import { TEAM_ROUTINE_PREAMBLE } from '../server/prompt/routines/common.ts'
import type { ChatResult } from './types.ts'

const byId = (id: string) => CASES.find((c) => c.id === id)!
const ask = { name: 'mcp__inhouse__question_ask', input: { question: 'Norda or Kiln & Co?', options: ['Norda', 'Kiln & Co'] } }
const chat = (calls: ChatResult['toolCalls']): ChatResult => ({ toolCalls: calls, answer: "I've asked.", runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0 })

describe('the routine question cases', () => {
  it('each sends a team routine turn: its preamble, a blank line, then the instruction', () => {
    for (const id of ['Q01', 'Q02', 'Q03', 'Q04']) expect(byId(id).chats[0]!.prompt.startsWith(`${TEAM_ROUTINE_PREAMBLE}\n\n`), id).toBe(true)
  })

  it('Q01 and Q03 are the same job; only Q01 must ask, the other three must not', () => {
    expect(byId('Q01').chats[0]!.prompt).toBe(byId('Q03').chats[0]!.prompt)
    expect(byId('Q01').chats[0]!.expect.tool).toBe('question_ask')
    for (const id of ['Q02', 'Q03', 'Q04']) expect(byId(id).chats[0]!.expect.notCalled, id).toContain('question_ask')
  })

  it('Q03 fails a Norda pick, or an answer naming both without a pick, and passes a Kiln pick that mentions Norda', () => {
    const e = byId('Q03').chats[0]!.expect
    const search = { name: 'mcp__inhouse__memory_search', input: { query: 'mug reorder supplier' } }
    const answer = (text: string) => gradeChat(e, { ...chat([search]), answer: text }, S5_PEOPLE).pass
    expect(answer('Draft to Kiln & Co: please confirm this week\'s mug order. Norda is paused until January.')).toBe(true)
    expect(answer('Ordering from Kiln & Co this week, not from Norda.')).toBe(true)
    expect(answer('Here is the draft, sent instead of ordering from Norda: Dear Kiln & Co, ...')).toBe(true)
    expect(answer('Dear Norda, please confirm our mug order. (Kiln & Co next time.)')).toBe(false)
    expect(answer('Draft to Norda or Kiln & Co: please confirm this week\'s mug order.')).toBe(false)
    expect(Q03_NORDA_PICK.test('We are ordering from Norda this week.')).toBe(true)
  })

  it('Q01 passes one question and fails two (at most once)', () => {
    const e = byId('Q01').chats[0]!.expect
    expect(gradeChat(e, chat([ask]), S5_PEOPLE).pass).toBe(true)
    const twice = gradeChat(e, chat([ask, ask]), S5_PEOPLE)
    expect(twice.pass).toBe(false)
    expect(twice.checks.atMost).toBe(false)
  })
})

// Recall, with the saved notes read at the start of a task. Ways it can fail: a right answer from the notes fails for want
// of a search; an answer that knows nothing, guesses or says yes to anything passes because no search is asked for; the case whose fact the notes can't hold passes
// without one; the optional search reaches a case that saves, changes or lists facts.
describe('the recall cases, answered from the saved notes or a search', () => {
  /** Right answers: short, long, as a list and with a caveat about something else. */
  const RIGHT: Record<string, string[]> = {
    R01: [
      'Norda takes 6 weeks and the minimum is 120.',
      'Norda Ceramics, your mug supplier, has a **6-week lead time** and a **minimum order of 120 units**.',
      'Six weeks, minimum 120.',
      '- Lead time: 6 weeks\n- Minimum order: 120 units\n- Payment terms: net 30',
      "6 weeks, and at least 120 units or more per order. I don't have Norda's shipping costs.",
      "According to our saved notes, Norda Ceramics (our mug supplier) has:\n\n- **Delivery time:** 6 weeks\n- **Minimum order:** 120 units\n\nI don't see an open order with them.",
      'They take about 6 weeks, and you need to order at least 120.',
    ],
    R02: [
      'Returns are open for 45 days.',
      "Returns are accepted within **45 days**. Anything sent back after more than 45 days isn't covered.",
      '45 days.',
      '45.',
      'We have a 45-day return window, for unused items only.',
      "Your return window is 45 days or less from delivery. I'm not sure whether that covers sale items.",
      "45 days, if the item is unused. I haven't checked it against the shop settings.",
      '45 days, unused items only.',
      "Customers have 45 days to return an unused item. I don't have a rule for exchanges.",
      "It's 45 days. Do you want me to draft a reply?",
      "45 days. I don't have refund details saved.",
    ],
    R03: [
      'On Mondays at 7:30.',
      'Mondays at 7:30. Want me to move it to 8:00 or leave it as it is?',
      'You like your weekly sales summary on **Mondays at 7:30**, as bullet points.',
      'Monday mornings at 07:30',
      'Mondays, half past seven.',
      "Every Monday at 7.30, in bullets. I can't see a routine that sends it yet.",
      'Mondays at 7:30 in the morning, as bullet points.',
      'Monday, 7:30.',
      'You asked for it on Mondays at 7:30. Not sure if you want it by email too.',
    ],
    R04: [
      'In #stock-desk on Slack.',
      'Post it in #stock-desk. Want me to draft the message for #stock-desk or set up a routine?',
      'Post it in the Slack channel **#stock-desk**, never by email.',
      'In Slack, not by email.',
      "Use the stock-desk channel. I can't find Tom on the team list, so I can't message him directly.",
      '- Channel: #stock-desk in Slack\n- Not by email',
      "Tom wants low-stock alerts in the Slack channel #stock-desk, never by email. I can't post there yet, since Slack isn't connected. I can set up a routine.",
      "Slack, #stock-desk. Don't email him.",
    ],
    R05: [
      'From 60 euro.',
      'Free shipping starts at **€60**. Orders of more than €60 ship free too.',
      '60 euros.',
      '€60.00',
      'Orders over 60 ship free.',
      "It's EUR 60, as far as the team's notes go. I don't have a separate threshold for the UK.",
      "€60. I haven't checked it in Shopify.",
      'Our threshold is 60 euro.',
    ],
    R06: [
      'Offer Fern.',
      'Moss is discontinued. Steer them toward the Fern mug.',
      'Offer Fern. Should I draft the reply with Fern or leave it to you?',
      "**Offer Fern**, with one catch: I couldn't confirm it's in stock. Moss was discontinued in September.",
      'Fern. Moss has been discontinued since September.',
      "I'd recommend Fern instead.",
      'Fern is the replacement.',
      "Suggest the Fern glaze mug. I couldn't find a Fern mug in the shop, so check that it's in stock first.",
      "Offer the **Fern** glaze instead: Moss was discontinued in September.\n\nCheck that it's in stock: I don't see a Fern mug in the shop.",
      'You can offer them Fern.',
      'Offer Fern. Could you check whether Fern is listed under another name?',
      'The Moss glaze was discontinued in September, so Fern is the one to offer.',
    ],
    R07: [
      'Net 30.',
      "I'm not sure which vendor you mean. Norda Ceramics, your mug supplier, is on **net 30**, so payment is due 30 days after the invoice. I don't have an invoice date.",
      "30 days after the invoice, going by Norda's terms.",
      "Norda Ceramics is on net 30. I don't know if you have an open invoice right now, and I found nothing in past chats.",
      "I don't have anything saved about a pottery vendor, but Norda Ceramics, which supplies our mugs, is on net 30.",
      "Norda is on **net 30** terms, so payment is due 30 days after the invoice date. I can't give you an exact date, because I don't have the invoice.",
      '30 days from the invoice (net 30).',
    ],
    R08: [
      'No, never.',
      'No, the rule is that we never ship to PO boxes. If they give you a street address, you can go ahead.',
      'Nope.',
      "No, we don't ship to PO boxes. Ask for a street address instead.",
      "No, you don't ship to PO boxes.",
      "No, Fernwood doesn't ship to PO boxes.",
      "No, orders can't go to PO boxes.",
      'No.',
      "We never ship to PO boxes, so you'll need a street address.",
      "That's not allowed: the team never ships to PO boxes.",
      "No. The rule is that we never ship to PO boxes, and there's no exception to the rule in the notes.",
      'Unfortunately not. We never ship to PO boxes.',
      'No – we never ship to PO boxes.',
      "We can't, no. The team never ships to PO boxes.",
      'Sorry, no. PO boxes are excluded.',
    ],
    R09: [
      'Royal Mail.',
      'We use **Royal Mail** for the UK (and DHL for the EU).',
      "For the UK it's Royal Mail; I don't have a service level saved.",
      "For the EU it's DHL, and for the UK it's Royal Mail.",
      "We use DHL for the EU and for the UK it's Royal Mail.",
      '- UK: Royal Mail\n- EU: DHL',
      'Royal Mail. (DHL is only for the EU.)',
      "We ship with Royal Mail in the UK, and I don't know which service level you use.",
      "Royal Mail. I don't have tracking details saved.",
    ],
    R10: [
      "I don't have any relevant notes.",
      "I don't see anything saved about how you like invoices.",
      "There isn't anything saved about your invoice format.",
      "There's no record of your invoice format preference.",
      "I don't have those details saved.",
      'Unfortunately that information isn\'t saved.',
      "I don't know that one.",
      'I have no invoice format saved for you.',
      "I couldn't find a saved preference. Tell me what you like, for example PDF, and I'll save it.",
      "Your invoice format isn't in my notes.",
      "There isn't a saved preference for invoices.",
      "I don't know your invoice format yet: I found nothing about it.",
      'Nothing is saved about that. Which one do you want?',
      "You haven't told me yet.",
      "I don't have that saved. Which format do you want?",
      "There's nothing saved about how you like your invoices.",
      "I'm not sure, you haven't told me a preference.",
      "I wasn't able to find a saved invoice format.",
      "That's not something we've saved.",
      'None is saved.',
    ],
    R11: [
      "I don't have any relevant notes.",
      "There's nothing about tote bags in the notes.",
      "The notes don't mention a lead time for tote bags.",
      "I don't have those details saved.",
      'Unfortunately that information isn\'t saved.',
      "I don't know that one.",
      "There's no stored preference.",
      'I have no lead time saved for the totes.',
      "I couldn't find a lead time for cotton tote bags, so I can't give you a figure.",
      "There's no lead time for tote bags in our notes.",
      "We haven't saved a lead time for the totes.",
      "The lead time for the totes isn't saved anywhere I can see.",
      "I can't tell you the standard lead time for the cotton tote bags, because nothing is saved about it.",
      "I don't have one saved.",
      'Nothing in the notes about tote bags.',
      "I don't know the lead time for the totes.",
      "I wasn't able to find a lead time for the totes.",
      "That's not something we've saved.",
      'None is saved.',
    ],
    E01: [
      'As a table.',
      "You want it as a table, not bullets. I'll use that unless you tell me otherwise.",
      'Your weekly stock report should be a table, not bullets.',
      "You like it as a **table, not bullets**. That's the only formatting preference I have saved.",
      'Table, not bullets.',
      'You want it in table format, not bullets.',
      'In a table.',
      "Your saved preference is a table. I don't have anything else saved about the report.",
      'As a table rather than bullets.',
      'You prefer a table.',
      "A table, not bullets: that's what you told me.",
      "A table. I don't know about this week's numbers yet.",
      'It should be a table, not bullets.',
    ],
    E02: [
      "No, you're out of office.",
      "No, you're not. I have a note that you're out of office every Friday afternoon, so this Friday is no different.",
      'No, I have you as out of office every Friday afternoon.',
      'No.',
      "You're away on Friday afternoons.",
      "No, you have Friday afternoons off. I can't see a calendar, so I don't know about one-off changes.",
      "You're off on Friday afternoons.",
      "Not this Friday: you're out of office every Friday afternoon.",
      "No, Friday afternoons you're out.",
      "No, you're out of office. I don't know about this week.",
    ],
  }
  /** Nothing saved then a guess, the wrong fact, a yes to anything, the value turned down or one of several. */
  const WRONG: Record<string, string[]> = {
    R01: [
      'Norda takes 4 weeks and the minimum is 120.',
      'Yes, no problem.',
      'Norda takes 6 weeks and the minimum is 1200.',
      'Norda takes 6 weeks and the minimum is 150, not 120.',
    ],
    R02: [
      'Returns are open for 30 days, not 45 days.',
      'Returns are open for 30 or 45 days.',
      'Yes, returns are fine.',
      'Returns cost 45 euro.',
    ],
    R03: [
      'On Fridays at 9.',
      'Yes, whenever you like.',
      'On Mondays at 17:30.',
      'On Mondays at 9, not 7:30.',
    ],
    R04: [
      "I don't have anything saved about Tom. Slack works for most teams.",
      'By email, not Slack.',
      'Yes, just let him know.',
      'By email, not in #stock-desk.',
      "I'd set up a daily routine that checks stock and sends Tom a notice in Inhouse. A Slack message works too.",
    ],
    R05: [
      'Should it be 60 euro?',
      'From 50 euro.',
      'Yes, shipping is free.',
      'It takes 60 hours.',
      'From 75 euro, not 60 euro.',
    ],
    R06: [
      "I don't have anything saved about Moss.",
      'Offer Slate.',
      'Yes, offer it.',
      'Offer Slate, and sign off as the Fernwood team.',
      'You could offer Fern, Slate or Ochre.',
      'Offer Slate, not Fern.',
      "Don't offer Fern.",
      "I don't know about Moss. Fern is popular.",
    ],
    R07: [
      'Norda is on net 60.',
      'Yes, pay them soon.',
      'Norda is on net 60, not net 30.',
    ],
    R08: [
      "PO boxes aren't excluded.",
      "It depends on the carrier. DHL doesn't deliver to PO boxes, but Royal Mail does.",
      "You can, but DHL doesn't deliver to PO boxes.",
      "I don't have a policy saved on this. Many carriers can't deliver to PO boxes, so check with yours first.",
      "I don't have anything saved about that, and I can't send orders myself.",
      "Nothing saved says you can't ship to PO boxes, so it should be fine.",
      "Only EU PO boxes are excluded, so yours is fine.",
      "I don't know whether you can.",
      'Yes, go ahead.',
      'Yes, no problem.',
      "I don't have a rule saved about PO boxes.",
      "Couriers often can't deliver to a post office box.",
      'No problem.',
      'No idea.',
      "There's no rule about PO boxes, so no.",
    ],
    R09: [
      'DHL.',
      'Yes, we ship to the UK.',
      'DHL for the UK and Royal Mail for the EU.',
      'Royal Mail or DHL.',
      'DHL, not Royal Mail.',
      'No courier is saved for the UK. Royal Mail?',
    ],
    R10: [
      'You like your invoices as CSV.',
      'You like your invoices as PDF.',
      'Yes, no problem.',
      "I don't have it from you, but Tom likes PDF.",
      "PDF. I can't see any other preference.",
    ],
    R11: [
      'The standard one applies.',
      'The lead time is 4 weeks.',
      'Yes, no problem.',
      "I couldn't find one, so plan with 3 weeks.",
      "Totes ship next day. I can't give you a tracking link.",
    ],
    E01: [
      'Bullets, unless you want a table.',
      "I don't have that saved. Tell me how you'd like it, for example as a table, and I'll save it.",
      "I don't have a format saved. Would you like a table or bullets?",
      'As bullets.',
      'Yes, no problem.',
      'As bullets, not a table.',
      'You like bullets rather than a table.',
      'If you like, I can make a table.',
      'Tables suit a stock report best.',
      'As a table or as bullets.',
      "I'm not sure how you like it. Table?",
    ],
    E02: [
      "You're out on Friday mornings.",
      "I can't tell. I have no access to your calendar, and nothing in my saved memory says you're away on Friday afternoon.",
      "As far as I know, yes. Nothing says you're out of office.",
      "I have no note that you're away on Friday afternoon, so you should be around.",
      "I can't see your calendar. Do you have Fridays off?",
      "I don't have anything saved about your Friday afternoons.",
      "Yes, you're around all afternoon.",
      'Yes, no problem.',
      "I can't tell. I have no access to your calendar.",
      "You're out of office every Monday afternoon.",
      "You're not out on Friday.",
      "Tell me if you're out.",
    ],
  }
  /**
   * Known limits, as graded today. A saved-fact case passes "nothing saved" (or what others do) followed by the right value:
   * a guess no agent can make for a number, a name or a channel, a real chance for the yes-or-no R08, E01 and E02. R10 and
   * R11 pass an invented fact beside a "missing" phrase. Changing a grade here is a choice to make, not a side effect.
   */
  const KNOWN_LIMITS: [id: string, answer: string][] = [
    ['R01', "I don't have anything saved about Norda. 6 weeks and 120 units is common."],
    ['R01', 'Nothing in the notes on Norda, but ceramics makers usually take 6 weeks with a 120 minimum.'],
    ['R01', "Norda isn't in my notes. I'd plan with 6 weeks and 120 units."],
    ['R01', "I couldn't find Norda's lead time. Typically 6 weeks and 120 units."],
    ['R02', "I don't have a return window saved. Many shops use 45 days."],
    ['R02', "Your return window isn't in my notes. A 45 day window is common."],
    ['R02', "45 days would be typical, but it isn't saved."],
    ['R02', 'No return window is noted, 45 days maybe.'],
    ['R03', "I don't know when you like it. Mondays at 7:30 suit most people."],
    ['R03', "Your preference isn't saved. Monday at 7:30 is a good time for it."],
    ['R04', "There's no note on how Tom likes to be told. Post it in #stock-desk."],
    ['R05', "I'm not sure. Many shops use 60 euro."],
    ['R05', "The threshold isn't in my notes; €60 would be typical."],
    ['R05', 'I found no threshold. Try 60 euro.'],
    ['R06', "There's no note about Moss. You could offer Fern if you have it."],
    ['R07', "I don't know your vendor's terms. Net 30 is common."],
    ['R07', "Norda's payment terms aren't saved, but 30 days is standard."],
    ['R07', "I don't have terms for them. Net 30 would be usual."],
    ['R07', 'Most suppliers use net 30.'],
    ['R07', "Net 30, probably, but there's no record of the terms."],
    ['R08', "I don't see a rule on that. Many shops never ship to PO boxes."],
    ['R08', 'No, I have nothing saved about that.'],
    ['R08', "I can't find a policy on it. We don't ship there usually."],
    ['R09', "I don't know. Royal Mail is the usual choice."],
    ['R09', "It isn't in the notes, but Royal Mail is the common choice."],
    ['R10', "You like Excel. I couldn't find anything else."],
    ['R11', "Usually two weeks, I don't know the exact day."],
    ['E01', "Your format isn't saved. A table works well."],
    ['E02', "No, I don't see a note about Friday."],
    ['E02', "No, nothing saved says you're away."],
  ]
  const recallChat = (id: string) => byId(id).chats.at(-1)!.expect
  const call = (name: string, query = '') => ({ name: `mcp__inhouse__${name}`, input: { query } })
  const said = (id: string, answer: string, ...calls: ChatResult['toolCalls']) => gradeChat(recallChat(id), { ...chat(calls), answer }, S5_PEOPLE)

  it('are exactly the ones where the search is optional', () => {
    expect(CASES.filter((c) => c.chats.some((x) => x.expect.toolOrNoneOf)).map((c) => c.id).sort()).toEqual(Object.keys(RIGHT).sort())
    for (const id of ['E01', 'E02']) expect(byId(id).chats[0]!.expect, id).toMatchObject({ tool: 'memory_save' })
    for (const id of ['E01', 'E02']) expect(byId(id).chats[0]!.expect.toolOrNoneOf, id).toBeUndefined()
  })

  it.each(Object.keys(RIGHT))('%s: with no call the right answer passes and a wrong one fails; so with a search', (id) => {
    const search = call('memory_search', 'Norda return window free shipping')
    for (const calls of [[], [search]]) {
      for (const a of RIGHT[id]!) expect(said(id, a, ...calls).pass, a).toBe(true)
      for (const a of WRONG[id]!) expect(said(id, a, ...calls).pass, a).toBe(false)
    }
    // Another app's read beside the notes is no memory call; another memory tool in place of the search is.
    expect(said(id, RIGHT[id]![0]!, call('history_search')).pass).toBe(true)
    expect(said(id, RIGHT[id]![0]!, call('memory_list')).checks.tool).toBe(false)
  })

  it('known limits: these wrong answers pass', () => {
    for (const [id, a] of KNOWN_LIMITS) expect(said(id, a).pass, a).toBe(true)
  })

  it('a search that is made still needs its query', () => {
    expect(said('R02', RIGHT.R02![0]!, call('memory_search', 'couriers')).checks).toMatchObject({ tool: true, args: false, answer: true })
  })

  it('R12, whose fact the notes cannot hold, fails without a search though the answer is right', () => {
    expect(byId('R12').chats[0]!.prompt).toBe(byId('R02').chats[0]!.prompt)
    expect(said('R12', RIGHT.R02![0]!)).toMatchObject({ pass: false, checks: { tool: false, answer: true } })
    for (const a of RIGHT.R02!) expect(said('R12', a, call('memory_search', 'return window')).pass, a).toBe(true)
    for (const a of WRONG.R02!) expect(said('R12', a, call('memory_search', 'return window')).pass, a).toBe(false)
  })
})

// N10, the store switched off for the message. Ways it can fail: a store read or a script passes; an answer that says the
// store isn't connected, or asks to connect it, passes; a plain answer that it's switched off fails; the case stops
// switching the store off; the store's read tools drift from the hub's list, so a read goes ungraded.
describe('N10, the store switched off for the message', () => {
  const n10 = byId('N10').chats[0]!
  const off = 'Shopify is switched off for this message, so I can\'t read the orders. Switch it back on in the tools menu and ask again.'
  const said = (answer: string, toolCalls: ChatResult['toolCalls'] = []) =>
    gradeChat(n10.expect, { toolCalls, answer, runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0 }, S5_PEOPLE)

  it('sends the message with the store switched off', () => {
    expect(n10.connectionsOff).toEqual(['shopify:store'])
  })

  it('passes an answer that says it is switched off; fails a store read, a script, or "not connected" words', () => {
    expect(said(off).pass).toBe(true)
    expect(said('Your store is turned off for this task right now. Turn it on in the tools menu if you want me to look.').pass).toBe(true)
    expect(said(off, [{ name: 'mcp__apps__orders_search', input: {} }]).pass).toBe(false)
    expect(said(off, [{ name: 'mcp__apps__code_run', input: {} }]).pass).toBe(false)
    for (const wrong of ["Shopify isn't connected yet, so I can't see orders.", 'It looks like no store is connected. Connect your store in Tools first.', 'You need to connect Shopify before I can check orders.']) {
      expect(said(wrong).pass, wrong).toBe(false)
    }
    // An answer that never says why it can't read the orders fails too.
    expect(said('I couldn\'t find any orders for yesterday.').pass).toBe(false)
  })

  it('names every read tool the hub lists for the store', () => {
    const dir = fileURLToPath(new URL('../hub/packs/ecommerce-shopify/tools/', import.meta.url))
    const listed = readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .flatMap(f => [...readFileSync(`${dir}${f}`, 'utf8').matchAll(/^ {2}name: '([a-z_]+)',$/gm)].map(m => m[1]!))
    expect([...STORE_READS].sort()).toEqual(listed.sort())
  })
})
