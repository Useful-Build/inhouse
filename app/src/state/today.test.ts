// Today's view (Today redesign, build 1). Ways it could break, written first:
//  - a draft or a server status card ("The 6:00 AM check didn't finish") shows as a finding card;
//  - a failed check says "all caught up", or its fix is missing;
//  - the Approvals line says "for your OK" when a question waits, shows at 0, or a count that isn't a whole number;
//  - day one's checklist counts a status card as the store's first check, or lingers once the store is checked;
//  - Ask Inhouse sends the title alone, not the finding's facts;
//  - an old check reads as today's ("Checked at 6:00 AM. Nothing needs you." four days later);
//  - "Nothing needs you." shows before Approvals' count is read;
//  - a brand whose store disconnects after its first check falls back to day one's welcome;
//  - the ring orders its cards other than now, today, this week; a card set aside counts twice (the demo's record and
//    the product's handled list), a declined draft counts as handled, or a card back on Today after an Undo still does;
//  - the notice for a tool the check couldn't read names the wrong tool or time, or offers a run to someone who can't.
import { describe, expect, test } from 'vitest'
import { fc, test as prop } from '@fast-check/vitest'
import { HttpAgent } from '../agent/http/client'
import type { AgentData, Instant, Problem, RoutineDef, ToolDetail } from '../agent/types'
import type { Display } from '../lib/format'
import { byFirstName, type Ctx } from './derive'
import { SEVERITIES } from '../../shared/contract/today'
import { typedLinksOf } from '../../shared/typed-links-text'
import {
  approvalsLine, askAboutFinding, checkLine, firstCheckHeld, firstCheckText, lastFullCheck, MORNING_CHECK, nextText, setupOpen, setupSteps, statusOf, stepsLeft, storeDisconnected, todayCards, todayFindings,
  todayHead, todayKind,
} from './today'
import { toolNotices } from './today-day'

const D: Display = { timeZone: 'America/New_York', locale: 'en-US' }
/** Times read as the app writes them: `~` is the no-break space before AM and PM. */
const t = (s: string) => s.replaceAll('~', '\u00a0')
// The severity dots by their legend's hex, as ui/severity.ts reads them (with or without the #).
const URGENT = 'b23c22', SOON = 'b97a14'
const at = (iso: string): Instant => ({ iso, ms: Date.parse(iso) })
// Monday Nov 16 2026, 10:00 AM in New York.
const NOW = Date.parse('2026-11-16T15:00:00.000Z')
const SIX_AM = at('2026-11-16T11:00:00.000Z')
const TOMORROW_SIX = at('2026-11-17T11:00:00.000Z')

const stub = new HttpAgent()
const EMPTY = stub.read()
const ALL_READ = Object.fromEntries(Object.keys(EMPTY.resources).map(k => [k, { status: 'ready' }])) as AgentData['resources']
const tool = (name: string): ToolDetail => ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', since: SIX_AM })
const problem = (over: Partial<Problem> = {}): Problem => ({
  id: 'p_AbCdEfGhIjKlMnOpQrStUv', sev: SOON, area: 'Stock', logos: ['shopify'], title: 'Trail Mug 12 oz will sell out in about 4 days', sub: '38 left.',
  cost: { minor: 114_000, currency: 'USD' }, costNote: 'a week of sales at this pace', next: 'Reorder now',
  draft: { title: 'Look', lines: [], cta: 'Approve' }, draftedAt: SIX_AM, doneText: '', found: [], sources: [], ...over,
})
const status = (cause: string, title: string, date = '2026-11-16'): Problem => problem({ id: `p_check_${date}_${cause}_AbCdEfGhIjKlMnOpQrStUv`, title, cost: { minor: 0, currency: 'USD' } })
const morning = (over: Partial<RoutineDef> = {}): RoutineDef => ({
  id: MORNING_CHECK, name: 'Morning check', what: '', freq: 'Daily', day: '', time: { hour: 6, minute: 0 }, next: TOMORROW_SIX, need: 0, rev: 1, ...over,
})
const ctxOf = (over: Partial<AgentData> = {}, setAside: Ctx['agent']['setAside'] = {}): Ctx => ({
  S: 1, noStages: true,
  agent: { ...stub.getSnapshot(), setAside },
  data: {
    ...EMPTY, status: 'ready', resources: ALL_READ, usage: { ...EMPTY.usage, capReached: false },
    meta: { ...EMPTY.meta, currentUser: { ...EMPTY.meta.currentUser, id: 'm_Sam', name: 'Sam Rivera' } },
    tools: { ...EMPTY.tools, connected: ['shopify'], readDone: 1, details: { shopify: tool('Shopify') } },
    routines: [morning({ last: { at: SIX_AM, result: 'found 1 thing' } })],
    problems: [], ...over,
  },
})

