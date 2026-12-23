// Today across the day. Ways it could fail, written first:
//  1. a dot says a check ran that hasn't, or a weekend shows checks that never come;
//  2. the line names the minute a check ended (2:03 PM) instead of its time, or a Run now borrows another check's;
//  3. a notice asks a member to reconnect a tool, or names one tool when two were skipped;
//  4. a card brought back shows in both lists or in neither, or a handled card loses its task;
//  5. a clear day claims the store was read when it wasn't;
//  6. a tool switched off for the check is still counted as read, shown as skipped, or missing from the receipt;
//  7. a stopped check counts a switched-off tool as one it never got to: in its "Not read" row and the ring's total;
//  8. a tool connected by address is missing from what the check read, since Tools data lists it only in `details`
//     (never in `connected`); switching it off changes nothing; Today says a switched-off tool "needs reconnecting" or
//     counts it in "of your N tools"; or a connection the check never reads is listed as read (a person's own, one
//     with no check kinds, one that never worked), or a vendor connected twice is listed twice;
//  9. a person's own connection stands in for the brand's on Today: its lost login turns a paused brand tool's notice
//     into "needs reconnecting", it keeps a switched-off tool on the receipt with no row to switch it back on, its name
//     is the one a check's row shows, or it counts as a tool the check can read when the store is gone; or the brand
//     filter spreads to what a person's own task reads (the day's picks and the new task's ideas).
import { beforeAll, describe, expect, test } from 'vitest'
import { fc, test as prop } from '@fast-check/vitest'
import { HttpAgent } from '../agent/http/client'
import type { AgentData, Instant, Problem, RoutineDef, ToolDetail } from '../agent/types'
import { NO_TODAY_FIXES, NO_TODAY_SCENE } from '../../shared/today-cards'
import type { TodayFixed } from '../../shared/contract/today'
import type { Display } from '../lib/format'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS, checkToolsOff, parseCheckToolSet } from '../../shared/contract/settings-table'
import { ToolsDataSchema } from '../../shared/contract/tools'
import type { Ctx } from './derive'
import { checkOffValue, checkReads, fillActivity, morningReadTools, todayCopy } from './derive'
import { setNow } from './display'
import { ideasInput } from './new-task-ideas'
import { MORNING_CHECK, storeDisconnected } from './today'
import { STATE_WORD, checkClock, checkDots, checkedLine, clearButSkipped, dayCards, freshnessOf, minutesIn, offTools, toolNotices, type HandledCard } from './today-day'
import { checkingTools, leadLine, receiptGroups, salesChange, sceneMeter, stillAsk, stoppedAt } from './today-scene'

const D: Display = { timeZone: 'America/New_York', locale: 'en-US' }
/** `~`: the no-break space before AM and PM. */
const t = (s: string) => s.replaceAll('~', ' ')
const at = (iso: string): Instant => ({ iso, ms: Date.parse(iso) })
/** A clock time on Tuesday Dec 15 2026 in New York ("14:03"). */
const on = (clock: string, day = '15'): Instant => at(new Date(Date.parse(`2026-12-${day}T${clock}:00.000Z`) + 5 * 3_600_000).toISOString())
const NOW = on('14:20').ms
const stub = new HttpAgent()
const EMPTY = stub.read()
const ALL_READ = Object.fromEntries(Object.keys(EMPTY.resources).map(k => [k, { status: 'ready' }])) as AgentData['resources']
const tool = (name: string): ToolDetail => ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', since: on('06:00') })
const problem = (id: string, over: Partial<Problem> = {}): Problem => ({
  id, sev: 'b97a14', area: 'Orders', logos: ['shopify'], title: `Card ${id}`, sub: '', cost: { minor: 1000, currency: 'USD' }, costNote: '', next: 'Look',
  draft: { title: 'Look', lines: [], cta: 'Approve' }, draftedAt: on('07:31'), doneText: '', found: [], sources: [], ...over,
})
const check = (over: Partial<RoutineDef> = {}): RoutineDef => ({
  id: MORNING_CHECK, name: 'Store check', what: '', freq: 'Daily', day: '', time: { hour: 7, minute: 30 },
  times: [{ hour: 7, minute: 30 }, { hour: 11, minute: 30 }, { hour: 14, minute: 0 }, { hour: 18, minute: 0 }], next: on('18:00'), need: 0, rev: 1, ...over,
})
const details = { shopify: tool('Shopify'), stripe: tool('Stripe'), klaviyo: tool('Klaviyo'), gorgias: tool('Gorgias') }
const ctxOf = (over: Partial<AgentData> = {}, setAside: Ctx['agent']['setAside'] = {}): Ctx => ({
  S: 1, noStages: true, agent: { ...stub.getSnapshot(), setAside },
  data: {
    ...EMPTY, status: 'ready', resources: ALL_READ, tools: { ...EMPTY.tools, connected: Object.keys(details), readDone: 4, details },
    routines: [check()], problems: [], todayScene: NO_TODAY_SCENE, todayCheck: { lastAt: on('14:03'), nextAt: on('18:00'), newAt: {}, escalatedIds: [] }, ...over,
  },
})
const states = (ctx: Ctx, now = NOW) => checkDots(ctx, now, D).map(x => x.state)
const skip = (key: string, name: string, reason: 'not_read' | 'login_expired' | 'paused' = 'not_read') => ({ tool: key, name, reason, areaNote: '', at: on('14:03') })

