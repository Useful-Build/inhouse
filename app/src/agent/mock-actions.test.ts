// The demo's agent actions. Ways they could break, written first:
//  - a scenario that hides them still lists one, or answers for one;
//  - an approval doesn't go out at once, or goes out twice;
//  - a batch answer without what it covers, or with totals the card never showed, goes through;
//  - the list pages skip or repeat items, or end early;
//  - a No leaves items pending, or Reset demo leaves an answered card answered.
// More, written first:
//  - an ask card offers other than Allow once, Always allow and No, or a teammate's card offers the admin any button;
//  - Always allow makes no permission, makes a second one for the same holder and operation, or one with limits or
//    words other than the server's; Remove leaves it, takes a stale rev, or a Reset keeps what Always allow made;
//  - a Pause leaves a card in its hold to go out, sends back one that already went out, or gives no notice or update;
//    an approval goes through while paused;
//  - a card that needs a check settles to other words than the server's, or someone who can't resolve it does;
//  - a brand with no Slack still shows a Slack card or permission;
//  - a card or a permission drifts from the contract's schema (the server's own words: server/outbox/demo-parity.test.ts).
import { describe, expect, test } from 'vitest'
import { FIRST_LINES, ITEMS_PAGE, MockActions } from './mock-actions'
import { BATCH_PASS_EVERY_MS } from './mock-batch-run'
import { ACTION_ITEMS_PAGE, ActionCardSchema, BATCH_FIRST_LINES } from '../../shared/contract/actions'
import { PermissionSchema } from '../../shared/contract/permissions'
import { AgentError } from './types'
import { argRows, folds, hasJoiners } from '../screens/chat/unreviewed'

/** Long enough for the longest bulk change to be out. */
const ALL_OUT = 60_000

function world(o: { marked?: string | null } = {}) {
  let now = Date.UTC(2026, 10, 16, 13, 0)
  let shown = true
  let paused = false
  let role: 'admin' | 'member' = 'admin'
  const changed: { actionId: string; rev: number }[] = []
  const sentBack: { actionId: string; rev: number; atMs: number }[] = []
  const handedOver: { actionId: string; rev: number; atMs: number }[] = []
  let slack = true
  let listed: string[] = ['ops-alerts']
  // The demo starts with Larkdesk marked "members can approve" (mock.ts `DEMO_SETTINGS`).
  let marked: string | null = o.marked === undefined ? 'mcp:larkdesk' : o.marked
  const a = new MockActions({
    now: () => now, shown: () => shown, hasTool: t => t !== 'slack' || slack, listedChannels: () => listed, meId: 'm_sam', meName: () => 'Sam', memberId: id => `m_${id}`, role: () => role, session: 'testsession0', paused: () => paused,
    membersApprove: () => (marked === null ? [] : [marked]),
    changed: u => { changed.push(u) }, sentBack: u => { sentBack.push(u) }, handedOver: u => { handedOver.push(u) }, followedUp: () => {}, resumed: () => {},
  })
  return { a, tick: (ms: number) => { now += ms }, hide: (h: boolean) => { shown = !h }, pause: (p: boolean) => { paused = p }, as: (r: 'admin' | 'member') => { role = r }, noSlack: () => { slack = false }, list: (names: string[]) => { listed = names }, mark: (id: string | null) => { marked = id }, changed, sentBack, handedOver, now: () => now }
}
const byTitle = (a: MockActions, title: string) => {
  const c = a.list().find(x => x.title === title)
  if (!c) throw new Error(`no card "${title}"`)
  return c
}
/** An order's name as the store writes it ("#4512"), built so no literal reads as a colour. */
const hash = (n: number) => `#${n}`
const WHOLESALE = 'Add a tag to order 4512'
const POST = 'Post to #ops-alerts in Slack'
const GIFT = 'Add a tag to order 4377'
const PRIYA = 'Remove a tag from order 4470'
const SENT = 'Add 40 units of stock to item 8012'
const DRAFT = 'Create a draft order of 12 items'
const REDUCED = 'Remove 40 units of stock from item 8012'
const CLOSE = 'Close ticket in Larkdesk'
// The server's words, as sample-data/actions.json holds them (server/outbox/demo-parity.test.ts holds the two equal).
const SENT_TEXT = 'Sent.'
const FAILED_TEXT = 'It didn’t go out.'
const NEEDS_CHECK_TEXT = 'It isn’t clear whether this went out. Check in the tool, then say whether it did.'
const LAPSE_TEXT = { paused: 'Your Inhouse agent was paused, so this needs your approval again.', permission_removed: 'The auto-approval was removed, so this needs your approval again.', channel_not_listed: 'The channel isn’t listed any more, so this needs your approval again.' }
const refused = (run: () => unknown) => { try { run() } catch (e) { return e as AgentError } throw new Error('not refused') }