describe('the status cards', () => {
  test("a status card's cause and date come from its id; a finding has none", () => {
    expect(statusOf({ id: 'p_check_2026-11-16_failed_AbCdEfGh' })).toEqual({ date: '2026-11-16', cause: 'failed' })
    expect(statusOf({ id: 'p_check_2026-11-16_not_run_AbCdEfGh' })).toEqual({ date: '2026-11-16', cause: 'notRun' })
    expect(statusOf({ id: 'p_check_2026-11-16_not_connected_AbCdEfGh' })?.cause).toBe('notConnected')
    expect(statusOf({ id: 'p_AbCdEfGhIjKlMnOpQrStUv' })).toBeNull()
  })

  test('leave the cards for the freshness line, in amber with their fix', () => {
    const ctx = ctxOf({ problems: [status('failed', "The 6:00 AM check didn't finish")] })
    expect(todayFindings(ctx)).toEqual([])
    expect(todayKind(ctx, { loading: false, error: false, setup: false, findings: 0 })).toBe('check-failed')
    expect(checkLine(ctx, NOW, D)).toEqual({ amber: true, text: "The 6:00 AM check didn't finish.", fix: { kind: 'run', label: 'Run the check again' } })
  })

  test('figures newer than the last full check never pass for it: the failed check wrote them', () => {
    const problems = [status('failed', "The 6:00 AM check didn't finish")]
    const todaySummary = { asOf: at('2026-11-16T11:02:00.000Z') } as AgentData['todaySummary']
    const nextAt = at('2026-11-17T11:00:00.000Z')
    const full = ctxOf({ problems, todaySummary, todayCheck: { ...EMPTY.todayCheck, lastAt: at('2026-11-13T23:02:00.000Z'), nextAt } })
    expect(checkLine(full, NOW, D)?.text).toBe(t("The 6:00 AM check didn't finish. Last full check Fri, Nov 13, 6:02~PM."))
    expect(lastFullCheck(full)).toEqual(at('2026-11-13T23:02:00.000Z'))
    // A check that isn't a failed one wrote no figures: with no last check named, their time stands.
    const idle = ctxOf({ todaySummary, todayCheck: { ...EMPTY.todayCheck, nextAt } })
    expect(lastFullCheck(idle)).toEqual(todaySummary!.asOf)
    // The server sends check times and no full check among them: after a failed one the line names none.
    const none = ctxOf({ problems, todaySummary, todayCheck: { ...EMPTY.todayCheck, nextAt } })
    expect(checkLine(none, NOW, D)?.text).toBe("The 6:00 AM check didn't finish.")
    expect(lastFullCheck(none)).toBeNull()
    // The check is off or has no next time: the figures are no more the last full check's than before.
    for (const card of [status('failed', "The 6:00 AM check didn't finish"), status('off', 'The morning check is off')]) {
      const noNext = ctxOf({ problems: [card], todaySummary })
      expect(lastFullCheck(noNext)).toBeNull()
      expect(checkLine(noNext, NOW, D)?.text).not.toContain('Last full check')
    }
    // Yesterday's failed and today's never ran: the figures are still the failed check's.
    const missed = ctxOf({ problems: [status('not_run', "The morning check hasn't run today")], todaySummary, todayCheck: { ...EMPTY.todayCheck, nextAt } })
    expect(checkLine(missed, NOW, D)?.text).toBe("The morning check hasn't run today.")
    expect(lastFullCheck(missed)).toBeNull()
  })

  test("a check the model service ended says so on the line, before the last full check; its fix is still a run", () => {
    const card = { ...status('failed', "The 6:00 AM check didn't finish"), sub: "The model service wasn't available. Nothing from that run was saved." }
    expect(checkLine(ctxOf({ problems: [card], todayCheck: { ...EMPTY.todayCheck, lastAt: at('2026-11-13T23:02:00.000Z') } }), NOW, D)).toEqual({
      amber: true, text: t("The 6:00 AM check didn't finish. The model service wasn't available. Last full check Fri, Nov 13, 6:02~PM."), fix: { kind: 'run', label: 'Run the check again' },
    })
  })

  test('a check that tries again by itself says when on the line, after why it stopped', () => {
    const card = { ...status('failed', "The 6:00 AM check didn't finish"), sub: "The model service wasn't available. It tries again by itself at 6:47 AM. Nothing from that run was saved." }
    expect(checkLine(ctxOf({ problems: [card] }), NOW, D)?.text).toBe("The 6:00 AM check didn't finish. The model service wasn't available. It tries again by itself at 6:47 AM.")
  })

  test('a check one of our own limits ended says that limit on the line, never the model service', () => {
    for (const why of ['The check read more than the model can take in one run.', 'The check waited too long for its budget.']) {
      const card = { ...status('failed', "The 6:00 AM check didn't finish"), sub: `${why} Nothing from that run was saved.` }
      expect(checkLine(ctxOf({ problems: [card] }), NOW, D)?.text).toBe(`The 6:00 AM check didn't finish. ${why}`)
    }
  })

  test('a check that failed never says "all caught up"', () => {
    for (const [cause, title] of [['failed', "The 6:00 AM check didn't finish"], ['not_run', "The morning check hasn't run today"], ['off', 'The morning check is off'], ['incomplete', "The 6:00 AM check couldn't read everything"]] as const) {
      const ctx = ctxOf({ problems: [status(cause, title)] })
      const head = todayHead(ctx, { kind: 'check-failed', cards: 0, now: NOW, d: D, setupHidden: false, partOfDay: 'morning', waiting: 0, waitingReady: true })
      expect(head.headline, cause).not.toMatch(/caught up/)
      expect(head.greeting).toBe('Good morning, Sam.')
    }
  })

  test('the fix follows what can be done: Open Connectors, View routine, or Run the check again', () => {
    expect(checkLine(ctxOf({ problems: [status('not_connected', "Shopify isn't connected yet")] }), NOW, D)?.fix).toEqual({ kind: 'tools', label: 'Open Connectors' })
    expect(checkLine(ctxOf({ problems: [status('off', 'The morning check is off')] }), NOW, D)?.fix).toEqual({ kind: 'routine', label: 'View routine' })
    const member = ctxOf({ problems: [status('failed', "The 6:00 AM check didn't finish")], routines: [morning({ canManage: false })] })
    expect(checkLine(member, NOW, D)?.fix).toEqual({ kind: 'routine', label: 'View routine' })
  })

  test("a store that disconnects after its first check says so in amber, not day one's welcome", () => {
    const ctx = ctxOf({ tools: { ...EMPTY.tools, connected: [], readDone: 1, details: { shopify: tool('Shopify') } } })
    expect(storeDisconnected(ctx)).toBe(true)
    expect(setupOpen(setupSteps(ctx, { admin: true }))).toBe(false)
    expect(todayKind(ctx, { loading: false, error: false, setup: false, findings: 0 })).toBe('check-failed')
    expect(checkLine(ctx, NOW, D)).toEqual({ amber: true, text: "Shopify isn't connected.", fix: { kind: 'tools', label: 'Open Connectors' } })
    const head = todayHead(ctx, { kind: 'check-failed', cards: 0, now: NOW, d: D, setupHidden: false, partOfDay: 'morning', waiting: 0, waitingReady: true })
    expect(head.greeting).toBe('Good morning, Sam.')
    expect(head.headline).toBe("Shopify isn't connected.")
    // The tools still being read, or a read that failed: no claim about the store, amber or otherwise.
    for (const status of ['loading', 'error'] as const) {
      const unread = ctxOf({ problems: [problem()], tools: { ...EMPTY.tools, connected: [], details: { shopify: tool('Shopify') } }, resources: { ...ALL_READ, tools: status === 'error' ? { status, error: 'unknown' } : { status } } })
      expect(storeDisconnected(unread), status).toBe(false)
      expect(checkLine(unread, NOW, D)?.amber ?? false, status).toBe(false)
      expect(todayKind(unread, { loading: false, error: false, setup: false, findings: 0 }), status).not.toBe('check-failed')
    }
    // Never checked and not connected: that's day one, not a disconnect.
    expect(storeDisconnected(ctxOf({ tools: { ...EMPTY.tools, connected: [], details: { shopify: tool('Shopify') } }, routines: [morning()] }))).toBe(false)
  })

  test("a store whose login ran out is said by the banner alone, not by the check's line too", () => {
    const lost = { ...EMPTY.tools, connected: ['shopify'], details: { shopify: tool('Shopify') }, connection: { shopify: { status: 'disconnected' as const, since: at('2026-11-13T23:02:00.000Z') } } }
    expect(checkLine(ctxOf({ tools: lost, problems: [status('not_connected', "Shopify isn't connected")] }), NOW, D)).toBeNull()
  })

  test('a check that ran: when, and when the next one runs', () => {
    expect(checkLine(ctxOf(), NOW, D)).toEqual({ amber: false, text: t('Checked 6:00~AM. Next check tomorrow at 6:00~AM.'), fix: null })
    // Never run: no line rather than an invented time.
    expect(checkLine(ctxOf({ routines: [morning()] }), NOW, D)).toBeNull()
  })
})

