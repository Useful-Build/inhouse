// What a settled action card says of how it ended. Ways it could break, written first:
//  - a sent batch with failed items says "Sent." and what went out, so the failure reads as a clean send;
//  - a sent batch with none failed loses the server's words;
//  - a batch that failed in part and was stopped part way says "3 of 12 didn't go out" and drops the items that moved to a new card.
// And what the card's meta line, risk line and captions say. Ways they could break: the meta line drops the tool on an admins
// card, a teammate's batch reads as the viewer's own ("One approval covers ..."), a table's total keeps its middle dot, the risk
// line reads as a list instead of a sentence, an answer shows with no caption, or a connection's logo key loses its `mcp:`.
import { describe, expect, it } from 'vitest'
import type { ActionCard, ActionState } from '../../agent/types'
import { CHECK_EACH_KEY, answeredToast, buttonsOf, captionOf, factsOf, itemOutcome, kickerOf, kickerTone, logoKeyOf, metaOf, outcomeOf, phaseOf, riskLine } from './ask-card'

const sentBatch = (failedCount?: number, result = 'Sent. 9 of 12 went out') => ({
  state: 'sent', approverKind: 'person', result,
  batch: { itemCount: 12, firstLines: [], firstRows: [], totals: { records: 12, units: 12, unitsLabel: 'orders' }, ...(failedCount ? { failedCount } : {}) },
}) as unknown as ActionCard

describe('outcomeOf a sent batch', () => {
  it('keeps the server\'s words and says how many didn\'t go out when some failed', () => {
    expect(outcomeOf(sentBatch(3))).toBe('Sent. 9 of 12 went out. 3 didn’t go out.')
  })
  it('keeps the server\'s words when none failed', () => {
    expect(outcomeOf(sentBatch())).toBe('Sent. 9 of 12 went out')
  })
  it('does not drop the items that moved when a batch both failed in part and stopped', () => {
    const stopped = 'Sent. 4 of 12 went out. The other 6 moved to a new card.'
    expect(outcomeOf(sentBatch(2, stopped))).toBe(`${stopped} 2 didn’t go out.`)
  })
  it('does not double the full stop', () => {
    expect(outcomeOf(sentBatch(3, 'Sent.'))).toBe('Sent. 3 didn’t go out.')
  })
})

describe('a sent batch stopped before all of it ran', () => {
  const stopped = (over: object) => { const c = sentBatch(undefined, 'Sent. 3 of 12 went out'); return { ...c, batch: { ...c.batch!, ...over } } }
  it('is partly done, and says how many never ran apart from those that failed', () => {
    expect(kickerOf(stopped({ notRunCount: 9 }))).toBe('Partly done')
    expect(kickerTone(stopped({ notRunCount: 9 }))).toBe('part')
    expect(outcomeOf(stopped({ notRunCount: 9 }))).toBe('Sent. 3 of 12 went out. 9 didn’t run.')
    expect(outcomeOf(stopped({ failedCount: 1, notRunCount: 8 }))).toBe('Sent. 3 of 12 went out. 1 didn’t go out. 8 didn’t run.')
  })
})

describe('itemOutcome, an item of a batch', () => {
  it('says the outcome once when that is all the server\'s result says', () => {
    expect(itemOutcome({ state: 'sent', result: 'Sent.' })).toBe('Sent')
    expect(itemOutcome({ state: 'failed', result: 'It didn’t go out.' })).toBe("Didn't go out")
    expect(itemOutcome({ state: 'failed' })).toBe("Didn't go out")
  })
  it('keeps everything the result adds', () => {
    expect(itemOutcome({ state: 'failed', result: 'It didn’t go out. It was already set that way in Shopify.' })).toBe("Didn't go out. It was already set that way in Shopify.")
    expect(itemOutcome({ state: 'sent', result: 'Sent. order #1042: VIP' })).toBe('Sent. order #1042: VIP')
    expect(itemOutcome({ state: 'needs_check', result: 'It isn’t clear whether this went out.' })).toBe('Needs a check. It isn’t clear whether this went out.')
  })
  it('never takes a reason for the outcome because it looks like it', () => {
    expect(itemOutcome({ state: 'failed', result: 'It didn’t go out.Shopify was down.' })).toBe("Didn't go out. It didn’t go out.Shopify was down.")
    expect(itemOutcome({ state: 'failed', result: 'The order was cancelled. It didn’t go out.' })).toBe("Didn't go out. The order was cancelled. It didn’t go out.")
    expect(itemOutcome({ state: 'failed', result: 'Sent. Then refused.' })).toBe("Didn't go out. Sent. Then refused.")
    expect(itemOutcome({ state: 'failed', result: 'Order #1 went out. Order #2 didn’t.', partDone: true })).toBe('Partly done. Order #1 went out. Order #2 didn’t.')
  })
})