describe('the demo actions', () => {
  test("the page size and first lines are the contract's", () => {
    expect([ITEMS_PAGE, FIRST_LINES]).toEqual([ACTION_ITEMS_PAGE, BATCH_FIRST_LINES])
  })
  test('three batches (a list, a table and one that partly went out), an admins card and the single cards, newest first; none where the scenario hides them', () => {
    const { a, hide } = world()
    expect(a.list().map(c => [c.title, c.approverKind, c.batch?.itemCount ?? null, c.state])).toEqual([
      ['Tag 450 orders as “VIP”', 'person', 450, 'waiting'], ['Generate 1 image in Higgsfield', 'person', null, 'waiting'], ['Restock 12 items', 'person', 12, 'waiting'], [PRIYA, 'person', null, 'waiting'],
      ['Refund $238.00 (USD) on order 4838', 'admins', null, 'waiting'], ['Add a tag to order 4466', 'person', null, 'waiting'], [SENT, 'person', null, 'sent'],
      ['Tag 450 orders as “Loyalty”', 'person', 450, 'sent'], [DRAFT, 'person', null, 'sent'], ['Remove 12 units of stock from item 8031', 'person', null, 'failed'],
      [REDUCED, 'person', null, 'sent'], [CLOSE, 'admins', null, 'waiting'],
      ['Add a tag to order 4527', 'person', null, 'waiting'], ['Add a tag to order 4519', 'person', null, 'waiting'], [POST, 'person', null, 'waiting'], [WHOLESALE, 'person', null, 'waiting'], [GIFT, 'person', null, 'needs_check'],
      ['Hold order 4471', 'person', null, 'sent'], ['Pause selling product 5012', 'person', null, 'sent'], ['Stop overselling variant 7041', 'person', null, 'sent'],
    ])
    for (const c of a.list()) ActionCardSchema.parse(c)
    expect(byTitle(a, 'Restock 12 items').batch).toMatchObject({ totals: { records: 12, units: 2400, unitsLabel: 'stock units' }, firstRows: [{ ref: 'Item 8001', change: 'Location 601 · stock received', amount: '+20' }, {}, {}, {}, {}, {}, {}, {}, {}, {}] })
    hide(true)
    expect(a.list()).toEqual([])
    expect(refused(() => a.get('ac_demoVipTagBatch0000000')).code).toBe('not_found')
  })
  test("the batch's items page 100 at a time, in order, to the end", () => {
    const { a } = world()
    const id = a.list()[0]!.id
    const ns: number[] = []
    for (let after = 0; ;) {
      const p = a.items(id, after)
      ns.push(...p.items.map(i => i.n))
      if (p.next === undefined) break
      after = p.next
    }
    expect(ns).toEqual(Array.from({ length: 450 }, (_, i) => i + 1))
  })
  test('an approval goes out at once on the demo clock, all of it; Undo after that is refused', () => {
    const { a, tick } = world()
    const card = a.list()[0]!
    expect(refused(() => a.answer(card.id, card.rev, 'approve')).code).toBe('invalid')
    expect(refused(() => a.answer(card.id, card.rev, 'approve', { upTo: 450, totals: { records: 450, units: 451 } }))).toMatchObject({ code: 'conflict', reason: 'totals_changed' })
    const approved = a.answer(card.id, card.rev, 'approve', { upTo: 450, totals: { records: 450, units: 450 } })
    expect(approved).toMatchObject({ state: 'approved', can: { undo: false } })
    expect(approved.sendAt!.ms).toBe(approved.serverNow.ms)
    tick(ALL_OUT)
    expect(a.get(card.id)).toMatchObject({ state: 'sent', result: 'Sent. 450 of 450 went out' })
    expect(new Set(a.items(card.id, 400).items.map(i => i.state))).toEqual(new Set(['sent']))
  })
  test('an approval goes out at once, from the chat or from Approvals: no hold and no Undo', () => {
    const { a, tick } = world()
    const vip = a.list()[0]!
    const restock = byTitle(a, 'Restock 12 items')
    for (const [card, covers] of [[vip, { upTo: 450, totals: { records: 450, units: 450 } }], [restock, { upTo: 12, totals: { records: 12, units: 2400 } }]] as const) {
      const approved = a.answer(card.id, card.rev, 'approve', covers)
      expect(approved).toMatchObject({ state: 'approved', can: { undo: false, approve: false, deny: false } })
      expect(approved.sendAt!.ms).toBe(approved.serverNow.ms)
    }
    tick(0)
    // Both are on their way at once: the short one fits a pass, the long one goes in several.
    expect([a.get(vip.id).state, a.get(restock.id).state]).toEqual(['sending', 'sent'])
    tick(ALL_OUT)
    expect([a.get(vip.id).state, a.get(restock.id).state]).toEqual(['sent', 'sent'])
  })
  // Ways it could break: a stop that leaves an item going, takes back one that went out, counts wrong, is offered when nothing
  // is left, or is undone by a reload.
  test('the rest of a long bulk change can be stopped while it goes out: what went out stays, the rest never goes', () => {
    const { a, tick } = world()
    const card = a.list()[0]!
    const approved = a.answer(card.id, card.rev, 'approve', { upTo: 450, totals: { records: 450, units: 450 } })
    expect(approved.can.stopRest).toBeUndefined()
    tick(BATCH_PASS_EVERY_MS)
    const going = a.get(card.id)
    expect(going).toMatchObject({ state: 'sending', rev: approved.rev + 1, can: { stopRest: true } })
    expect(refused(() => a.stop(card.id, approved.rev)).code).toBe('conflict')
    const after = a.stop(card.id, going.rev)
    ActionCardSchema.parse(after)
    expect(after).toMatchObject({ state: 'sent', result: 'Sent. 40 of 450 went out; someone stopped the rest', batch: { itemCount: 450, notRunCount: 410 } })
    expect(after.can.stopRest).toBeUndefined()
    tick(ALL_OUT)
    const states = () => a.items(card.id, 0).items.map(i => i.state)
    expect(states()).toEqual([...Array<string>(40).fill('sent'), ...Array<string>(60).fill('withdrawn')])
    expect(refused(() => a.stop(card.id, after.rev)).code).toBe('conflict')
    const again = world()
    again.a.restore(JSON.parse(JSON.stringify(a.snapshot())))
    expect(again.a.get(card.id)).toMatchObject({ state: 'sent', batch: { notRunCount: 410 } })
    expect(again.a.items(card.id, 0).items.map(i => i.state)).toEqual(states())
  })
  test("a table's answer must carry its units: the stock the items 1 to upTo add up to", () => {
    const { a } = world()
    const restock = byTitle(a, 'Restock 12 items')
    expect(refused(() => a.answer(restock.id, restock.rev, 'approve', { upTo: 12, totals: { records: 12, units: 12 } }))).toMatchObject({ code: 'conflict', reason: 'totals_changed' })
    expect(a.answer(restock.id, restock.rev, 'approve', { upTo: 12, totals: { records: 12, units: 2400 } }).state).toBe('approved')
  })
  test('No withdraws every item; Reset demo puts every card back', () => {
    const { a } = world()
    const card = a.list()[0]!
    expect(a.answer(card.id, card.rev, 'deny', { upTo: 450, totals: { records: 450, units: 450 } }).state).toBe('denied')
    expect(new Set(a.items(card.id, 0).items.map(i => i.state))).toEqual(new Set(['withdrawn']))
    a.reset()
    expect(a.list().map(c => c.state)).toEqual(['waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'sent', 'sent', 'sent', 'failed', 'sent', 'waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'needs_check', 'sent', 'sent', 'sent'])
  })
  // A change asked for. Ways it could break: the change goes out, no new card comes, a reload loses the new one, or a batch's
  // new version comes back with its items already withdrawn.
  test('a change asked for sends nothing out and brings a new version, asked now, which a reload keeps; an empty note is refused', () => {
    for (const [title, covers] of [[WHOLESALE, undefined], ['Restock 12 items', { upTo: 12, totals: { records: 12, units: 2400 } }]] as const) {
      const { a, tick } = world()
      const card = byTitle(a, title)
      expect(refused(() => a.answer(card.id, card.rev, 'deny', covers, '  '))).toMatchObject({ code: 'invalid' })
      tick(60_000)
      expect(a.answer(card.id, card.rev, 'deny', covers, 'Only the small ones')).toMatchObject({ state: 'denied', changeNote: 'Only the small ones' })
      const next = a.list().find(c => c.title === title && c.state === 'waiting')!
      expect(next.id).not.toBe(card.id)
      expect(next.says).toContain('Only the small ones')
      expect(next.changeNote).toBeUndefined()
      expect(next.askedAt.ms).toBeGreaterThan(card.askedAt.ms)
      ActionCardSchema.parse(next)
      if (covers) expect(new Set(a.items(next.id, 0).items.map(i => i.state))).toEqual(new Set(['pending']))
      const again = world().a
      again.restore(JSON.parse(JSON.stringify(a.snapshot())))
      expect(again.list().filter(c => c.title === title).map(c => [c.id, c.state]).sort()).toEqual([[card.id, 'denied'], [next.id, 'waiting']].sort())
      expect(again.answer(next.id, next.rev, 'approve' in next.can && next.can.approve ? 'approve' : 'once', covers).state).toBe('approved')
    }
  })
  test('the card that spends has a live price and offers Approve and No only', () => {
    const { a } = world(), card = byTitle(a, 'Generate 1 image in Higgsfield')
    expect(card.spend).toMatchObject({ makes: 'image', count: 1, price: { credits: 0.15, balance: 1.73, after: 1.58 } })
    expect(card.spend!.price!.until.ms).toBeGreaterThan(card.serverNow.ms)
    expect(card.can).toMatchObject({ approve: true, deny: true, allowOnce: false, alwaysAllow: false })
    expect(card.levelTool).toBeUndefined()
  })
  test('the admins card: an admin answers it; a stale rev is a conflict with the card as it is now', () => {
    const { a } = world()
    const refund = byTitle(a, 'Refund $238.00 (USD) on order 4838')
    expect(refund).toMatchObject({ approverKind: 'admins', askedBy: 'm_dana', chatId: null, guardrail: 'money' })
    const approved = a.answer(refund.id, refund.rev, 'approve')
    // It went out at once: the stale answer's conflict carries the card as it is now, sent.
    expect(refused(() => a.answer(refund.id, refund.rev, 'deny'))).toMatchObject({ code: 'conflict', current: { state: 'sent', rev: approved.rev + 1 } })
  })

  test('a batch approved before a pause went out at once: the pause leaves it sent, with its items sent', () => {
    const { a, pause } = world()
    const card = a.list()[0]!
    a.answer(card.id, card.rev, 'approve', { upTo: 450, totals: { records: 450, units: 450 } })
    pause(true)
    a.pause()
    expect(a.get(card.id)).toMatchObject({ state: 'sent' })
    expect(new Set(a.items(card.id, 0).items.map(i => i.state))).toEqual(new Set(['sent']))
  })
})