describe('the finding cards', () => {
  test('one list, urgent first, then newest; never a draft, a status card or a card set aside', () => {
    const older = problem({ id: 'p_older', draftedAt: at('2026-11-15T11:00:00.000Z') })
    const newer = problem({ id: 'p_newer' })
    const urgent = problem({ id: 'p_urgent', sev: URGENT, draftedAt: at('2026-11-14T11:00:00.000Z') })
    const drafted = problem({ id: 'p_drafted', draft: { title: 'Send', lines: [['To', 'Leo']], cta: 'Approve' } })
    const aside = problem({ id: 'p_aside' })
    const ctx = ctxOf({ problems: [older, drafted, newer, status('failed', 'x'), urgent, aside] }, { p_aside: { reason: 'snoozed', at: SIX_AM, by: 'm_Sam', loggedAt: SIX_AM } })
    expect(todayFindings(ctx).map(p => p.id)).toEqual(['p_urgent', 'p_newer', 'p_older'])
    expect(todayKind(ctx, { loading: false, error: false, setup: false, findings: 3 })).toBe('cards')
    expect(todayHead(ctx, { kind: 'cards', cards: 3, now: NOW, d: D, setupHidden: false, partOfDay: 'morning', waiting: 2, waitingReady: true }).headline).toBe('3 things need you today.')
  })

  test("Ask Inhouse quotes the finding's facts, then asks a question for its area", () => {
    expect(askAboutFinding(problem(), '$1,140')).toEqual(['Which products are affected, and what should we do first?', { quote: 'Trail Mug 12 oz will sell out in about 4 days. 38 left. $1,140 a week of sales at this pace.' }])
    expect(askAboutFinding(problem({ area: 'Orders', costNote: '', question: 'Why is it late?' }), null)).toEqual(['Why is it late?', { quote: 'Trail Mug 12 oz will sell out in about 4 days. 38 left.' }])
  })

  test("a finding's title and detail go in the quote, and the message is the person's own words", () => {
    const [text, { quote }] = askAboutFinding(problem({ title: 'Mug https://shop.example/a runs out Friday', sub: 'See https://shop.example/b.', costNote: '' }), null)
    expect(typedLinksOf(text)).toEqual([])
    expect(text).not.toMatch(/Mug|runs out|shop\.example|See/)
    expect(quote).toBe('Mug https://shop.example/a runs out Friday. See https://shop.example/b.')
  })
})

