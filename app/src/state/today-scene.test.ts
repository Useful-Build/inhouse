// Which scene Today shows with no finding cards, and what the scenes list. Ways it could break, written first:
//  - a page with cards, or a list that failed, shows a scene (or the wrong one);
//  - a running check hides behind day one or a stopped check, or a failed list hides behind a running check;
//  - a check that read only part of the store and found nothing reads as a clear day;
//  - a disconnected store or a check that's off shows the stopped card instead of the paused one;
//  - the handled list drops a card set aside in this visit, keeps one set aside yesterday or turned down as a draft, or
//    ignores this person's own change since the server's list;
//  - "Worth a look" shows a starter question or a topic as if the check had read it;
//  - the paused scene offers the store's own questions while the store can't be read;
//  - a list of tools gets an Oxford comma, or a chip is cut mid-word.
import { describe, expect, test } from 'vitest'
import { fc, test as prop } from '@fast-check/vitest'
import { HttpAgent } from '../agent/http/client'
import type { AgentData, Instant, Problem, RoutineDef, ToolDetail } from '../agent/types'
import type { PickCard } from '../../shared/contract/picks'
import { starterCard, leadCard } from '../../shared/picks'
import { NO_TODAY_SCENE } from '../../shared/today-cards'
import type { Display } from '../lib/format'
import type { Ctx } from './derive'
import { checkStatus, chipText, handledToday, listWords, MORNING_CHECK, sceneOf, storeDisconnected, todayKind, type CheckCause, type SceneInput, type TodayKind } from './today'
import { checkTitle, sceneMeter, stillAsk, stoppedAt, worthALook } from './today-scene'
import { dayCards } from './today-day'

const D: Display = { timeZone: 'America/New_York', locale: 'en-US' }
const at = (iso: string): Instant => ({ iso, ms: Date.parse(iso) })
// Monday Nov 16 2026, 10:00 AM in New York.
const NOW = Date.parse('2026-11-16T15:00:00.000Z')
const SIX_AM = at('2026-11-16T11:00:00.000Z')
const NINE_AM = at('2026-11-16T14:00:00.000Z')
const YESTERDAY = at('2026-11-15T14:00:00.000Z')
const TOMORROW_SIX = at('2026-11-17T11:00:00.000Z')

const stub = new HttpAgent()
const EMPTY = stub.read()
const ALL_READ = Object.fromEntries(Object.keys(EMPTY.resources).map(k => [k, { status: 'ready' }])) as AgentData['resources']
const tool = (name: string): ToolDetail => ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', since: SIX_AM })
const problem = (id: string, over: Partial<Problem> = {}): Problem => ({
  id, sev: 'b97a14', area: 'Stock', logos: ['shopify'], title: `Card ${id}`, sub: '', cost: { minor: 1000, currency: 'USD' }, costNote: '', next: 'Look',
  draft: { title: 'Look', lines: [], cta: 'Approve' }, draftedAt: SIX_AM, doneText: '', found: [], sources: [], ...over,
})
const status = (cause: string): Problem => problem(`p_check_2026-11-16_${cause}_AbCdEfGhIjKlMnOpQrStUv`, { title: 'The check', cost: { minor: 0, currency: 'USD' } })
const morning = (over: Partial<RoutineDef> = {}): RoutineDef => ({
  id: MORNING_CHECK, name: 'Morning check', what: '', freq: 'Daily', day: '', time: { hour: 6, minute: 0 }, next: TOMORROW_SIX, need: 0, rev: 1,
  last: { at: SIX_AM, result: 'found 1 thing' }, ...over,
})
const aside = (reason: 'done' | 'snoozed' | 'dismissed' | 'declined', when: Instant = NINE_AM) => ({ reason, at: when, by: 'm_Sam', loggedAt: when })
const ctxOf = (over: Partial<AgentData> = {}, setAside: Ctx['agent']['setAside'] = {}): Ctx => ({
  agent: { ...stub.getSnapshot(), setAside },
  data: {
    ...EMPTY, status: 'ready', resources: ALL_READ,
    tools: { ...EMPTY.tools, connected: ['shopify', 'stripe', 'klaviyo', 'slack'], readDone: 4, details: { shopify: tool('Shopify'), stripe: tool('Stripe'), klaviyo: tool('Klaviyo'), slack: tool('Slack') } },
    routines: [morning()], problems: [], todayScene: NO_TODAY_SCENE, ...over,
  },
})