// The unreviewed write. Ways it could break, written first:
//  - the unreviewed card isn't an exact admins card with the `unreviewed` guardrail (so the card's sentence and rows don't show), offers Allow
//    once or Always allow (no grant covers it), or names another tool or other arguments than the server's words (demo-parity.test.ts);
//  - a Member (View as) can approve it, or the Admin's card and the Member's twin are two cards for one chat message (it reads gone);
//  - it goes out before its hold, or never says it went out; Reset demo leaves it answered.
describe('the write on an unreviewed tool (M4-U2b)', () => {
  const lines = ['ticket_id: 5102', 'status: "solved"']
  test("it is an exact admins card for the Admin, in the ticket chat, with every argument and the tool's own label", () => {
    const { a } = world()
    const card = byTitle(a, CLOSE)
    ActionCardSchema.parse(card)
    expect(card).toMatchObject({
      kind: 'exact', state: 'waiting', approverKind: 'admins', guardrail: 'unreviewed', reversible: false, reachesCustomer: false, records: 1, chatId: 'ticket-refund', askedBy: 'm_sam',
      tool: { accountId: 'mcp:larkdesk', label: 'Larkdesk' }, can: { approve: true, deny: true, allowOnce: false, alwaysAllow: false, withdraw: false }, nudgeAlways: false,
    })
    expect(card.lines.slice(0, 2)).toEqual(lines)
    expect(card.lines).toHaveLength(7)
    // The demo shows the fold and the joiner note, as the product's card would.
    const rows = argRows(card.lines)!
    expect(rows.filter(r => folds(r.value)).map(r => r.label)).toEqual(['Internal note'])
    expect(hasJoiners(card.lines)).toBe(true)
    expect(rows.at(-1)).toEqual({ label: 'tags[1]', value: 'بازپرداخت\u200cشده', rawLabel: true, rawValue: false })
    expect(refused(() => a.answer(card.id, card.rev, 'once')).code).toBe('forbidden')
    expect(refused(() => a.answer(card.id, card.rev, 'always')).code).toBe('forbidden')
  })
  test('Approve goes out at once on the demo clock (no hold); No says nothing went out; Reset puts it back', () => {
    const { a } = world()
    const card = byTitle(a, CLOSE)
    const approved = a.answer(card.id, card.rev, 'approve')
    expect(approved).toMatchObject({ state: 'approved', can: { undo: false } })
    expect(a.get(card.id)).toMatchObject({ state: 'sent', result: SENT_TEXT })
    a.reset()
    expect(byTitle(a, CLOSE)).toMatchObject({ state: 'waiting', rev: 1 })
    const again = byTitle(a, CLOSE)
    expect(a.answer(again.id, again.rev, 'deny')).toMatchObject({ state: 'denied' })
  })
  test("as a Member it is the same message's twin: with Larkdesk not marked it waits for an admin, may only be withdrawn, and the chat names the twin", () => {
    const { a, as } = world({ marked: null })
    const admin = byTitle(a, CLOSE)
    as('member')
    const mine = byTitle(a, CLOSE)
    expect(mine.id).not.toBe(admin.id)
    expect(mine).toMatchObject({ waitingFor: 'an admin', approverKind: 'admins', guardrail: 'unreviewed', can: { withdraw: true, approve: false, deny: false } })
    expect(refused(() => a.answer(mine.id, mine.rev, 'approve')).code).toBe('forbidden')
    expect(refused(() => a.get(admin.id)).code).toBe('not_found')
    const part = (m: ReturnType<MockActions['messages']>[number]) => (m.role === 'agent' && m.part.type === 'ask' ? m.part.actionId : null)
    expect(a.messages('ticket-refund').map(part).filter(Boolean)).toEqual([mine.id])
    as('admin')
    expect(a.messages('ticket-refund').map(part).filter(Boolean)).toEqual([admin.id])
    as('member')
    expect(a.withdraw(mine.id, mine.rev)).toMatchObject({ state: 'withdrawn' })
  })
  // Larkdesk marked "members can approve" (the demo's mark, as the server reads `t:mcp_member_approve`).
  test('marked, the Member\'s twin is theirs: Approve and No, no waiting line, never Allow once or Always allow; it holds, then goes out', () => {
    const { a, as, tick } = world({ marked: 'mcp:larkdesk' })
    as('member')
    const mine = byTitle(a, CLOSE)
    ActionCardSchema.parse(mine)
    expect(mine).toMatchObject({ approverKind: 'person', guardrail: 'unreviewed', kind: 'exact', can: { approve: true, deny: true, withdraw: false, allowOnce: false, alwaysAllow: false } })
    expect(mine.waitingFor).toBeUndefined()
    expect(refused(() => a.answer(mine.id, mine.rev, 'always')).code).toBe('forbidden')
    expect(a.answer(mine.id, mine.rev, 'approve')).toMatchObject({ state: 'approved', can: { undo: false } })
    tick(0)
    expect(a.get(mine.id)).toMatchObject({ state: 'sent', result: SENT_TEXT })
  })
  test('with no mark when it is read, the Member\'s twin is the admins\' (a new rev), and marking Larkdesk later doesn\'t give it back', () => {
    const { a, as, mark } = world({ marked: null })
    as('member')
    expect(byTitle(a, CLOSE)).toMatchObject({ approverKind: 'admins', waitingFor: 'an admin', rev: 2, can: { approve: false, withdraw: true } })
    mark('mcp:larkdesk')
    expect(byTitle(a, CLOSE)).toMatchObject({ approverKind: 'admins', rev: 2, can: { approve: false, withdraw: true } })
  })
  test('moved or removed while it waits, it goes to the admins (a new rev) and stays theirs when the mark comes back', () => {
    for (const after of [null, 'mcp:ledgerline']) {
      const { a, as, mark, changed } = world({ marked: 'mcp:larkdesk' })
      as('member')
      const mine = byTitle(a, CLOSE)
      expect(mine).toMatchObject({ approverKind: 'person', rev: 1, can: { approve: true } })
      mark(after)
      a.handOver()
      expect(byTitle(a, CLOSE), String(after)).toMatchObject({ approverKind: 'admins', waitingFor: 'an admin', rev: 2, can: { approve: false, withdraw: true } })
      expect(changed).toContainEqual({ actionId: mine.id, rev: 2 })
      expect(refused(() => a.answer(mine.id, 2, 'approve')).code).toBe('forbidden')
      mark('mcp:larkdesk')
      a.handOver()
      expect(byTitle(a, CLOSE)).toMatchObject({ approverKind: 'admins', rev: 2 })
    }
  })
  test('unmarked before its send started (the claim reads the mark), it comes back to wait as the admins\' with the lapse line; off then on, the same (a new revision of the mark, PR #915 GPT H2)', () => {
    {
      const { a, as, mark } = world({ marked: 'mcp:larkdesk' })
      as('member')
      const mine = byTitle(a, CLOSE)
      a.answer(mine.id, mine.rev, 'approve')
      mark(null)
      a.handOver()
      expect(a.get(mine.id)).toMatchObject({ state: 'waiting', lapsed: 'The approver can no longer approve this, so it needs approval again.', approverKind: 'admins', waitingFor: 'an admin', can: { approve: false, withdraw: true } })
      mark('mcp:larkdesk')
      expect(a.get(mine.id)).toMatchObject({ approverKind: 'admins' })
    }
    {
      const { a, as, mark } = world({ marked: 'mcp:larkdesk' })
      as('member')
      const mine = byTitle(a, CLOSE)
      a.answer(mine.id, mine.rev, 'approve')
      mark(null)
      mark('mcp:larkdesk')
      a.handOver()
      expect(a.get(mine.id)).toMatchObject({ state: 'waiting', lapsed: 'The approver can no longer approve this, so it needs approval again.', approverKind: 'admins' })
    }
  })
  test('the same tool saved again while it waits is a new revision: it goes to the admins (PR #915 GPT H2)', () => {
    const { a, as, changed } = world({ marked: 'mcp:larkdesk' })
    as('member')
    const mine = byTitle(a, CLOSE)
    a.handOver()
    expect(byTitle(a, CLOSE)).toMatchObject({ approverKind: 'admins', rev: 2, can: { approve: false, withdraw: true } })
    expect(changed).toContainEqual({ actionId: mine.id, rev: 2 })
  })
  test('the Admin\'s own card is the same whatever the mark', () => {
    const { a, mark } = world()
    for (const m of [null, 'mcp:larkdesk', 'mcp:ledgerline']) {
      mark(m)
      expect(byTitle(a, CLOSE), String(m)).toMatchObject({ approverKind: 'admins', can: { approve: true, deny: true } })
    }
  })
  test('once settled, the agent picks the chat up again with its line for a card that went out, and for one that was refused', () => {
    const { a, tick } = world()
    const card = byTitle(a, CLOSE)
    a.answer(card.id, card.rev, 'approve')
    tick(0)
    a.get(card.id)
    const texts = a.followUps('ticket-refund').flatMap(m => (m.role === 'agent' && m.part.type === 'text' ? [m.part.text] : []))
    expect(texts).toEqual(['Done. Ticket 5102 is closed, and Maya has the note.'])
  })
})