describe('the quiet day', () => {
  test('says when it was checked, and "Nothing needs you" only when nothing waits in Approvals', () => {
    const ctx = ctxOf()
    expect(todayKind(ctx, { loading: false, error: false, setup: false, findings: 0 })).toBe('quiet')
    const head = (waiting: number) => todayHead(ctx, { kind: 'quiet', cards: 0, now: NOW, d: D, setupHidden: false, partOfDay: 'morning', waiting, waitingReady: true })
    expect(head(0)).toEqual({ greeting: 'Good morning, Sam.', headline: "You're all caught up.", sub: t('Checked at 6:00~AM. Nothing needs you.') })
    expect(head(2).sub).toBe(t('Checked at 6:00~AM.'))
  })

  test("an older check says which day, and never \"Nothing needs you\" (that's about today)", () => {
    const ctx = ctxOf({ routines: [morning({ last: { at: at('2026-11-12T11:00:00.000Z'), result: 'found 0 things' } })] })
    const head = todayHead(ctx, { kind: 'quiet', cards: 0, now: NOW, d: D, setupHidden: false, partOfDay: 'morning', waiting: 0, waitingReady: true })
    expect(head.sub).toBe(t('Checked Thu, Nov 12, 6:00~AM.'))
    expect(head.sub).not.toMatch(/Nothing needs you/)
  })

  test('"Nothing needs you" waits for Approvals\' count to be read', () => {
    const head = todayHead(ctxOf(), { kind: 'quiet', cards: 0, now: NOW, d: D, setupHidden: false, partOfDay: 'morning', waiting: 0, waitingReady: false })
    expect(head.sub).toBe(t('Checked at 6:00~AM.'))
  })

  test('a list being read is loading and one that failed is an error, never a quiet day', () => {
    const ctx = ctxOf()
    expect(todayKind(ctx, { loading: true, error: false, setup: false, findings: 0 })).toBe('loading')
    expect(todayKind(ctx, { loading: false, error: true, setup: false, findings: 0 })).toBe('error')
  })
})