describe("the day's checks", () => {
  test('a dot per check: run up to the last one, outlined after it (failure 1)', () => {
    expect(states(ctxOf())).toEqual(['run', 'run', 'run', 'next'])
    expect(checkDots(ctxOf(), NOW, D).map(x => x.time)).toEqual(['7:30~AM', '11:30~AM', '2:00~PM', '6:00~PM'].map(t))
  })
  test('before the first check of the day nothing has run, whatever ran yesterday', () => {
    expect(states(ctxOf({ todayCheck: { lastAt: on('18:02', '14'), nextAt: on('07:30'), newAt: {}, escalatedIds: [] } }), on('07:00').ms)).toEqual(['next', 'next', 'next', 'next'])
  })
  test('a day with one check shows no later ones (the next is another day)', () => {
    expect(states(ctxOf({ todayCheck: { lastAt: on('07:32'), nextAt: on('07:30', '16'), newAt: {}, escalatedIds: [] } }), on('09:00').ms)).toEqual(['run'])
    expect(states(ctxOf({ todayCheck: { lastAt: on('07:32'), nextAt: on('07:30', '16'), newAt: {}, escalatedIds: [] } }), on('15:00').ms)).toEqual(['run'])
  })
  test('the running check and a stopped one are marked as such', () => {
    const progress = { startedAt: on('14:00'), found: null, sources: [] }
    const last = { lastAt: on('11:32'), nextAt: on('18:00'), newAt: {}, escalatedIds: [] }
    expect(states(ctxOf({ todayScene: { ...NO_TODAY_SCENE, progress }, todayCheck: last }), on('14:01').ms)).toEqual(['run', 'run', 'running', 'next'])
    const failed = problem('p_check_2026-12-15_failed_AbCdEfGhIjKlMnOpQrStUv', { draftedAt: on('14:03') })
    expect(states(ctxOf({ problems: [failed], todayCheck: last }))).toEqual(['run', 'run', 'stopped', 'next'])
  })
  test("the line names the check's own time, not the minute it ended; a Run now keeps its own (failure 2)", () => {
    expect(checkedLine(ctxOf(), NOW, D)).toBe(t('Checked 2:00~PM. Next at 6:00~PM.'))
    expect(checkClock(ctxOf(), on('15:12'), D)).toBe(t('3:12~PM'))
    expect(minutesIn(ctxOf(), on('14:03'), D)).toBe(3)
    expect(minutesIn(ctxOf(), on('15:12'), D)).toBeNull()
  })
  test("without the check's times, the routine's own last and next runs stand in", () => {
    const old = { lastAt: null, nextAt: null, newAt: {}, escalatedIds: [] }
    expect(checkedLine(ctxOf({ todayCheck: old, routines: [check({ last: { at: on('14:03'), result: 'found 1 thing' } })] }), NOW, D)).toBe(t('Checked 2:00~PM. Next at 6:00~PM.'))
    expect(checkedLine(ctxOf({ todayCheck: old }), NOW, D)).toBeNull()
  })
  prop.prop([fc.integer({ min: 0, max: 1439 }), fc.integer({ min: 0, max: 1439 })])('never more run dots than checks whose time has come', (last, now) => {
    const clock = (m: number) => on(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`)
    const [l, n] = [Math.min(last, now), Math.max(last, now)]
    const run = states(ctxOf({ todayCheck: { lastAt: clock(l), nextAt: on('18:00'), newAt: {}, escalatedIds: [] } }), clock(n).ms).filter(s => s === 'run')
    expect(run.length).toBe([450, 690, 840, 1080].filter(m => m <= l).length)
  })
  test("a card's mark: moved to Now, or new, and never both", () => {
    const ctx = ctxOf({ todayCheck: { lastAt: on('14:03'), nextAt: null, newAt: { p_a: on('11:31'), p_b: on('11:31') }, escalatedIds: ['p_b'] } })
    expect(freshnessOf(ctx, 'p_a', D)).toEqual({ kind: 'new', time: t('11:30~AM') })
    expect(freshnessOf(ctx, 'p_b', D)).toEqual({ kind: 'up', time: t('2:00~PM') })
    expect(freshnessOf(ctx, 'p_c', D)).toBeNull()
    expect(freshnessOf(ctx, 'toString', D)).toBeNull()
  })
})

describe("the tools a check couldn't read", () => {
  const withSkipped = (...skippedTools: ReturnType<typeof skip>[]) => ctxOf({ todayScene: { ...NO_TODAY_SCENE, skippedTools } })
  /** The same day with these tools' sign-ins ended now, as Tools shows them. */
  const lostNow = (ctx: Ctx, ...keys: string[]): Ctx => ({ ...ctx, data: { ...ctx.data, tools: { ...ctx.data.tools, connection: Object.fromEntries(keys.map(k => [k, { status: 'disconnected' as const, since: on('06:00') }])) } } })
  test('a lost sign-in: an admin reconnects it, a member asks an admin (failure 3)', () => {
    const ctx = lostNow(withSkipped(skip('klaviyo', 'Klaviyo', 'login_expired')), 'klaviyo')
    expect(toolNotices(ctx, D, true)).toEqual([{ tools: ['klaviyo'], text: t('Klaviyo needs reconnecting, so email checks were skipped at 2:00~PM.'), fix: { kind: 'tool', key: 'klaviyo', label: 'Reconnect Klaviyo' } }])
    expect(toolNotices(ctx, D, false)).toEqual([{ tools: ['klaviyo'], text: t("Klaviyo wasn't read at 2:00~PM. Ask an admin to reconnect Klaviyo."), fix: null }])
  })
  test('a member can see who can reconnect the tool', () => {
    const ctx = lostNow(withSkipped(skip('klaviyo', 'Klaviyo', 'login_expired')), 'klaviyo')
    ctx.data.people = { ...ctx.data.people, members: [{ id: 'm_sara', name: 'Sara Lee', role: 'admin', status: 'active', email: null, title: null, photo: null, rev: 1 }] }
    expect(toolNotices(ctx, D, false)[0]?.text).toContain('Ask Sara to reconnect Klaviyo.')
  })
  test('a tool whose sign-in is lost now needs reconnecting, whatever the check could say', () => {
    const ctx = withSkipped(skip('klaviyo', 'Klaviyo'))
    expect(toolNotices(lostNow(ctx, 'klaviyo'), D, true)[0]?.fix).toEqual({ kind: 'tool', key: 'klaviyo', label: 'Reconnect Klaviyo' })
    expect(toolNotices(ctx, D, true)[0]?.fix).toEqual({ kind: 'run', label: 'Check again' })
  })
  test("a tool Tools shows as working is never one to reconnect or resume, whatever the check's reason: built in or by address", () => {
    const wasnt = (name: string) => [{ tools: ['klaviyo'], text: t(`${name} wasn't read at 2:00~PM, so email checks were skipped.`), fix: { kind: 'run', label: 'Check again' } }]
    for (const reason of ['login_expired', 'paused'] as const) {
      expect(toolNotices(withSkipped(skip('klaviyo', 'Klaviyo', reason)), D, true), reason).toEqual(wasnt('Klaviyo'))
      const byLink = ctxOf({ todayScene: { ...NO_TODAY_SCENE, skippedTools: [skip('klaviyo', 'Mail', reason)] } })
      const mail = { name: 'Mail', desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', connection: { id: 'mcp:mail', state: 'live', path: 'signin', trusted: true, changed: 0, logo: 'klaviyo' } } satisfies ToolDetail
      byLink.data = { ...byLink.data, tools: { ...byLink.data.tools, connected: ['shopify'], details: { shopify: byLink.data.tools.details.shopify!, 'mcp:mail': mail } } }
      expect(toolNotices(byLink, D, true), reason).toEqual(wasnt('Mail'))
      expect(toolNotices(byLink, D, false)[0]?.fix).toBeNull()
    }
  })
  test('two tools with one reason share a row; two reasons make two', () => {
    const both = toolNotices(lostNow(withSkipped(skip('klaviyo', 'Klaviyo', 'login_expired'), skip('gorgias', 'Gorgias', 'login_expired')), 'klaviyo', 'gorgias'), D, true)
    expect(both).toEqual([{ tools: ['klaviyo', 'gorgias'], text: t('Klaviyo and Gorgias need reconnecting, so email and support checks were skipped at 2:00~PM.'), fix: { kind: 'tools', label: 'Open Tools' } }])
    expect(toolNotices(lostNow(withSkipped(skip('klaviyo', 'Klaviyo', 'login_expired'), skip('gorgias', 'Gorgias')), 'klaviyo'), D, true).map(n => n.tools)).toEqual([['klaviyo'], ['gorgias']])
  })
  test('clear only with other tools skipped, never the store (failure 5)', () => {
    const receipt = [{ key: 'late-orders' as const, label: 'Paid orders', state: 'clear' as const, note: null }]
    const day = (key: string) => clearButSkipped(ctxOf({ todayScene: { ...NO_TODAY_SCENE, receipt, skippedTools: [skip(key, key)] } }))
    expect(day('klaviyo')).toBe(true)
    expect(day('shopify')).toBe(false)
    expect(clearButSkipped(ctxOf({ todayScene: { ...NO_TODAY_SCENE, receipt } }))).toBe(false)
  })
})

describe('To do and Handled today', () => {
  const a = problem('p_a'), b = problem('p_b', { band: 'now' })
  const served = (item: Problem, clock: string) => ({ item, aside: { reason: 'done' as const, at: on(clock), by: 'm_Sam', loggedAt: on(clock), rev: 1 } })
  const ctx = ctxOf({ meta: { ...EMPTY.meta, currentUser: { ...EMPTY.meta.currentUser, id: 'm_Sam' } }, todayScene: { ...NO_TODAY_SCENE, handled: [served(a, '09:00'), served(b, '10:00')] } })
  const ids = (cards: ReturnType<typeof dayCards>) => [cards.live.map(p => p.id), cards.handled.map(h => h.item.id)]

  test('handled cards come newest first', () => {
    expect(ids(dayCards(ctx, NOW, D, {}, {}))).toEqual([[], ['p_b', 'p_a']])
  })
  test('a card asked about by this person carries its task; set aside by someone else, it is done (failure 4)', () => {
    const asked = { p_a: { chatId: 'c_1', by: 'm_Sam', atMs: 0 }, p_b: { chatId: 'c_2', by: 'm_Ana', atMs: 0 } }
    expect(dayCards(ctx, NOW, D, {}, asked).handled.map(h => [h.item.id, h.state, h.chatId])).toEqual([['p_b', 'done', null], ['p_a', 'asked', 'c_1']])
  })
  test('a teammate sees Asked Inhouse without the private task, even in the same browser', () => {
    const row = served(a, '09:00')
    const teammate = ctxOf({ meta: { ...EMPTY.meta, currentUser: { ...EMPTY.meta.currentUser, id: 'm_Ana' } }, todayScene: { ...NO_TODAY_SCENE, handled: [{ item: a, aside: { ...row.aside, asked: true } }] } })
    const saved = { p_a: { chatId: 'c_1', by: 'm_Sam', atMs: 0 } }
    for (const local of [{}, saved]) {
      const [card] = dayCards(teammate, NOW, D, {}, local).handled
      expect(card).toMatchObject({ state: 'asked', chatId: null })
      expect(STATE_WORD[card!.state]).toBe('Asked Inhouse')
    }
  })
  test('a card brought back is to do until it is handled again', () => {
    const [row] = dayCards(ctx, NOW, D, {}, {}).handled
    expect(ids(dayCards(ctx, NOW, D, { p_b: row! }, {}))).toEqual([['p_b'], ['p_a']])
    const again = ctxOf({ todayScene: { ...NO_TODAY_SCENE, handled: [served(a, '09:00'), served(b, '11:00')] } })
    expect(ids(dayCards(again, NOW, D, { p_b: row! }, {}))).toEqual([[], ['p_b', 'p_a']])
  })
  // Ways a finished fix could mislead: it stays to do until the next check, says "done" for what the server didn't count
  // as done, keeps the old problem's number, comes back as something to do, or hides the card once its problem is found again.
  describe('a finished fix', () => {
    const closed = (over: Partial<TodayFixed> = {}): TodayFixed => ({ kind: 'oversold', name: 'Oversold', cardId: 'p_a', result: { verdict: 'done', line: 'All 6 changes done.' }, by: 'm_Sam', closedAt: on('13:00'), taskId: 'c_1', ...over })
    const day = (fixes: Partial<AgentData['todayFixes']>, problems = [a, b]) => ctxOf({ problems, todayFixes: { ...NO_TODAY_FIXES, ...fixes } })
    test("moves to Handled today, with the server's line in place of the old problem's words", () => {
      const cards = dayCards(day({ closed: [closed()] }, [problem('p_a', { sub: '5 orders can\'t ship', facts: [{ label: 'Short', value: '5', note: '' }] }), b]), NOW, D, {}, {})
      expect(cards.live.map(p => p.id)).toEqual(['p_b'])
      expect(cards.handled).toHaveLength(1)
      expect(cards.handled[0]).toMatchObject({ state: 'closed', chatId: 'c_1', result: { line: 'All 6 changes done.' }, item: { sub: '', facts: [], cost: { minor: 0 }, headline: null, next: 'All 6 changes done.' } })
    })
    test('is Closed whatever the verdict (orders put on hold are `done` too), and still shows once the check dropped its card', () => {
      for (const verdict of ['done', 'cleared', 'partly', 'nothing', 'needs_check', 'unfinished'] as const) {
        expect(dayCards(day({ closed: [closed({ result: { verdict, line: 'x' } })] }, [b]), NOW, D, {}, {}).handled.map(h => [h.item.title, h.state])).toEqual([['Oversold', 'closed']])
      }
    })
    test('found again, the card is to do once more and each finished fix stays in Handled today, under ids of their own', () => {
      const again = dayCards(day({ closed: [closed({ cardId: null }), closed({ cardId: null, closedAt: on('11:00'), result: { verdict: 'done', line: '1 change done.' } })] }), NOW, D, {}, {})
      expect(again.live.map(p => p.id).sort()).toEqual(['p_a', 'p_b'])
      // Its kind's name, not the title of what was found since.
      expect(again.handled.map(h => [h.item.title, h.result?.line])).toEqual([['Oversold', 'All 6 changes done.'], ['Oversold', '1 change done.']])
      expect(new Set([...again.live, ...again.handled.map(h => h.item)].map(p => p.id)).size).toBe(4)
    })
    test("yesterday's stays while it covers today's card, and is gone with it", () => {
      const yesterday = closed({ closedAt: on('15:00', '14') })
      expect(dayCards(day({ closed: [yesterday] }), NOW, D, {}, {})).toMatchObject({ live: [{ id: 'p_b' }], handled: [{ state: 'closed' }] })
      expect(dayCards(day({ closed: [{ ...yesterday, cardId: null }] }), NOW, D, {}, {}).handled).toEqual([])
      expect(dayCards(day({ closed: [closed({ closedAt: on('15:00', '14') })] }, [b]), NOW, D, {}, {}).handled).toEqual([])
    })
  })
  prop.prop([fc.uniqueArray(fc.integer({ min: 0, max: 9 })), fc.uniqueArray(fc.integer({ min: 0, max: 9 }))])('every card is in exactly one of the two, whatever was brought back', (handledIds, backIds) => {
    const all = Array.from({ length: 10 }, (_, i) => problem(`p_${i}`))
    const listed = all.filter((_, i) => !handledIds.includes(i))
    const day = ctxOf({ problems: listed, todayScene: { ...NO_TODAY_SCENE, handled: handledIds.map(i => served(all[i]!, '09:00')) } })
    const back = Object.fromEntries(backIds.map((i): [string, HandledCard] => [`p_${i}`, { item: all[i]!, reason: 'done', state: 'done', at: on('09:00'), by: 'm_Sam', chatId: null }]))
    const c = dayCards(day, NOW, D, back, {})
    expect([...c.live, ...c.handled.map(h => h.item)].map(p => p.id).sort()).toEqual(all.map(p => p.id).sort())
  })
})

describe('the scenes across tools', () => {
  test("a running check's rows are its tools, the unreadable ones skipped in words for who reads them", () => {
    const src = (key: string, label: string, state: 'done' | 'reading' | 'waiting') => ({ tool: key, label, state, reads: null })
    const ctx = ctxOf({
      todayScene: { ...NO_TODAY_SCENE, progress: { startedAt: on('14:00'), found: null, sources: [src('shopify', 'Orders', 'done'), src('shopify', 'Stock', 'waiting'), src('stripe', 'Disputes', 'done'), src('gorgias', 'Open tickets', 'waiting')] } },
      tools: { ...ctxOf().data.tools, connection: { klaviyo: { status: 'disconnected', since: on('06:00') } } },
    })
    expect(checkingTools(ctx, true).map(r => [r.name, r.state, r.note])).toEqual([
      ['Shopify', 'reading', 'reading orders, stock'], ['Stripe', 'done', 'disputes'], ['Gorgias', 'waiting', 'open tickets'], ['Klaviyo', 'skipped', 'Sign-in expired, skipped'],
    ])
    expect(checkingTools(ctx, false).at(-1)?.note).toBe('Skipped, an admin needs to reconnect it')
  })
  test('a stopped check says what failed, what was read and what was not; unknown words say nothing', () => {
    const stopped = (failedStep: string | null, readAreas: string[]) => stoppedAt(ctxOf({ todayScene: { ...NO_TODAY_SCENE, stoppedMeta: { failedStep, readAreas } } }))
    expect(stopped('gorgias:tickets', ['orders', 'refunds', 'stripe:disputes'])).toEqual({ failed: { tool: 'gorgias', text: 'Gorgias, while reading tickets' }, read: ['shopify', 'stripe'], notRead: ['klaviyo', 'gorgias'] })
    expect(stopped('something new', [])).toBeNull()
    expect(stoppedAt(ctxOf())).toBeNull()
  })
  test('the receipt groups by tool, and a tool none of whose checks were read is left out', () => {
    const row = (key: 'late-orders' | 'low-stock' | 'dispute-deadline' | 'payout-failed' | 'flow-stopped', state: 'clear' | 'found' | 'notRead') => ({ key, label: key, state, note: null, leftOut: false })
    const groups = receiptGroups([row('late-orders', 'clear'), row('low-stock', 'clear'), row('dispute-deadline', 'found'), row('payout-failed', 'notRead'), row('flow-stopped', 'notRead')])
    expect(groups.map(g => [g.tool, g.read, g.summary])).toEqual([['shopify', 2, '2 checks passed'], ['stripe', 1, '1 handled, 1 not read']])
  })
  test("the sales line says the same change as the figure, and a lead's gauge comes only from its own number", () => {
    expect(salesChange(18420, 16390)).toMatchObject({ text: 'Up 12% on last week', note: 'Sales are up 12% on last week, worked out from your Shopify orders.' })
    expect(salesChange(90, 100)?.text).toBe('Down 10% on last week')
    expect(salesChange(1000, 1001)?.text).toBe('Level with last week')
    expect(salesChange(5, 0)).toBeNull()
    expect(leadLine({ id: 'lead:sell-out-soon', fact: 'Canvas Day Pack has 9 days of stock left.', question: 'q' })).toEqual({ line: 'I flag it at 7 days.', gauge: { share: 7 / 9, text: '9 days, at 7' } })
    expect(leadLine({ id: 'lead:orders-waiting', fact: '3 orders waiting.', question: 'q', thresholdNote: 'Not yet 3 days' })).toEqual({ line: 'Not yet 3 days.', gauge: null })
  })
})

describe("a tool switched off for the check (the routine sheet's Reads list)", () => {
  const withOff = (ctx: Ctx, value: string): Ctx => ({ ...ctx, agent: { ...ctx.agent, settings: { ...ctx.agent.settings, [CHECK_OFF_SETTING]: value } } })
  /** The shown run was made with these tools switched off (its own record), whatever the setting says now. */
  const ranWithout = (ctx: Ctx, ...tools: string[]): Ctx => ({ ...ctx, data: { ...ctx.data, todayScene: { ...ctx.data.todayScene, offTools: tools.map(tool => ({ tool, name: tool })) } } })
  const lost = { klaviyo: { status: 'disconnected' as const, since: on('06:00') } }
  // Today's copy greets by the time of day.
  beforeAll(() => setNow(() => NOW))
  // The first stage's line is the one that names the tools read, on a day the spending limit hasn't paused.
  const reading = (ctx: Ctx): Ctx => ({ ...ctx, S: 0, data: { ...ctx.data, usage: { ...ctx.data.usage, capReached: false } } })

  test('is not one of the tools the check read: the built-in ones by key, a connection by its vendor', () => {
    const notes: ToolDetail = { ...tool('Payments'), connection: { id: 'mcp:payments', state: 'live', logo: 'stripe' } as NonNullable<ToolDetail['connection']> }
    const ctx = ctxOf({ tools: { ...ctxOf().data.tools, connected: ['shopify', 'klaviyo', 'mcp:payments'], details: { ...details, 'mcp:payments': notes } } })
    expect(morningReadTools(ctx)).toEqual(['shopify', 'klaviyo', 'mcp:payments'])
    expect(morningReadTools(withOff(ctx, 'stripe'))).toEqual(['shopify', 'klaviyo'])
    expect(morningReadTools(withOff(ctx, 'stripe\nklaviyo'))).toEqual(['shopify'])
    // The store is never switched off, whatever a stored value says.
    expect(morningReadTools(withOff(ctx, 'shopify'))).toEqual(['shopify', 'klaviyo', 'mcp:payments'])
  })
  test('is never a skipped row of a running check, even when it can\'t be read now', () => {
    const ctx = ctxOf({ todayScene: { ...NO_TODAY_SCENE, progress: { startedAt: on('14:00'), found: null, sources: [{ tool: 'shopify', label: 'Orders', state: 'reading', reads: null }] } }, tools: { ...ctxOf().data.tools, connection: lost } })
    expect(checkingTools(ctx, true).map(r => [r.name, r.state])).toEqual([['Shopify', 'reading'], ['Klaviyo', 'skipped']])
    expect(checkingTools(ranWithout(ctx, 'klaviyo'), true).map(r => [r.name, r.state])).toEqual([['Shopify', 'reading']])
    // Switched off while the check runs: this run was still to read it.
    expect(checkingTools(withOff(ctx, 'klaviyo'), true).map(r => [r.name, r.state])).toEqual([['Shopify', 'reading'], ['Klaviyo', 'skipped']])
  })
  test("is not a tool a stopped check never got to: not in its Not read row, not in the ring's total (failure 7)", () => {
    const two = { shopify: tool('Shopify'), stripe: tool('Stripe') }
    const ctx = ctxOf({ tools: { ...ctxOf().data.tools, connected: Object.keys(two), details: two }, todayScene: { ...NO_TODAY_SCENE, stoppedMeta: { failedStep: 'shopify:orders', readAreas: [] } } })
    const ring = (c: Ctx) => { const s = stoppedAt(c)!; return sceneMeter({ scene: 'failed', lastFull: null, read: s.read.length, tools: s.read.length + s.notRead.length })?.big }
    expect(stoppedAt(ctx)).toMatchObject({ read: [], notRead: ['shopify', 'stripe'] })
    expect(ring(ctx)).toBe('0 of 2')
    expect(stoppedAt(ranWithout(ctx, 'stripe'))).toMatchObject({ failed: { tool: 'shopify' }, read: [], notRead: ['shopify'] })
    expect(ring(ranWithout(ctx, 'stripe'))).toBe('0 of 1')
    // Switched off since the run stopped: it was still to read it.
    expect(ring(withOff(ctx, 'stripe'))).toBe('0 of 2')
    // A switched-off tool the run did read, or failed on, still says so.
    const readIt = { ...ctx, data: { ...ctx.data, todayScene: { ...NO_TODAY_SCENE, stoppedMeta: { failedStep: 'shopify:orders', readAreas: ['stripe:disputes'] } } } }
    expect(stoppedAt(ranWithout(readIt, 'stripe'))).toMatchObject({ read: ['stripe'], notRead: ['shopify'] })
  })
  test("a running and a stopped check go by what each run left out, not by the last finished run the rest of Today shows", () => {
    const off = [{ tool: 'klaviyo', name: 'Klaviyo' }]
    const scened = (over: Partial<AgentData['todayScene']>) => ctxOf({ todayScene: { ...NO_TODAY_SCENE, ...over }, tools: { ...ctxOf().data.tools, connection: lost } })
    const progress = { startedAt: on('14:00'), found: null, sources: [{ tool: 'shopify', label: 'Orders', state: 'reading' as const, reads: null }] }
    const rows = (c: Ctx) => checkingTools(c, true).map(r => r.name)
    expect(rows(scened({ offTools: [], progress: { ...progress, offTools: off } }))).toEqual(['Shopify'])
    expect(rows(scened({ offTools: off, progress: { ...progress, offTools: [] } }))).toEqual(['Shopify', 'Klaviyo'])
    const meta = { failedStep: 'shopify:orders', readAreas: [] }
    const stripe = [{ tool: 'stripe', name: 'Stripe' }]
    expect(stoppedAt(scened({ offTools: [], stoppedMeta: { ...meta, offTools: stripe } }))?.notRead).toEqual(['shopify', 'gorgias'])
    expect(stoppedAt(scened({ offTools: stripe, stoppedMeta: { ...meta, offTools: [] } }))?.notRead).toEqual(['shopify', 'stripe', 'gorgias'])
  })

  // Tools data as route C serves it (`buildToolsData`, whose own test holds this shape): the store is the one built-in
  // tool, in `connected`; a tool connected by address is only in `details`, under its connection's id, with the logo
  // its address earns and `personal` when it is one person's. The contract's schema reads it as the client does.
  interface ByAddress { id: string; name: string; state: NonNullable<ToolDetail['connection']>['state']; logo?: string; personal?: true; paused?: true }
  const byAddress = (id: string, name: string, over: Partial<ByAddress> = {}): ByAddress => ({ id, name, state: 'live', ...over })
  const routeC = (connections: ByAddress[]): Ctx => reading(ctxOf({
    tools: ToolsDataSchema.parse({
      ...EMPTY.tools, connected: ['shopify'], readDone: 1,
      details: {
        shopify: { ...tool('Shopify'), accountId: 'shopify:store' },
        ...Object.fromEntries(connections.map(c => [c.id, {
          accountId: c.id, name: c.name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', paused: c.paused === true,
          connection: { id: c.id, state: c.state, path: 'key', trusted: true, changed: 0, ...(c.personal ? { personal: true } : {}), ...(c.logo === undefined ? {} : { logo: c.logo }) },
        }])),
      },
    }),
  }))

  test('a tool connected by address is one the check read, as route C lists it, until it is switched off (failure 8)', () => {
    const ctx = routeC([byAddress('mcp:payments', 'Payments', { logo: 'stripe' }), byAddress('mcp:mail', 'Mail', { logo: 'klaviyo' })])
    // The real shape: never in `connected`, its vendor only in its connection's logo.
    expect(ctx.data.tools.connected).toEqual(['shopify'])
    expect(ctx.data.tools.details['mcp:payments']?.connection).toMatchObject({ id: 'mcp:payments', logo: 'stripe', state: 'live' })
    expect(morningReadTools(ctx)).toEqual(['shopify', 'mcp:payments', 'mcp:mail'])
    expect(morningReadTools(withOff(ctx, 'stripe'))).toEqual(['shopify', 'mcp:mail'])
    expect(morningReadTools(withOff(ctx, 'stripe\nklaviyo'))).toEqual(['shopify'])
    expect(todayCopy(ctx).headSub).toBe('Your Inhouse agent read Shopify, Payments and Mail.')
    expect(todayCopy(ranWithout(ctx, 'klaviyo')).headSub).toBe('Your Inhouse agent read Shopify and Payments.')
  })

  test("Today's line about the shown run goes by what that run left out, never by the setting as it is now", () => {
    const ctx = routeC([byAddress('mcp:payments', 'Payments', { logo: 'stripe' }), byAddress('mcp:mail', 'Mail', { logo: 'klaviyo' })])
    // Left out of the run, switched back on since.
    expect(todayCopy(ranWithout(ctx, 'stripe')).headSub).toBe('Your Inhouse agent read Shopify and Mail.')
    expect(fillActivity(ranWithout(ctx, 'stripe'))('Read {read} tools: {readNames}')).toBe('Read 2 tools: Shopify and Mail')
    // Read by the run, switched off since.
    expect(todayCopy(withOff(ctx, 'stripe')).headSub).toBe('Your Inhouse agent read Shopify, Payments and Mail.')
    expect(fillActivity(withOff(ctx, 'stripe'))('Read {read} tools: {readNames}')).toBe('Read 3 tools: Shopify, Payments and Mail')
    // The routine row's logos say what the check reads from now on.
    expect(morningReadTools(ranWithout(ctx, 'stripe'))).toEqual(['shopify', 'mcp:payments', 'mcp:mail'])
  })

  test('Today never says a switched-off tool needs reconnecting, and leaves it out of "of your N tools" (failure 8)', () => {
    const ctx = routeC([byAddress('mcp:payments', 'Payments', { logo: 'stripe', state: 'sign_in_again' }), byAddress('mcp:mail', 'Mail', { logo: 'klaviyo' })])
    expect(todayCopy(ctx).headSub).toBe('Your Inhouse agent read 2 of your 3 tools. Payments needs reconnecting.')
    expect(todayCopy(ranWithout(ctx, 'stripe')).headSub).toBe('Your Inhouse agent read Shopify and Mail.')
    expect(todayCopy(ranWithout(ctx, 'klaviyo')).headSub).toBe('Your Inhouse agent read 1 of your 2 tools. Payments needs reconnecting.')
    // The same for built-in tools (the demo's shape): one that reads fine and is switched off was never "missed".
    const demo = reading(ctxOf({ tools: { ...ctxOf().data.tools, connection: lost } }))
    expect(todayCopy(demo).headSub).toBe('Your Inhouse agent read 3 of your 4 tools. Klaviyo needs reconnecting.')
    expect(todayCopy(ranWithout(demo, 'stripe')).headSub).toBe('Your Inhouse agent read 2 of your 3 tools. Klaviyo needs reconnecting.')
    expect(todayCopy(ranWithout(demo, 'klaviyo')).headSub).toBe('Your Inhouse agent read Shopify, Stripe and Gorgias.')
  })

  test("a connection the check doesn't read is never listed: a person's own, one with no check kinds, one that never worked; a vendor once (failure 8)", () => {
    const ctx = routeC([
      byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true }), byAddress('mcp:notes', 'Notes'), byAddress('mcp:wiki', 'Wiki', { logo: 'notion' }),
      byAddress('mcp:mail', 'Mail', { logo: 'klaviyo', state: 'waiting_key' }), byAddress('mcp:desk', 'Desk', { logo: 'gorgias' }), byAddress('mcp:desk2', 'Second desk', { logo: 'gorgias' }),
      // Not answering now: neither read nor in need of a new sign-in.
      byAddress('mcp:ship', 'Warehouse', { logo: 'shipbob', state: 'unavailable' }),
    ])
    expect(morningReadTools(ctx)).toEqual(['shopify', 'mcp:desk'])
    expect(todayCopy(ctx).headSub).toBe('Your Inhouse agent read Shopify and Desk.')
    // A vendor with a connection that reads is read, whatever its other connection lost.
    const mixed = routeC([byAddress('mcp:old', 'Old Stripe', { logo: 'stripe', state: 'needs_key' }), byAddress('mcp:payments', 'Payments', { logo: 'stripe' })])
    expect(morningReadTools(mixed)).toEqual(['shopify', 'mcp:payments'])
    expect(todayCopy(mixed).headSub).toBe('Your Inhouse agent read Shopify and Payments.')
  })

  test("a paused connection by address is not one the check read: the server's check skips it (failure 8)", () => {
    const ctx = routeC([byAddress('mcp:payments', 'Payments', { logo: 'stripe', paused: true })])
    expect(ctx.data.tools.details['mcp:payments']).toMatchObject({ paused: true, connection: { state: 'live' } })
    expect(morningReadTools(ctx)).toEqual(['shopify'])
    expect(todayCopy(ctx).headSub).toBe('Your Inhouse agent read Shopify.')
    // Paused with its login lost too: still one to reconnect. Another connection of the vendor that reads still counts.
    const lostToo = routeC([byAddress('mcp:payments', 'Payments', { logo: 'stripe', paused: true, state: 'sign_in_again' })])
    expect(todayCopy(lostToo).headSub).toBe('Your Inhouse agent read 1 of your 2 tools. Payments needs reconnecting.')
    const second = routeC([byAddress('mcp:payments', 'Payments', { logo: 'stripe', paused: true }), byAddress('mcp:pay2', 'Payments EU', { logo: 'stripe' })])
    expect(morningReadTools(second)).toEqual(['shopify', 'mcp:pay2'])
  })

  test("the Reads list leaves out a person's own connection, as the folded line and the routine's row do (failure 8)", () => {
    const mine = routeC([byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true })])
    expect(checkReads(mine).map(r => r.tool)).toEqual(['shopify'])
    expect(morningReadTools(mine)).toEqual(['shopify'])
    // The brand's own connection of the same vendor keeps its row, under its own name, whichever is listed first.
    const both = routeC([byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true }), byAddress('mcp:payments', 'Payments', { logo: 'stripe' })])
    expect(checkReads(both)).toEqual([{ tool: 'shopify', name: 'Shopify', always: true, on: true }, { tool: 'stripe', name: 'Payments', always: false, on: true }])
    // A paused or signed-out brand connection still has its row: the switch says what the check is asked to read.
    const stopped = routeC([byAddress('mcp:payments', 'Payments', { logo: 'stripe', paused: true }), byAddress('mcp:mail', 'Mail', { logo: 'klaviyo', state: 'sign_in_again' })])
    expect(checkReads(stopped).map(r => r.tool)).toEqual(['shopify', 'stripe', 'klaviyo'])
  })

  test("a running check has no skipped row for a person's own connection: the check never reads it (failure 8)", () => {
    const running = (c: Ctx): Ctx => ({ ...c, data: { ...c.data, todayScene: { ...NO_TODAY_SCENE, progress: { startedAt: on('14:00'), found: null, sources: [{ tool: 'shopify', label: 'Orders', state: 'reading', reads: null }] } } } })
    const rows = (c: Ctx) => checkingTools(running(c), true).map(r => [r.name, r.state])
    expect(rows(routeC([byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true, state: 'sign_in_again' })]))).toEqual([['Shopify', 'reading']])
    expect(rows(routeC([byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true, paused: true })]))).toEqual([['Shopify', 'reading']])
    // The brand's own signed-out connection is still a skipped row, under its own name, with a personal one listed first.
    expect(rows(routeC([byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true }), byAddress('mcp:payments', 'Payments', { logo: 'stripe', state: 'sign_in_again' })]))).toEqual([['Shopify', 'reading'], ['Payments', 'skipped']])
  })

  test("a stopped check's Not read row and ring leave out a person's own connection (failure 8)", () => {
    const stopped = (c: Ctx): Ctx => ({ ...c, data: { ...c.data, todayScene: { ...NO_TODAY_SCENE, stoppedMeta: { failedStep: 'shopify:orders', readAreas: [] } } } })
    const ring = (c: Ctx) => { const at = stoppedAt(c)!; return sceneMeter({ scene: 'failed', lastFull: null, read: at.read.length, tools: at.read.length + at.notRead.length })?.big }
    const mine = stopped(routeC([byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true })]))
    expect(stoppedAt(mine)).toMatchObject({ read: [], notRead: ['shopify'] })
    expect(ring(mine)).toBe('0 of 1')
    // The brand's own connection is one it never got to, with a personal one of the same vendor listed first.
    const both = stopped(routeC([byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true, paused: true }), byAddress('mcp:payments', 'Payments', { logo: 'stripe' })]))
    expect(stoppedAt(both)).toMatchObject({ read: [], notRead: ['shopify', 'stripe'] })
    expect(ring(both)).toBe('0 of 2')
  })

  const MINE = byAddress('mcp:mine', 'My Stripe', { logo: 'stripe', personal: true })
  const scened = (c: Ctx, todayScene: Partial<AgentData['todayScene']>): Ctx => ({ ...c, data: { ...c.data, todayScene: { ...NO_TODAY_SCENE, ...todayScene } } })

  test("a paused brand tool's notice says paused, whatever a person's own connection of that vendor lost (failure 9)", () => {
    const ctx = scened(routeC([{ ...MINE, state: 'sign_in_again' }, byAddress('mcp:payments', 'Payments', { logo: 'stripe', paused: true })]), { skippedTools: [skip('stripe', 'Payments', 'paused')] })
    expect(toolNotices(ctx, D, true)).toEqual([{ tools: ['stripe'], text: t('Payments is paused, so payment checks were skipped at 2:00~PM.'), fix: { kind: 'tool', key: 'mcp:payments', label: 'Open Payments' } }])
    // The brand's own lost login still reads as one to reconnect, and opens the brand's connection.
    const lostToo = scened(routeC([MINE, byAddress('mcp:payments', 'Payments', { logo: 'stripe', state: 'sign_in_again' })]), { skippedTools: [skip('stripe', 'Payments')] })
    expect(toolNotices(lostToo, D, true)[0]).toMatchObject({ text: t('Payments needs reconnecting, so payment checks were skipped at 2:00~PM.'), fix: { kind: 'tool', key: 'mcp:payments', label: 'Reconnect Payments' } })
  })

  test("the receipt drops a switched-off tool only a person's own connection is left of, and names the brand's (failure 9)", () => {
    const off = { offTools: [{ tool: 'stripe', name: 'Stripe' }] }
    expect(offTools(scened(routeC([MINE]), off))).toEqual([])
    expect(offTools(scened(routeC([MINE, byAddress('mcp:payments', 'Payments', { logo: 'stripe' })]), off))).toEqual([{ tool: 'stripe', name: 'Payments' }])
  })

  test("a check's rows name the brand's connection, not a person's own listed before it (failure 9)", () => {
    const both = routeC([MINE, byAddress('mcp:payments', 'Payments', { logo: 'stripe' })])
    const running = scened(both, { progress: { startedAt: on('14:00'), found: null, sources: [{ tool: 'stripe', label: 'Disputes', state: 'reading', reads: null }] } })
    expect(checkingTools(running, true).map(r => [r.tool, r.name])).toEqual([['stripe', 'Payments']])
    expect(stoppedAt(scened(both, { stoppedMeta: { failedStep: 'stripe', readAreas: [] } }))?.failed).toEqual({ tool: 'stripe', text: 'Payments' })
    // Only a person's own left: its name still beats the bare key.
    expect(checkingTools(scened(routeC([MINE]), { progress: running.data.todayScene.progress }), true).map(r => r.name)).toEqual(['My Stripe'])
  })

  test("a person's own connection is no tool the check can read once the store is gone (failure 9)", () => {
    const gone = (c: Ctx): Ctx => ({ ...c, data: { ...c.data, tools: { ...c.data.tools, connected: [] }, routines: [check({ last: { at: on('14:03'), result: 'all clear' } })] } })
    expect(storeDisconnected(gone(routeC([MINE])))).toBe(true)
    expect(storeDisconnected(gone(routeC([MINE, byAddress('mcp:payments', 'Payments', { logo: 'stripe' })])))).toBe(false)
    expect(storeDisconnected(gone(routeC([])))).toBe(true)
  })
  test('the store gone and the only other check tool switched off: nothing is left for the check to read', () => {
    const gone = (c: Ctx): Ctx => ({ ...c, data: { ...c.data, tools: { ...c.data.tools, connected: [] }, routines: [check({ last: { at: on('14:03'), result: 'all clear' } })] } })
    const stripeOnly = gone(routeC([byAddress('mcp:payments', 'Payments', { logo: 'stripe' })]))
    expect(storeDisconnected(withOff(stripeOnly, 'stripe'))).toBe(true)
    expect(storeDisconnected(withOff(stripeOnly, 'klaviyo'))).toBe(false)
  })

  test("a person's own task still reads their own connection: the still-working questions and the new task's ideas keep it (failure 9)", () => {
    const ctx = routeC([MINE])
    expect(stillAsk(ctx, { withStore: false }).map(q => q.tool)).toEqual(['stripe'])
    expect(ideasInput(ctx).readable).toEqual([{ key: 'shopify', name: 'Shopify' }, { key: 'stripe', name: 'My Stripe' }])
  })

  test("the shown check's receipt names it as off while the brand still has it connected, readable or not", () => {
    const scene = { ...NO_TODAY_SCENE, offTools: [{ tool: 'stripe', name: 'Stripe' }, { tool: 'klaviyo', name: 'Klaviyo' }, { tool: 'shipbob', name: 'ShipBob' }] }
    expect(offTools(ctxOf({ todayScene: scene, tools: { ...ctxOf().data.tools, connection: lost } }))).toEqual([{ tool: 'stripe', name: 'Stripe' }, { tool: 'klaviyo', name: 'Klaviyo' }])
    expect(offTools(ctxOf())).toEqual([])
  })
  test("the sheet's Reads list: the store first and always read, then each connected tool the check can leave out, in the check's order", () => {
    const payments: ToolDetail = { ...tool('Payments'), connection: { id: 'mcp:payments', state: 'live', logo: 'stripe' } as NonNullable<ToolDetail['connection']> }
    const notes: ToolDetail = { ...tool('Notes'), connection: { id: 'mcp:notes', state: 'live' } as NonNullable<ToolDetail['connection']> }
    // Gorgias connected before Klaviyo, a tool by address that is Stripe, and one the check doesn't know.
    const ctx = ctxOf({ tools: { ...ctxOf().data.tools, connected: ['shopify', 'gorgias', 'klaviyo'], details: { ...details, 'mcp:payments': payments, 'mcp:notes': notes }, connection: lost } })
    expect(checkReads(ctx)).toEqual([
      { tool: 'shopify', name: 'Shopify', always: true, on: true },
      { tool: 'stripe', name: 'Payments', always: false, on: true },
      // Its login ended: the row stays, since the switch says what the check is asked to read.
      { tool: 'klaviyo', name: 'Klaviyo', always: false, on: true },
      { tool: 'gorgias', name: 'Gorgias', always: false, on: true },
    ])
    expect(checkReads(withOff(ctx, 'klaviyo\nshipbob')).map(r => [r.tool, r.on])).toEqual([['shopify', true], ['stripe', true], ['klaviyo', false], ['gorgias', true]])
    // Nothing connected, nothing listed; a brand without the store has no "always read" row.
    expect(checkReads(ctxOf({ tools: { ...EMPTY.tools, connected: [], details: {} } }))).toEqual([])
    expect(checkReads(ctxOf({ tools: { ...ctxOf().data.tools, connected: ['gorgias'] } })).map(r => r.tool)).toEqual(['gorgias'])
  })
  test("a connected built-in tool the check has no kinds for is never read: not in the row's tools, not in the Reads list", () => {
    // The demo's sample brand connects Amazon and Xero for tasks; the server's check has no kinds for them.
    const more = { ...details, amazon: tool('Amazon'), xero: tool('Xero') }
    const ctx = ctxOf({ tools: { ...ctxOf().data.tools, connected: ['shopify', 'amazon', 'gorgias', 'xero'], details: more } })
    expect(morningReadTools(ctx)).toEqual(['shopify', 'gorgias'])
    expect(checkReads(ctx)).toEqual([
      { tool: 'shopify', name: 'Shopify', always: true, on: true },
      { tool: 'gorgias', name: 'Gorgias', always: false, on: true },
    ])
    // Only the store has no switch, and what the list says is on is what the row counts, off or not.
    expect(checkReads(ctx).filter(r => r.always).map(r => r.tool)).toEqual(['shopify'])
    const read = (c: Ctx) => checkReads(c).filter(r => r.on).map(r => r.tool).sort()
    expect(read(ctx)).toEqual([...morningReadTools(ctx)].sort())
    expect(read(withOff(ctx, 'gorgias'))).toEqual([...morningReadTools(withOff(ctx, 'gorgias'))].sort())
  })
  prop.prop([fc.uniqueArray(fc.constantFrom('shopify', 'amazon', 'xero', 'meta-ads', ...CHECK_OFF_TOOLS)), fc.uniqueArray(fc.constantFrom(...CHECK_OFF_TOOLS))])(
    "whatever built-in tools are connected, the tools the check reads are the store and the tools it has kinds for, and the Reads list names the same ones",
    (connected, off) => {
      const named = Object.fromEntries(connected.map(k => [k, tool(k)]))
      const ctx = withOff(ctxOf({ tools: { ...ctxOf().data.tools, connected, details: named } }), off.join('\n'))
      for (const k of [...morningReadTools(ctx), ...checkReads(ctx).map(r => r.tool)]) expect(['shopify', ...CHECK_OFF_TOOLS], k).toContain(k)
      const listed = checkReads(ctx).filter(r => r.on).map(r => r.tool).sort()
      expect(listed).toEqual([...morningReadTools(ctx)].sort())
    },
  )
  prop.prop([fc.uniqueArray(fc.constantFrom(...CHECK_OFF_TOOLS)), fc.constantFrom(...CHECK_OFF_TOOLS), fc.boolean()])(
    'a switch changes its own tool only, keeps the rest of the set (connected or not) and always saves a value the setting takes',
    (stored, tool, on) => {
      const next = checkOffValue(stored.join('\n') || undefined, tool, on)
      const after = checkToolsOff(next ?? undefined)
      expect(after.includes(tool)).toBe(!on)
      for (const t of CHECK_OFF_TOOLS) if (t !== tool) expect(after.includes(t)).toBe(stored.includes(t))
      expect(next === null ? after : parseCheckToolSet(next)).toEqual(after)
      expect(next).not.toBe('')
    },
  )
})