describe('asking first and Always allow (the demo catch-up, PR 1)', () => {
  test("the ask cards offer Allow once, Always allow and No; the nudged one says so; a teammate's offers nothing", () => {
    const { a } = world()
    const ask = { allowOnce: true, alwaysAllow: true, approve: false, deny: true, undo: false, resolve: false, withdraw: false }
    expect(byTitle(a, WHOLESALE)).toMatchObject({ kind: 'ask', can: ask, nudgeAlways: false, chatId: 'order-tags', askedBy: 'm_sam', lines: ['Tag: Wholesale'] })
    expect(byTitle(a, POST)).toMatchObject({ kind: 'ask', can: ask, nudgeAlways: true, chatId: 'order-tags', reversible: false, tool: { label: 'Slack' } })
    const priya = byTitle(a, PRIYA)
    expect(priya).toMatchObject({ askedBy: 'm_priya', chatId: null })
    expect(Object.values(priya.can).some(Boolean)).toBe(false)
    expect(refused(() => a.answer(priya.id, priya.rev, 'once')).code).toBe('forbidden')
    // An exact card takes no Allow once or Always allow.
    const refund = byTitle(a, 'Refund $238.00 (USD) on order 4838')
    expect(refused(() => a.answer(refund.id, refund.rev, 'always')).code).toBe('forbidden')
  })

  test('Allow once goes out at once (no hold), and makes no permission', () => {
    const { a } = world()
    const before = a.permissions()
    const card = byTitle(a, WHOLESALE)
    const once = a.answer(card.id, card.rev, 'once')
    expect(once).toMatchObject({ state: 'approved', can: { undo: false } })
    expect(once.permissionId).toBeUndefined()
    expect(once.sendAt!.ms).toBe(once.serverNow.ms)
    expect(a.get(card.id)).toMatchObject({ state: 'sent', result: SENT_TEXT })
    expect(a.permissions()).toEqual(before)
  })

  test("Always allow grants the operation's permission once, with the server's words and limits, and the card names it", () => {
    const { a, now } = world()
    const card = byTitle(a, WHOLESALE)
    // The card says what Always allow covers, the server's words with the real daily limit.
    expect(card.alwaysCovers).toBe('tagging orders “Wholesale”, up to 50 a day, 5 orders at a time. Other tags still ask.')
    const always = a.answer(card.id, card.rev, 'always')
    const made = a.permissions()[0]!
    PermissionSchema.parse(made)
    expect(always.permissionId).toBe(made.id)
    // The permission covers the card's exact tags, and says so.
    expect(made).toMatchObject({
      operation: 'shopify.order.tag_add', title: 'Add tags to orders', scope: 'northline-outdoor, tag “Wholesale”', holder: { kind: 'member', memberId: 'm_sam' },
      tool: { label: 'Shopify' }, limits: { perDay: 50, unitsMax: 5, unitsLabel: 'orders', effectivePerDay: 50 }, can: { remove: true },
    })
    expect(made.grantedAt.ms).toBe(now())
    // The action goes out at once under it; the permission stays.
    expect(a.get(card.id).state).toBe('sent')
    expect(a.permissions().map(p => p.id)).toContain(made.id)
    // The nudged Slack post makes the Slack one (beside the Monday reorder list's, which covers that routine only); a second Always allow for an operation already granted makes no other.
    const post = byTitle(a, POST)
    a.answer(post.id, post.rev, 'always')
    expect(a.permissions().filter(p => p.holder.kind === 'member' && p.holder.memberId === 'm_sam').map(p => p.title).sort()).toEqual(['Add stock', 'Add tags to orders', 'Post messages to Slack', 'Post messages to Slack'])
    a.reset()
    expect(a.permissions().map(p => p.id)).toEqual(['pg_demoReorderListPost000', 'pg_demoDanaOpsAlerts00000', 'pg_demoAddStock0000000000'])
  })

  test('Remove a permission after its card went out: the card stays sent, and nothing is sent back (issue 658)', () => {
    const { a, changed, sentBack } = world()
    const card = byTitle(a, WHOLESALE)
    const always = a.answer(card.id, card.rev, 'always')
    const made = a.permissions().find(p => p.id === always.permissionId)!
    // Its going out is told as a change (as action.updated); the removal after it tells none.
    expect(a.get(card.id)).toMatchObject({ state: 'sent' })
    expect(changed).toEqual([{ actionId: card.id, rev: a.get(card.id).rev }])
    changed.length = 0
    a.removePermission(made.id, made.rev)
    expect(a.get(card.id)).toMatchObject({ state: 'sent' })
    expect(a.permissions().some(p => p.id === made.id)).toBe(false)
    expect(changed).toEqual([])
    expect(sentBack).toEqual([])
  })

  test("the seeded permissions: Sam's Add stock, Sam's for the Monday reorder list and Dana's posts to #ops-alerts, each removable; Remove checks the rev", () => {
    const { a, hide } = world()
    const list = a.permissions()
    for (const p of list) PermissionSchema.parse(p)
    expect(list.map(p => [p.title, p.scope, p.holder.kind === 'member' ? p.holder.memberId : null, p.limits.effectivePerDay, p.limits.unitsMax, p.limits.unitsLabel])).toEqual([
      ['Post messages to Slack', '#ops-alerts', 'm_sam', 50, 1, 'posts'],
      ['Post messages to Slack', '#ops-alerts', 'm_dana', 50, 1, 'posts'],
      ['Add stock', 'northline-outdoor', 'm_sam', 200, 50, 'stock units'],
    ])
    // The first is a routine grant, and names its routine; the others are people's.
    expect(list.map(p => p.routine ?? null)).toEqual([{ id: 'routine-monday-reorder-list', name: 'Monday reorder list' }, null, null])
    const stock = list[2]!
    expect(refused(() => a.removePermission(stock.id, stock.rev + 1))).toMatchObject({ code: 'conflict', current: { id: stock.id, rev: stock.rev } })
    expect(a.removePermission(stock.id, stock.rev).map(p => p.id)).toEqual([list[0]!.id, list[1]!.id])
    expect(refused(() => a.removePermission(stock.id, stock.rev)).code).toBe('not_found')
    hide(true)
    expect(a.permissions()).toEqual([])
  })

  test('unlisting #ops-alerts revokes the post permissions and sends a post in its hold back to waiting (issue 653)', () => {
    const { a, list, changed } = world()
    const post = byTitle(a, POST)
    a.answer(post.id, post.rev, 'once')
    list([])
    a.channelsChanged()
    expect(a.permissions().map(p => p.title)).toEqual(['Add stock'])
    expect(a.get(post.id)).toMatchObject({ state: 'waiting', lapsed: LAPSE_TEXT.channel_not_listed, can: { allowOnce: true } })
    expect(changed.map(u => u.actionId)).toEqual([post.id])
    // Listed again, the revoked permission stays gone, as the product's.
    list(['ops-alerts'])
    a.channelsChanged()
    expect(a.permissions().map(p => p.title)).toEqual(['Add stock'])
  })

  test('a waiting post answered after its channel left the list never goes out: its hold ends with it back to waiting, and Always allow makes no permission', () => {
    const { a, list, tick, sentBack } = world()
    const post = byTitle(a, POST)
    list([])
    a.channelsChanged()
    expect(a.answer(post.id, post.rev, 'once').state).toBe('approved')
    tick(0)
    const back = a.get(post.id)
    expect(back).toMatchObject({ state: 'waiting', lapsed: LAPSE_TEXT.channel_not_listed })
    expect(back.result).toBeUndefined()
    expect(sentBack.map(u => u.actionId)).toEqual([post.id])
    expect(a.answer(post.id, back.rev, 'always').permissionId).toBeUndefined()
    tick(0)
    expect(a.get(post.id)).toMatchObject({ state: 'waiting', lapsed: LAPSE_TEXT.channel_not_listed })
    expect(a.permissions().map(p => p.title)).toEqual(['Add stock'])
    // Listed again, the same card goes out.
    list(['ops-alerts'])
    a.answer(post.id, a.get(post.id).rev, 'once')
    tick(0)
    expect(a.get(post.id).state).toBe('sent')
  })

  test('a brand with no Slack has no Slack card or permission, and answers for neither', () => {
    const { a, noSlack } = world()
    const post = byTitle(a, POST)
    noSlack()
    expect(a.list().some(c => c.tool.label === 'Slack')).toBe(false)
    expect(a.permissions().map(p => p.title)).toEqual(['Add stock'])
    expect(refused(() => a.answer(post.id, post.rev, 'once')).code).toBe('not_found')
    expect(refused(() => a.removePermission('pg_demoDanaOpsAlerts00000', 1)).code).toBe('not_found')
  })

  test("each card carries what the store said about its order (issue 488): the batch's rows, the refund's and a tag card's", () => {
    const { a } = world()
    expect(a.list()[0]!.batch!.firstDetails![0]).toEqual({ rows: [{ ref: 'Order 3901', order: hash(3901), customer: 'Alex Moore', amount: '$642.10', currency: 'USD' }] })
    expect(byTitle(a, 'Refund $238.00 (USD) on order 4838').detail).toEqual({ rows: [{ ref: 'Order 4838', order: hash(4838), customer: 'Nora Lindqvist', amount: '$238.00', currency: 'USD' }, { ref: 'Line 48381', product: 'Trail Shell Jacket, M, Olive', sku: 'TSJ-M-OLV', quantity: 1 }] })
    expect(byTitle(a, WHOLESALE).detail).toEqual({ rows: [{ ref: 'Order 4512', order: hash(4512), customer: 'Harbor & Pine', amount: '$1,248.00', currency: 'USD' }] })
    expect(byTitle(a, SENT).detail).toBeUndefined()
  })

  test('the card that went out yesterday names the permission it ran under', () => {
    const { a } = world()
    expect(byTitle(a, SENT)).toMatchObject({ state: 'sent', result: SENT_TEXT, permissionId: 'pg_demoAddStock0000000000', can: { undo: false } })
  })

  test("Needs a check: the server's words, then It went out or It didn't go out, at the rev it was read at", () => {
    const { a } = world()
    const card = byTitle(a, GIFT)
    expect(card).toMatchObject({ state: 'needs_check', result: NEEDS_CHECK_TEXT, can: { resolve: true } })
    expect(refused(() => a.resolve(card.id, card.rev + 1, 'sent')).code).toBe('conflict')
    expect(a.resolve(card.id, card.rev, 'failed')).toMatchObject({ state: 'failed', result: FAILED_TEXT, can: { resolve: false } })
    a.reset()
    const again = byTitle(a, GIFT)
    expect(a.resolve(again.id, again.rev, 'sent')).toMatchObject({ state: 'sent', result: SENT_TEXT })
    expect(refused(() => a.resolve(byTitle(a, WHOLESALE).id, 1, 'sent')).code).toBe('conflict')
  })

  test('Pause after an approval: it already went out and stays sent; a waiting card takes no approval while paused', () => {
    const { a, pause, changed, sentBack } = world()
    const post = byTitle(a, POST)
    a.answer(post.id, post.rev, 'once')
    pause(true)
    a.pause()
    expect(a.get(post.id).state).toBe('sent')
    // Only its going out is told (as action.updated): the pause sends nothing back.
    expect(changed).toEqual([{ actionId: post.id, rev: a.get(post.id).rev }])
    expect(sentBack).toEqual([])
    const card = byTitle(a, WHOLESALE)
    expect(refused(() => a.answer(card.id, card.rev, 'once'))).toMatchObject({ code: 'conflict', reason: 'paused' })
    expect(refused(() => a.answer(card.id, card.rev, 'always'))).toMatchObject({ code: 'conflict', reason: 'paused' })
    // Resumed, it can be allowed again.
    pause(false)
    expect(a.answer(card.id, card.rev, 'once').state).toBe('approved')
    expect(a.get(card.id).state).toBe('sent')
  })
})