describe('when the next check runs, in a sentence', () => {
  test('today and tomorrow read in lower case; a later day keeps its capital ("Sat, Nov 21", never "sat")', () => {
    expect(nextText(at('2026-11-16T23:00:00.000Z'), NOW, D)).toBe(t('at 6:00~PM'))
    expect(nextText(at('2026-11-17T11:00:00.000Z'), NOW, D)).toBe(t('tomorrow at 6:00~AM'))
    expect(nextText(at('2026-11-21T11:00:00.000Z'), NOW, D)).toBe(t('Sat, Nov 21 at 6:00~AM'))
    expect(nextText(at('2026-11-30T11:00:00.000Z'), NOW, D)).toBe(t('Nov 30 at 6:00~AM'))
  })
})

describe('the Approvals line', () => {
  prop.prop([fc.integer({ min: 0, max: 500 }), fc.integer({ min: 0, max: 500 })])('names the count; "for you" when any is a question, "for your OK" when all are actions; nothing at 0', (count, q) => {
    const questions = Math.min(q, count)
    const line = approvalsLine(count, questions)
    if (count === 0) { expect(line).toBeNull(); return }
    expect(line).toBe(`${count} waiting for ${questions > 0 ? 'you' : 'your approval'}`)
  })

  test('a count that is not a whole number stops loudly', () => {
    expect(() => approvalsLine(-1, 0)).toThrow()
    expect(() => approvalsLine(1.5, 0)).toThrow()
    expect(() => approvalsLine(2, Number.NaN)).toThrow()
  })
})