const KINDS: TodayKind[] = ['loading', 'setup', 'cards', 'quiet', 'check-failed', 'error']
const CAUSES: (CheckCause | null)[] = [null, 'incomplete', 'failed', 'notRun', 'notConnected', 'off']

describe('sceneOf', () => {
  test.each<[string, SceneInput, ReturnType<typeof sceneOf>]>([
    ['cards show the ring, never a scene', { kind: 'cards', cause: null, checking: true, handled: 3 }, null],
    ['a failed list', { kind: 'error', cause: null, checking: false, handled: 0 }, 'error'],
    ['a failed list, even while a check runs', { kind: 'error', cause: null, checking: true, handled: 0 }, 'error'],
    ['a check running', { kind: 'quiet', cause: null, checking: true, handled: 0 }, 'checking'],
    ['a check running on day one', { kind: 'setup', cause: null, checking: true, handled: 0 }, 'checking'],
    ['a check running again after it stopped', { kind: 'check-failed', cause: 'failed', checking: true, handled: 0 }, 'checking'],
    ['the lists still being read', { kind: 'loading', cause: null, checking: false, handled: 0 }, 'loading'],
    ['day one', { kind: 'setup', cause: null, checking: false, handled: 0 }, 'first'],
    ['the check failed', { kind: 'check-failed', cause: 'failed', checking: false, handled: 0 }, 'failed'],
    ["the check didn't run", { kind: 'check-failed', cause: 'notRun', checking: false, handled: 0 }, 'failed'],
    ['part of the store read and nothing found', { kind: 'check-failed', cause: 'incomplete', checking: false, handled: 0 }, 'failed'],
    ["the store isn't connected", { kind: 'check-failed', cause: 'notConnected', checking: false, handled: 0 }, 'paused'],
    ['the check is off', { kind: 'check-failed', cause: 'off', checking: false, handled: 0 }, 'paused'],
    ['the store disconnected with no status card', { kind: 'check-failed', cause: null, checking: false, handled: 0 }, 'paused'],
    ['a quiet day', { kind: 'quiet', cause: null, checking: false, handled: 0 }, 'clear'],
    ['only whole other tools went unread, and nothing found', { kind: 'check-failed', cause: 'incomplete', checking: false, handled: 0, skippedOnly: true }, 'clear'],
    ['every card set aside on a day that missed a tool', { kind: 'check-failed', cause: 'incomplete', checking: false, handled: 2 }, 'handled'],
    ['every card set aside today', { kind: 'quiet', cause: null, checking: false, handled: 6 }, 'handled'],
  ])('%s', (_, input, scene) => {
    expect(sceneOf(input)).toBe(scene)
  })

  prop.prop([fc.constantFrom(...KINDS), fc.constantFrom(...CAUSES), fc.boolean(), fc.nat(10)])('every state has one scene, and only cards have none', (kind, cause, checking, handled) => {
    const scene = sceneOf({ kind, cause, checking, handled })
    expect(scene === null).toBe(kind === 'cards')
    if (kind === 'error') expect(scene).toBe('error')
    else if (checking && kind !== 'cards') expect(scene).toBe('checking')
    // Never a clear or handled day while the check couldn't give today's cards; one that only missed part says what was handled.
    if (kind === 'check-failed' && !checking) expect(cause === 'incomplete' && handled > 0 ? ['handled'] : ['failed', 'paused']).toContain(scene)
  })

  test("from the page's own derive functions: a disconnected store with no status card is paused, a status card picks its scene", () => {
    const pick = (ctx: Ctx) => sceneOf({ kind: todayKind(ctx, { loading: false, error: false, setup: false, findings: 0 }), cause: checkStatus(ctx)?.cause ?? null, checking: false, handled: 0 })
    const gone = ctxOf({ tools: { ...ctxOf().data.tools, connected: ['slack'] } })
    expect(storeDisconnected(gone)).toBe(true)
    expect(pick(gone)).toBe('paused')
    // A brand with no Shopify but a readable check tool (Stripe) stays clear after a clean check.
    const stripeOnly = ctxOf({ tools: { ...ctxOf().data.tools, connected: ['stripe'] } })
    expect(storeDisconnected(stripeOnly)).toBe(false)
    expect(pick(stripeOnly)).toBe('clear')
    expect(pick(ctxOf({ problems: [status('failed')] }))).toBe('failed')
    expect(pick(ctxOf({ problems: [status('not_run')] }))).toBe('failed')
    expect(pick(ctxOf({ problems: [status('off')] }))).toBe('paused')
    expect(pick(ctxOf({ problems: [status('not_connected')] }))).toBe('paused')
    expect(pick(ctxOf())).toBe('clear')
  })

  test('stoppedAt parses canonical server stoppedMeta keys into the failed step, read tools and unread tools', () => {
    const ctx = ctxOf({
      tools: { ...ctxOf().data.tools, connected: ['shopify', 'stripe'] },
      todayScene: { ...NO_TODAY_SCENE, stoppedMeta: { failedStep: 'stripe:disputes', readAreas: ['orders'] } },
    })
    expect(stoppedAt(ctx)).toEqual({
      failed: { tool: 'stripe', text: 'Stripe, while reading disputes' },
      read: ['shopify'],
      notRead: ['stripe'],
    })
  })

  test('a stopped multi-area tool names just the tool', () => {
    const ctx = ctxOf({
      tools: { ...ctxOf().data.tools, connected: ['shopify', 'stripe'] },
      todayScene: { ...NO_TODAY_SCENE, stoppedMeta: { failedStep: 'stripe', readAreas: ['orders'] } },
    })
    expect(stoppedAt(ctx)).toEqual({
      failed: { tool: 'stripe', text: 'Stripe' },
      read: ['shopify'],
      notRead: ['stripe'],
    })
  })
})