describe('kickerOf a sent card', () => {
  it('says Partly done when some of a batch didn\'t go out', () => {
    expect(kickerOf(sentBatch(3))).toBe('Partly done')
  })
  it('says Done when all of it went out', () => {
    expect(kickerOf(sentBatch())).toBe('Done')
  })
})

describe('a card a person said didn\'t go out, some of whose orders had', () => {
  it('reads as partly done, never as not gone out', () => {
    const card = { ...single({ state: 'failed' }), partDone: true as const }
    expect(kickerOf(card)).toBe('Partly done')
    expect(kickerTone(card)).toBe('part')
  })
})

const STATES: ActionState[] = ['waiting', 'approved', 'sending', 'sent', 'failed', 'needs_check', 'undone', 'denied', 'withdrawn', 'expired']
const NO = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const single = (over: Partial<ActionCard> = {}) => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'ask', state: 'waiting', title: 'Tag order 1042 VIP', lines: ['Tag: vip'],
  tool: { accountId: 'shopify:northline-outdoor', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true,
  approverKind: 'person', askedBy: 'm_A', can: { ...NO, allowOnce: true, alwaysAllow: true, deny: true }, ...over,
}) as unknown as ActionCard
const batch = (heads?: { ref: string }) => single({
  kind: 'exact', can: { ...NO, approve: true, deny: true },
  batch: { itemCount: 12, firstLines: [], firstRows: [], totals: { records: 12, units: 2400, unitsLabel: 'stock units' }, ...(heads ? { heads } : {}) },
} as Partial<ActionCard>)

describe('metaOf', () => {
  it('always names the tool, and after a wait says what kickerOf says, warning only on a check', () => {
    for (const state of STATES) {
      const card = single({ state })
      const meta = metaOf(card, 'Dana Kim')
      expect(meta.tool).toBe('Shopify')
      expect(meta.kicker).toBe(kickerOf(card, 'Dana Kim'))
      expect(meta.warn).toBe(state === 'needs_check')
    }
  })
  it('keeps the tool on an admins card an admin may answer', () => {
    const admins = single({ approverKind: 'admins', can: { ...NO, approve: true, deny: true } })
    expect(metaOf(admins, 'dana Kim')).toEqual({ tool: 'Shopify', kicker: 'Dana Kim asks an admin', warn: false })
    expect(metaOf(admins, null)).toEqual({ tool: 'Shopify', kicker: "Needs an admin's approval", warn: false })
  })
  it('still says who asks an admin on a card past a limit, which offers only a No', () => {
    const past = single({ state: 'waiting', kind: 'exact', approverKind: 'admins', can: { allowOnce: false, alwaysAllow: false, approve: false, deny: true, undo: false, resolve: false, withdraw: false } })
    expect([metaOf(past).kicker, metaOf(past, 'Dana Kim').kicker]).toEqual(["Needs an admin's approval", 'Dana Kim asks an admin'])
    expect(buttonsOf(past).map(b => b.label)).toEqual(['Change something', 'No'])
  })
  it('says what one approval covers on the viewer\'s own waiting batch, and a table\'s total with a comma', () => {
    expect(metaOf(batch()).kicker).toBe('One approval covers 2,400 stock units')
    expect(metaOf(batch({ ref: 'Item' })).kicker).toBe('12 changes, 2,400 stock units')
  })
  it('says whose a teammate\'s waiting batch is, never what it covers', () => {
    expect(metaOf(batch(), 'Priya Shah').kicker).toBe('Waiting for Priya Shah')
  })
})

describe('riskLine', () => {
  it('reads the facts as one sentence, in the same order', () => {
    const card = single({ guardrail: 'money', reachesCustomer: true, reversible: false })
    expect(riskLine(card)).toBe("Gives money to the customer, can't be taken back.")
    expect(riskLine(single({ guardrail: 'money', reversible: false }))).toBe("Can't be taken back, moves money.")
    expect(riskLine(single({ guardrail: 'count' }))).toBe('Past an auto-approval limit.')
  })
  it('is null with no sensitive fact, and for a batch', () => {
    expect(riskLine(single({ records: 30 }))).toBeNull()
    expect(riskLine(batch())).toBeNull()
  })
})