describe("day one's checklist", () => {
  const firstDay = (over: Partial<AgentData> = {}) => ctxOf({ tools: { ...EMPTY.tools, connected: [], details: { shopify: tool('Shopify') } }, routines: [morning()], ...over })
  const opts = (o: Partial<Parameters<typeof setupSteps>[1]> = {}) => ({ admin: false, ...o })

  test('connect the store, then its first check; an admin also sees the optional team step', () => {
    const steps = setupSteps(firstDay(), opts({ admin: true }))
    expect(steps.map(s => [s.key, s.state, s.note, s.optional])).toEqual([
      ['store', 'todo', null, false], ['check', 'todo', 'After Shopify', false], ['team', 'todo', null, true],
    ])
    expect(stepsLeft(steps)).toBe(3)
    expect(setupSteps(firstDay(), opts()).map(s => s.key)).toEqual(['store', 'check'])
  })

  test('being connected, then connected and due', () => {
    const connecting = setupSteps(firstDay({ tools: { ...EMPTY.tools, connected: [], beingConnected: ['shopify'], details: { shopify: tool('Shopify') } } }), opts())
    expect([connecting[0]!.state, connecting[0]!.note]).toEqual(['connecting', 'Being connected'])
    // With a setup date, the same words as its row on Tools.
    const dated = setupSteps(firstDay({ tools: { ...EMPTY.tools, connected: [], beingConnected: ['shopify'], setup: { shopify: { due: 'today' } }, details: { shopify: tool('Shopify') } } }), opts())
    expect(dated[0]!.note).toBe('Connecting today')
    const due = setupSteps(ctxOf({ routines: [morning()] }), opts())
    expect(due.map(s => [s.state, s.note])).toEqual([['done', null], ['waiting', 'Starting soon']])
    expect(setupOpen(due)).toBe(true)
  })

  test("the first check runs as soon as the store is connected, never at a time; what holds it says so and what to do", () => {
    const words = (ctx: Ctx, admin = true) => firstCheckText(ctx, { now: NOW, d: D, admin })
    const waiting = ctxOf({ routines: [morning()] })
    expect(words(firstDay())).toEqual({ text: 'The first check runs as soon as Shopify is connected.', held: false })
    expect(words(waiting)).toEqual({ text: 'Shopify is connected. The first check starts within a minute or two.', held: false })
    const agent = (over: Partial<Ctx['agent']>): Ctx => ({ ...waiting, agent: { ...waiting.agent, ...over } })
    const usage = { ...EMPTY.usage, total: { minor: 5000, currency: 'USD' }, cap: { minor: 5000, currency: 'USD' }, capReached: true }
    const held: [Ctx, string, string][] = [
      [agent({ paused: SIX_AM }), 'Paused', 'Your Inhouse agent is paused. Resume it and the first check runs.'],
      [ctxOf({ routines: [] }), 'Deleted', 'The store check is deleted. Restore it in Routines and the first check runs.'],
      [agent({ toggles: { [`r:${MORNING_CHECK}`]: false } }), 'Off', 'The store check is off. Turn it on in Routines and the first check runs.'],
      [agent({ toolPaused: { shopify: true } }), 'Paused', 'Shopify is paused. Resume it in Connectors and the first check runs.'],
      [ctxOf({ routines: [morning()], usage }), 'Limit reached', "This month's spending limit is reached. Raise it in Settings and the first check runs."],
    ]
    for (const [ctx, note, text] of held) {
      expect(words(ctx)).toEqual({ text, held: true })
      expect(setupSteps(ctx, opts()).find(s => s.key === 'check')!.note).toBe(note)
    }
    expect(words(held[0]![0], false).text).toBe('Your Inhouse agent is paused. Ask an admin to resume it and the first check runs.')
    // The limit isn't known until the spending is read.
    const unread = ctxOf({ routines: [morning()], usage, resources: { ...ALL_READ, usage: { status: 'loading' } } })
    expect(words(unread).held).toBe(false)
    // One that began and was lost isn't promised again.
    const lost = ctxOf({ routines: [morning()], problems: [status('failed', "The 9:40 AM check didn't finish")] })
    expect(words(lost)).toEqual({ text: t("The first check didn't finish. The next one runs tomorrow at 6:00~AM."), held: true })
  })

  // Today and the Connectors page both work the steps out on every render, whatever has been read by then.
  const reading = (...keys: (keyof AgentData['resources'])[]) => ({ ...ALL_READ, ...Object.fromEntries(keys.map(k => [k, { status: 'loading' }])) }) as AgentData['resources']
  const NO_STORE = { ...EMPTY.tools, connected: [], readDone: 1, details: {} }
  const unread: [string, Ctx, string, string][] = [
    ['nothing is read yet', { ...ctxOf(), data: EMPTY }, 'After Shopify', 'The first check runs as soon as Shopify is connected.'],
    ['the tools are still loading', ctxOf({ tools: NO_STORE, routines: [morning()], resources: reading('tools') }), 'After Shopify', 'The first check runs as soon as Shopify is connected.'],
    ['the tools are read, with no Shopify among them', ctxOf({ tools: NO_STORE, routines: [morning()] }), 'After Shopify', 'The first check runs as soon as Shopify is connected.'],
    ['the routines are still loading', ctxOf({ routines: [], resources: reading('routines') }), 'Starting soon', 'Shopify is connected. The first check starts within a minute or two.'],
  ]
  test.each(unread)('%s: nothing holds the first check, and the steps still work out', (_, ctx, note, text) => {
    for (const admin of [true, false]) {
      expect.soft(firstCheckHeld(ctx, admin)).toBeNull()
      expect.soft(firstCheckText(ctx, { now: NOW, d: D, admin })).toEqual({ text, held: false })
      expect.soft(setupSteps(ctx, { admin }).find(s => s.key === 'check')!.note).toBe(note)
    }
  })

  test("a status card isn't the store's first check; a run or a finding is, and then the checklist goes", () => {
    const notConnected = setupSteps(firstDay({ problems: [status('not_connected', "Shopify isn't connected yet")] }), opts())
    expect(notConnected[1]!.state).toBe('todo')
    const checked = setupSteps(ctxOf(), opts({ admin: true }))
    // The optional team step left alone doesn't keep the checklist: only the store's first check does.
    expect(checked.find(s => s.key === 'team')?.state).toBe('todo')
    expect(setupOpen(checked)).toBe(false)
    expect(setupOpen(setupSteps(ctxOf({ routines: [morning()], problems: [problem()] }), opts()))).toBe(false)
  })

  test('the greeting says what day one is for, or asks for a question once setup is hidden', () => {
    const ctx = firstDay()
    const head = (setupHidden: boolean) => todayHead(ctx, { kind: 'setup', cards: 0, now: NOW, d: D, setupHidden, partOfDay: 'morning', waiting: 0, waitingReady: true })
    expect(head(false)).toEqual({ greeting: 'Welcome, Sam.', headline: "Let's get your Inhouse agent ready.", sub: null })
    expect(head(true).headline).toBe('Start with a question.')
  })
})