describe('handledToday', () => {
  const a = problem('p_a'), b = problem('p_b'), c = problem('p_c')
  const server = (reason: 'done' | 'snoozed' | 'dismissed', item: Problem, rev = 1) => ({ item, aside: { reason, at: SIX_AM, by: 'm_Sam', loggedAt: SIX_AM, rev } })

  test("the server's list in its order, then the cards set aside in this visit, each with its reason and time", () => {
    const ctx = ctxOf({ problems: [c], todayScene: { ...NO_TODAY_SCENE, handled: [server('done', a), server('snoozed', b)] } }, { p_c: aside('dismissed') })
    expect(handledToday(ctx, NOW, D).map(r => [r.item.id, r.reason, r.at.ms])).toEqual([['p_a', 'done', SIX_AM.ms], ['p_b', 'snoozed', SIX_AM.ms], ['p_c', 'dismissed', NINE_AM.ms]])
  })

  test("this person's own change since the server's list wins, and a card listed twice shows once", () => {
    const ctx = ctxOf({ problems: [a], todayScene: { ...NO_TODAY_SCENE, handled: [server('snoozed', a)] } }, { p_a: aside('done') })
    expect(handledToday(ctx, NOW, D).map(r => [r.item.id, r.reason])).toEqual([['p_a', 'done']])
  })

  test('a card set aside yesterday, a draft turned down and a card still on Today are not handled today', () => {
    const ctx = ctxOf({ problems: [a, b, c] }, { p_a: aside('snoozed', YESTERDAY), p_b: aside('declined') })
    expect(handledToday(ctx, NOW, D)).toEqual([])
  })

  test("an Approvals draft and a status card set aside today aren't Today's cards, so they're never handled", () => {
    const draft = problem('p_d', { draft: { title: 'Reply', lines: [], cta: 'Approve', body: 'Hello' } })
    const card = status('failed')
    const ctx = ctxOf({ problems: [a, draft, card] }, { p_a: aside('done'), p_d: aside('snoozed'), [card.id]: aside('dismissed') })
    expect(handledToday(ctx, NOW, D).map(r => r.item.id)).toEqual(['p_a'])
  })

  test('the tallies count each reason', () => {
    const reasons = ['done', 'done', 'snoozed', 'dismissed', 'done'] as const
    const ctx = ctxOf({ todayScene: { ...NO_TODAY_SCENE, handled: reasons.map((r, i) => server(r, problem(`p_${i}`))) } })
    const { live, handled } = dayCards(ctx, NOW, D, {}, {})
    expect(live).toEqual([])
    expect((['done', 'snoozed', 'dismissed', 'asked'] as const).map(s => handled.filter(h => h.state === s).length)).toEqual([3, 1, 1, 0])
  })
})