describe('captionOf', () => {
  it('says what each answer does', () => {
    const ask = single()
    expect(captionOf(ask, 'once')).toEqual({ lead: '', text: 'Just this one. It asks again next time.' })
    expect(captionOf(ask, 'always')).toEqual({ lead: '', text: "Your Inhouse agent won't ask next time." })
    expect(captionOf(ask, 'deny').text).toBe('Nothing goes out.')
    expect(captionOf(ask, 'withdraw').text).toBe('Takes your request back. Nothing goes out.')
    expect(captionOf(ask, 'sent').text).toBe('Marks it as sent.')
    expect(captionOf(ask, 'failed').text).toBe('Marks it as not sent.')
    expect(captionOf(ask, CHECK_EACH_KEY).text).toBe('Opens every change, to say for each whether it went out.')
    expect(captionOf(single({ kind: 'exact' }), 'approve').text).toBe('It goes out now, exactly as shown.')
    expect(captionOf(batch(), 'approve').text).toBe('Sends the 12 on this card. Any that arrive later wait for their own approval.')
    expect(captionOf(single({ kind: 'exact', levelTool: { name: 'create_issue', defHash: 'h' } } as Partial<ActionCard>), 'level').text)
      .toBe('Approves this use and sets create_issue to Always allow.')
  })
  it('leads Always allow\'s caption with what it covers, in the server\'s words, with the routine\'s label', () => {
    const covers = 'tagging orders VIP, up to 50 a day. Other tags still ask.'
    expect(captionOf(single({ alwaysCovers: covers }), 'always')).toEqual({ lead: 'Always allow covers ', text: covers })
    expect(captionOf(single({ alwaysCovers: covers, alwaysForRoutine: true }), 'always').lead).toBe('Always allow for this routine covers ')
  })
  it('refuses an answer it has no words for', () => {
    expect(() => captionOf(single(), 'later')).toThrow()
    expect(() => captionOf(single(), 'level')).toThrow()
  })
  it('has a caption for every answer an ordinary card offers', () => {
    for (const b of buttonsOf(single())) expect(captionOf(single(), b.key).text).not.toBe('')
  })
})

describe('logoKeyOf', () => {
  it('is a built-in\'s key before the colon, and a connection\'s whole id', () => {
    expect(logoKeyOf('shopify:northline-outdoor')).toBe('shopify')
    expect(logoKeyOf('mcp:larkdesk')).toBe('mcp:larkdesk')
  })
})

describe('only part of it was done', () => {
  const open = single({ state: 'needs_check', partDone: true, can: { ...NO, resolve: true } })
  it('asks nobody whether it went out: one answer, that they saw it', () => {
    expect(kickerOf(open)).toBe('Partly done')
    expect(buttonsOf(open).map(b => b.label)).toEqual(['Got it'])
    expect(buttonsOf(open)[0]).toMatchObject({ kind: 'resolve', outcome: 'sent' })
    expect(captionOf(open, 'sent').text).toBe('Marks it as seen. Nothing more goes out.')
    expect(answeredToast('sent', { answered: open })).toBe('Marked as seen.')
  })
  it('never turns into Done once seen', () => {
    const seen = single({ state: 'sent', partDone: true })
    expect([kickerOf(seen), kickerTone(seen)]).toEqual(['Partly done', 'part'])
  })
})

describe('a change that affects a customer without telling them', () => {
  it("doesn't say it reaches customers; one that does still says it", () => {
    expect(factsOf(single({ guardrail: 'customer', reachesCustomer: false }))).toEqual(['Shopify'])
    expect(factsOf(single({ guardrail: 'customer', reachesCustomer: true }))).toEqual(['Shopify', 'Reaches customers'])
  })
  it("a tool Inhouse reviewed doesn't ask for a closer look; one it didn't still does", () => {
    expect(factsOf(single({ guardrail: 'unreviewed', reviewed: true }))).toEqual(['Shopify'])
    expect(factsOf(single({ guardrail: 'unreviewed' }))).toEqual(['Shopify', 'Needs a closer look'])
  })
})

describe('phaseOf', () => {
  it('waits only while waiting, goes out while approved or sending, and is done in every other state', () => {
    const all: ActionState[] = ['waiting', 'approved', 'sending', 'sent', 'failed', 'needs_check', 'undone', 'denied', 'withdrawn', 'expired']
    expect(all.map(state => phaseOf({ state }))).toEqual(['wait', 'going', 'going', 'done', 'done', 'done', 'done', 'done', 'done', 'done'])
  })
})