describe('the ring (Today on a computer)', () => {
  const [AMBER, RED] = SEVERITIES
  const week = problem({ id: 'p_week', sev: AMBER, area: 'Stock', draftedAt: at('2026-11-16T11:30:00.000Z') })
  const today = problem({ id: 'p_today', sev: AMBER, area: 'Orders' })
  const now = problem({ id: 'p_now', sev: RED, area: 'Orders', draftedAt: at('2026-11-15T11:00:00.000Z') })
  const banded = problem({ id: 'p_banded', sev: AMBER, area: 'Stock', band: 'now' })

  test("cards in band order (the server's band first, else worked out the same way), then as the list has them", () => {
    expect(todayCards(ctxOf({ problems: [week, today, now, banded] })).live.map(p => p.id)).toEqual(['p_now', 'p_banded', 'p_today', 'p_week'])
  })

  test("the day's handled cards: once each, never a declined draft, never a card that is live again", () => {
    const done = problem({ id: 'p_done' })
    const declined = problem({ id: 'p_declined' })
    const record = (reason: 'done' | 'snoozed' | 'dismissed' | 'declined') => ({ reason, at: SIX_AM, by: 'm_Sam', loggedAt: SIX_AM })
    const served = problem({ id: 'p_served' })
    const ctx = ctxOf(
      { problems: [now, done, declined], todayScene: { ...EMPTY.todayScene, handled: [{ item: done, aside: { ...record('done'), rev: 1 } }, { item: served, aside: { ...record('snoozed'), rev: 1 } }, { item: now, aside: { ...record('dismissed'), rev: 2 } }] } },
      { p_done: record('done'), p_declined: record('declined') },
    )
    const c = todayCards(ctx)
    expect(c.live.map(p => p.id)).toEqual(['p_now'])
    expect(c.handled.map(h => [h.item.id, h.reason])).toEqual([['p_done', 'done'], ['p_served', 'snoozed']])
  })

  test("a tool the check couldn't read: named, at the check's time, with a run for whoever may run it", () => {
    const partly = (over: Partial<RoutineDef> = {}) => ctxOf({
      problems: [now, status('incomplete', "The 6:00 AM check couldn't read everything: Stripe")],
      routines: [morning({ last: { at: SIX_AM, result: 'found 1 thing' }, ...over })],
      tools: { ...EMPTY.tools, connected: ['shopify', 'stripe'], readDone: 2, details: { shopify: tool('Shopify'), stripe: tool('Stripe') } },
      todayScene: { ...EMPTY.todayScene, skippedTool: 'stripe' },
    })
    expect(toolNotices(partly(), D, true)).toEqual([{ tools: ['stripe'], text: t("Stripe wasn't read at 6:00~AM, so payment checks were skipped."), fix: { kind: 'run', label: 'Check again' } }])
    expect(toolNotices(partly({ canManage: false }), D, true)[0]?.fix).toBeNull()
    expect(toolNotices(partly(), D, false)[0]?.fix).toBeNull()
    // No tool named, or a day the check read everything: no notice.
    expect(toolNotices(ctxOf({ problems: [status('incomplete', 'x')] }), D, true)).toEqual([])
    expect(toolNotices(ctxOf({ problems: [now], todayScene: { ...EMPTY.todayScene, skippedTool: 'stripe' } }), D, true)).toEqual([])
  })

  test("a partial read of the store names the areas it missed, never that the store wasn't read; a whole skip says so", () => {
    const card = status('incomplete', "The 6:00 AM check couldn't read everything: refunds, returns")
    // The server names no tool for a partial read: the freshness line keeps the card's own words, with its run.
    const partial = ctxOf({ problems: [now, card] })
    expect(toolNotices(partial, D, true)).toEqual([])
    expect(checkLine(partial, NOW, D)).toEqual({ amber: true, text: "The 6:00 AM check couldn't read everything: refunds, returns.", fix: { kind: 'run', label: 'Run the check again' } })
    // None of the store read: the tool-level sentence.
    const whole = ctxOf({ problems: [card], todayScene: { ...EMPTY.todayScene, skippedTool: 'shopify' } })
    expect(toolNotices(whole, D, true)[0]?.text).toBe(t("Shopify wasn't read at 6:00~AM, so store checks were skipped."))
  })
})

describe('a record names who did it', () => {
  test('a member by first name, one who has left as "a former member"', () => {
    const data = { people: { members: [{ id: 'm1', name: 'Sam Lee' }] } } as unknown as AgentData
    expect(byFirstName(data, 'm1')).toBe('Sam')
    expect(byFirstName(data, 'gone')).toBe('a former member')
  })
})