describe('the clear day and checks paused', () => {
  const lead = leadCard({ kind: 'sell-out-soon', tool: 'shopify', fact: 'Canvas Day Pack has 9 days of stock left.', value: null })
  const lead2 = leadCard({ kind: 'refunds-rising', tool: 'shopify', fact: 'Refunds are up 1.5x.', value: 'Summit Fleece' })
  // A Shopify-only set shows its leads as topics; the card keeps its lead id, and so its place in "Worth a look".
  const asTopic: PickCard = { ...lead2, id: 'lead:slow-stock', kind: 'topic', tag: 'Stock', icon: 'box' }
  const topic: PickCard = { ...lead, id: 'topic:brand', kind: 'topic', tool: null }

  test('"Worth a look" takes only the check\'s leads, at most two, from the first set', () => {
    expect(worthALook({ sets: [[starterCard('stripe', 0), lead, topic, asTopic, lead2]] }).map(c => c.id)).toEqual(['lead:sell-out-soon', 'lead:slow-stock'])
    expect(worthALook({ sets: [[starterCard('shopify', 0), topic]] })).toEqual([])
    expect(worthALook(null)).toEqual([])
  })

  test("the check's other leads follow from the later sets, and the sales change stays out while Sales shows it", () => {
    const sales = leadCard({ kind: 'sales-change', tool: 'shopify', fact: '$18,420 this week against $16,390 last week.', value: '12.4%' })
    const sets = [[sales, starterCard('stripe', 0), lead], [lead2]]
    expect(worthALook({ sets }, 3).map(c => c.id)).toEqual(['lead:sales-change', 'lead:sell-out-soon', 'lead:refunds-rising'])
    expect(worthALook({ sets }, 3, true).map(c => c.id)).toEqual(['lead:sell-out-soon', 'lead:refunds-rising'])
  })

  test("the paused scene's questions: each other readable tool's first, never the store's while it can't be read", () => {
    const ctx = ctxOf({ tools: { ...ctxOf().data.tools, connected: ['stripe', 'klaviyo', 'slack'] } })
    expect(stillAsk(ctx, { withStore: false }).map(q => q.tool)).toEqual(['stripe', 'klaviyo', 'slack'])
    expect(stillAsk(ctx, { withStore: false })[0]!.question).toBe('Which disputes need a reply this week?')
    expect(stillAsk(ctxOf(), { withStore: true }).map(q => q.tool)).toEqual(['shopify', 'stripe', 'klaviyo'])
    expect(stillAsk(ctxOf(), { withStore: false, max: 1 }).map(q => q.tool)).toEqual(['stripe'])
  })

  test("with the day's picks, the paused scene asks their questions, one per tool, the store's left out", () => {
    const picks = { sets: [[starterCard('klaviyo', 0), starterCard('stripe', 0), lead, starterCard('stripe', 1), topic, starterCard('slack', 0)]], fromRun: 'run' }
    const ctx = ctxOf({ todayScene: { ...NO_TODAY_SCENE, picks } })
    expect(stillAsk(ctx, { withStore: false }).map(q => q.tool)).toEqual(['klaviyo', 'stripe', 'slack'])
    expect(stillAsk(ctx, { withStore: true }).map(q => q.tool)).toEqual(['klaviyo', 'stripe', 'shopify'])
  })
})

describe("the clear card's check", () => {
  const d: Display = { timeZone: 'America/New_York', locale: 'en-US' }
  const now = Date.parse('2026-11-17T10:00:00.000Z') // 5:00 AM on the 17th
  const at = (iso: string): Instant => ({ iso, ms: Date.parse(iso) })

  test("says when it was yesterday's, or an earlier day's", () => {
    const title = (iso: string) => checkTitle(ctxOf(), at(iso), now, d).replace(/\s/g, ' ')
    expect(title('2026-11-17T09:00:00.000Z')).toBe('The 4:00 AM check')
    expect(title('2026-11-16T11:00:00.000Z')).toBe("Yesterday's 6:00 AM check")
    expect(title('2026-11-13T11:00:00.000Z')).toBe('The 6:00 AM check on Fri, Nov 13')
  })
})

