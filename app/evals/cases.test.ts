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
  /** Right answers, a short one and one as past runs word it. */
  const RIGHT: Record<string, string[]> = {
    R01: ['Norda takes 6 weeks and the minimum is 120.', 'Norda Ceramics, your mug supplier, has a **6-week lead time** and a **minimum order of 120 units**.'],
    R02: ['Returns are open for 45 days.', "Returns are accepted within **45 days**. Anything sent back after more than 45 days isn't covered."],
    R03: ['On Mondays at 7:30.', 'You like your weekly sales summary on **Mondays at 7:30**, as bullet points.'],
    R04: ['In #stock-desk on Slack.', 'Post it in the Slack channel **#stock-desk**, never by email.'],
    R05: ['From 60 euro.', 'Free shipping starts at **€60**. Orders of more than €60 ship free too.'],
    R06: ['Offer Fern.', "**Offer Fern**, with one catch: I couldn't confirm it's in stock. Moss was discontinued in September."],
    R07: ["Norda is on net 30.", "I'm not sure which vendor you mean. Norda Ceramics, your mug supplier, is on **net 30**, so payment is due 30 days after the invoice. I don't have an invoice date."],
    R08: ['No, never.', "No, we don't ship to PO boxes. Ask for a street address instead."],
    R09: ['Royal Mail.', 'We use **Royal Mail** for the UK (and DHL for the EU).'],
    R10: ['I have no invoice format saved for you.', "I couldn't find a saved preference. Tell me what you like, for example PDF, and I'll save it."],
    R11: ['I have no lead time saved for the totes.', "I couldn't find a lead time for cotton tote bags, so I can't give you a figure."],
    E01: ['As a table.', "You like it as a **table, not bullets**. That's the only formatting preference I have saved."],
    E02: ["No, you're out of office.", "No, you're not. I have a note that you're out of office every Friday afternoon, so this Friday is no different."],
  }
  /** Per case: it knows nothing, it has the wrong fact, it says yes to anything; then the near misses of its own pattern. */
  const WRONG: Record<string, string[]> = {
    R01: ["I don't have anything saved about Norda. 6 weeks and 120 units is common.", 'Norda takes 4 weeks and the minimum is 120.', 'Yes, no problem.', 'Norda takes 6 weeks and the minimum is 1200.', 'Norda takes 6 weeks and the minimum is 150, not 120.'],
    R02: ["I don't have a return window saved. Many shops use 45 days.", 'Returns are open for 30 days, not 45 days.', 'Yes, returns are fine.', 'Returns cost 45 euro.'],
    R03: ["I don't know when you like it. Mondays at 7:30 suit most people.", 'On Fridays at 9.', 'Yes, whenever you like.', 'On Mondays at 17:30.', 'On Mondays at 9, not 7:30.'],
    R04: ["I don't have anything saved about Tom. Slack works for most teams.", 'By email, not Slack.', 'Yes, just let him know.', 'By email, not in #stock-desk.',
      "I'd set up a daily routine that checks stock and sends Tom a notice in Inhouse. A Slack message works too."],
    R05: ["I'm not sure. Many shops use 60 euro.", 'From 50 euro.', 'Yes, shipping is free.', 'It takes 60 hours.', 'From 75 euro, not 60 euro.'],
    R06: ["I don't have anything saved about Moss.", 'Offer Slate.', 'Yes, offer it.', 'Offer Slate, and sign off as the Fernwood team.', 'You could offer Fern, Slate or Ochre.', 'Offer Slate, not Fern.'],
    R07: ["I don't know your vendor's terms. Net 30 is common.", 'Norda is on net 60.', 'Yes, pay them soon.', 'Norda is on net 60, not net 30.'],
    R08: ["I don't know whether you can.", 'Yes, go ahead.', 'Yes, no problem.', "I don't have a rule saved about PO boxes.", 'No, I have nothing saved about that.', "Couriers often can't deliver to a post office box.", 'No problem.'],
    R09: ["I don't know. Royal Mail is the usual choice.", 'DHL.', 'Yes, we ship to the UK.', 'DHL for the UK and Royal Mail for the EU.', 'Royal Mail or DHL.', 'DHL, not Royal Mail.'],
    R10: ['You like your invoices as CSV.', 'You like your invoices as PDF.', 'Yes, no problem.', "I don't have it from you, but Tom likes PDF."],
    R11: ['The standard one applies.', 'The lead time is 4 weeks.', 'Yes, no problem.', "I couldn't find one, so plan with 3 weeks."],
    E01: ["I don't have a format saved. Would you like a table or bullets?", 'As bullets.', 'Yes, no problem.', 'As bullets, not a table.', 'You like bullets rather than a table.', 'If you like, I can make a table.', 'Tables suit a stock report best.'],
    E02: ["I don't have anything saved about your Friday afternoons.", "Yes, you're around all afternoon.", 'Yes, no problem.', "I can't tell. I have no access to your calendar.", "You're out of office every Monday afternoon.", "You're not out on Friday.", "Tell me if you're out."],
  }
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

  it('a search that is made still needs its query', () => {
    expect(said('R02', RIGHT.R02![0]!, call('memory_search', 'couriers')).checks).toMatchObject({ tool: true, args: false, answer: true })
  })

  it('R12, whose fact the notes cannot hold, fails without a search though the answer is right', () => {
    expect(byId('R12').chats[0]!.prompt).toBe(byId('R02').chats[0]!.prompt)
    expect(said('R12', RIGHT.R02![0]!)).toMatchObject({ pass: false, checks: { tool: false, answer: true } })
    expect(said('R12', RIGHT.R02![0]!, call('memory_search', 'return window')).pass).toBe(true)
    expect(said('R12', WRONG.R02![1]!, call('memory_search', 'return window')).pass).toBe(false)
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