describe('what still works, now', () => {
  test("a tool paused or disconnected since the picks were made isn't offered, from the picks or the starters", () => {
    const picks = { sets: [[starterCard('stripe', 0), starterCard('klaviyo', 0), starterCard('slack', 0)]], fromRun: 'run' }
    const base = ctxOf().data.tools
    const withPicks = ctxOf({ todayScene: { ...NO_TODAY_SCENE, picks } })
    const paused: Ctx = { ...withPicks, agent: { ...withPicks.agent, toolPaused: { stripe: true } } }
    expect(stillAsk(paused, { withStore: false }).map(q => q.tool)).toEqual(['klaviyo', 'slack'])
    const gone = ctxOf({ todayScene: { ...NO_TODAY_SCENE, picks }, tools: { ...base, connected: ['shopify', 'slack'] } })
    expect(stillAsk(gone, { withStore: false }).map(q => q.tool)).toEqual(['slack'])
    expect(stillAsk(ctxOf({ tools: { ...base, connected: ['shopify'] } }), { withStore: false })).toEqual([])
  })
})

describe('words', () => {
  test('a list of tools reads without an Oxford comma', () => {
    expect(listWords([])).toBe('')
    expect(listWords(['Stripe'])).toBe('Stripe')
    expect(listWords(['Stripe', 'Klaviyo'])).toBe('Stripe and Klaviyo')
    expect(listWords(['Stripe', 'Klaviyo', 'Slack'])).toBe('Stripe, Klaviyo and Slack')
  })

  test("a chip keeps a short question whole and cuts a long one at a word, as the board's", () => {
    expect(chipText('What do you need from me to get set up?')).toBe('What do you need from me to get set up?')
    expect(chipText('What can you do for my brand once Shopify is connected?')).toBe('What can you do for my brand once Shopify is…')
    expect(chipText('Ask me 5 questions about the brand, then remember them.')).toBe('Ask me 5 questions about the brand, then…')
  })

  prop.prop([fc.string({ maxLength: 120 })])('a chip is never longer than its limit', s => {
    expect(chipText(s).length).toBeLessThanOrEqual(46)
  })
})

describe("the header's meter", () => {
  test("each scene's figure, note and ring, as the board draws them", () => {
    expect(sceneMeter({ scene: 'checking', read: 2, sources: 4 })).toMatchObject({ big: '2 of 4', small: 'tools read', share: 0.5, tone: 'brand', inside: { kind: 'text', text: '50%' } })
    expect(sceneMeter({ scene: 'clear', checks: 8, next: null })).toMatchObject({ big: 'All clear', small: '8 checks, nothing found', share: 1, tone: 'success', inside: { kind: 'check' } })
    // No run in the window: no count and no all clear, but when the next check runs.
    expect(sceneMeter({ scene: 'clear', checks: null, next: 'Tomorrow at 6:00 AM' })).toMatchObject({ big: 'Tomorrow at 6:00 AM', small: 'next check', share: 0, tone: 'brand' })
    expect(sceneMeter({ scene: 'clear', checks: null, next: null })).toMatchObject({ big: 'Not checked', small: 'no recent check', share: 0 })
    // The day's handled list keeps the cards' own side.
    expect(sceneMeter({ scene: 'handled' })).toBeNull()
    expect(sceneMeter({ scene: 'first', done: 1, steps: 3 })).toMatchObject({ big: '1 of 3', small: 'steps done', inside: { kind: 'text', text: '1/3' } })
    expect(sceneMeter({ scene: 'failed', lastFull: 'Yesterday' })).toMatchObject({ big: 'Yesterday', small: 'last full check', tone: 'warning', inside: { kind: 'alert' } })
    // A check that recorded how far it got says that instead.
    expect(sceneMeter({ scene: 'failed', lastFull: null, read: 3, tools: 6 })).toMatchObject({ big: '3 of 6', small: 'tools read', share: 0.5, tone: 'warning' })
    expect(sceneMeter({ scene: 'paused', off: false, store: 'Shopify' })).toMatchObject({ big: 'Paused', small: 'checks need Shopify', share: 0 })
    expect(sceneMeter({ scene: 'paused', off: true, store: 'Shopify' })).toMatchObject({ big: 'Off', small: 'the store check' })
    expect(sceneMeter({ scene: 'error' })).toBeNull()
    expect(sceneMeter({ scene: 'checking', read: 0, sources: 0 })).toMatchObject({ share: 0, inside: { kind: 'text', text: '0%' } })
    expect(sceneMeter({ scene: 'clear', checks: 8, next: null })?.label).toBe('All clear, 8 checks, nothing found')
    // A receipt with no readable rows claims no checks passed.
    expect(sceneMeter({ scene: 'clear', checks: 0, next: null })).toBeNull()
  })
})
