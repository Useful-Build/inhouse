// The header over each Today scene. Ways it could fail, written first:
//  1. a running check reads "You're all caught up." over the Checking Now card, or a re-run after a failure keeps the
//     failure's headline and its amber notice;
//  2. All handled reads as the quiet day instead of "Nothing else needs you today.";
//  3. a stopped or paused check repeats its card's main button in an amber notice instead of a plain line;
//  4. day one and the load error have no status line.
import { describe, expect, test } from 'vitest'
import { HttpAgent } from '../../agent/http/client'
import type { AgentData, Instant, Problem, RoutineDef, ToolDetail } from '../../agent/types'
import type { TodayProgress } from '../../../shared/contract/today'
import { NO_TODAY_SCENE } from '../../../shared/today-cards'
import type { Display } from '../../lib/format'
import type { Ctx } from '../../state/derive'
import { MORNING_CHECK, todayHead, type SceneName, type TodayKind } from '../../state/today'
import { sceneHead } from './scene-head'

const D: Display = { timeZone: 'America/New_York', locale: 'en-US' }
const t = (s: string) => s.replaceAll('~', ' ')
const at = (iso: string): Instant => ({ iso, ms: Date.parse(iso) })
// Monday Nov 16 2026, 10:00 AM in New York.
const NOW = Date.parse('2026-11-16T15:00:00.000Z')
const SIX_AM = at('2026-11-16T11:00:00.000Z')
const stub = new HttpAgent()
const EMPTY = stub.read()
const ALL_READ = Object.fromEntries(Object.keys(EMPTY.resources).map(k => [k, { status: 'ready' }])) as AgentData['resources']
const tool = (name: string): ToolDetail => ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', since: SIX_AM })
const status = (cause: string, title: string, draftedAt = at('2026-11-16T11:02:00.000Z')): Problem => ({
  id: `p_check_2026-11-16_${cause}_AbCdEfGhIjKlMnOpQrStUv`, sev: 'b97a14', area: 'Orders', logos: ['shopify'], title, sub: "The store check can't read your store.",
  cost: { minor: 0, currency: 'USD' }, costNote: '', next: '', draft: { title: '', lines: [], cta: 'Approve' }, draftedAt, doneText: '', found: [], sources: [],
})
const morning = (over: Partial<RoutineDef> = {}): RoutineDef => ({
  id: MORNING_CHECK, name: 'Morning check', what: '', freq: 'Daily', day: '', time: { hour: 6, minute: 0 }, next: at('2026-11-17T11:00:00.000Z'), need: 0, rev: 1,
  last: { at: at('2026-11-16T11:01:00.000Z'), result: 'found 0 things' }, ...over,
})
const progress: TodayProgress = { startedAt: SIX_AM, found: null, sources: [{ tool: 'shopify', label: 'Orders', reads: null, state: 'reading' }] }
const ctxOf = (over: Partial<AgentData> = {}): Ctx => ({
  agent: stub.getSnapshot(),
  data: {
    ...EMPTY, status: 'ready', resources: ALL_READ, usage: { ...EMPTY.usage, capReached: false }, todayScene: NO_TODAY_SCENE,
    meta: { ...EMPTY.meta, currentUser: { ...EMPTY.meta.currentUser, id: 'm_Sam', name: 'Sam Rivera' } },
    tools: { ...EMPTY.tools, connected: ['shopify'], readDone: 1, details: { shopify: tool('Shopify') } },
    routines: [morning()], problems: [], ...over,
  },
})
const headOf = (ctx: Ctx, kind: TodayKind, scene: SceneName, admin = false) => {
  const head = todayHead(ctx, { kind, cards: 0, now: NOW, d: D, setupHidden: false, partOfDay: 'morning', waiting: 0, waitingReady: true })
  return sceneHead(ctx, { scene, head, now: NOW, d: D, admin })
}

describe("each scene's header", () => {
  test('the headline says the day is loading, never a blank line', () => {
    expect(headOf(ctxOf(), 'loading', 'loading').headline).toBe('Loading your day.')
  })

  test('a running check says so and when it started, on a quiet day and on a re-run after a failure (failure 1)', () => {
    const quiet = ctxOf({ todayScene: { ...NO_TODAY_SCENE, progress } })
    expect(headOf(quiet, 'quiet', 'checking')).toEqual({ headline: 'Checking your tools now.', status: { kind: 'line', text: t('The 6:00~AM check started. Usually done in about 3 minutes.'), tone: 'brand', checks: [{ time: t('6:00~AM'), state: 'running' }] } })
    const rerun = ctxOf({ todayScene: { ...NO_TODAY_SCENE, progress }, problems: [status('failed', "The 6:00 AM check didn't finish")] })
    const h = headOf(rerun, 'check-failed', 'checking')
    expect(h.headline).toBe('Checking your tools now.')
    expect(h.status?.kind).toBe('line')
  })

  test('the clear day and All handled say when it was checked and when the next check runs (failure 2)', () => {
    expect(headOf(ctxOf(), 'quiet', 'clear')).toEqual({ headline: "You're all caught up.", status: { kind: 'line', text: t('Checked 6:00~AM. Next tomorrow at 6:00~AM.'), tone: 'success', checks: [{ time: t('6:00~AM'), state: 'run' }] } })
    expect(headOf(ctxOf(), 'quiet', 'handled')).toEqual({ headline: 'Nothing else needs you today.', status: { kind: 'line', text: t('Checked 6:00~AM. Next tomorrow at 6:00~AM.'), tone: 'brand', checks: [{ time: t('6:00~AM'), state: 'run' }] } })
  })

  test('a stopped or paused check says what happened in a plain amber line, with no button (failure 3)', () => {
    const failed = headOf(ctxOf({ problems: [status('failed', "The 6:00 AM check didn't finish")] }), 'check-failed', 'failed')
    expect(failed).toEqual({ headline: 'The 6:00 AM check stopped early.', status: { kind: 'line', text: t('Stopped 6:02~AM.'), tone: 'warning', checks: [{ time: t('6:00~AM'), state: 'stopped' }] } })
    const before = ctxOf({ problems: [status('failed', "The 6:00 AM check didn't finish")], todayCheck: { ...EMPTY.todayCheck, lastAt: at('2026-11-15T11:01:00.000Z') } })
    expect(headOf(before, 'check-failed', 'failed').status).toMatchObject({ text: t('Stopped 6:02~AM. Last full check yesterday, 6:01~AM.') })
    const partly = headOf(ctxOf({ problems: [status('incomplete', "The 6:00 AM check couldn't read everything: refunds")] }), 'check-failed', 'failed')
    expect(partly.status).toEqual({ kind: 'line', text: "The 6:00 AM check couldn't read everything: refunds.", tone: 'warning' })
    const lost = ctxOf({ problems: [status('not_connected', "Shopify isn't connected yet")], tools: { ...EMPTY.tools, connected: ['shopify'], readDone: 1, details: { shopify: tool('Shopify') }, connection: { shopify: { status: 'disconnected', since: at('2026-11-15T21:12:00.000Z') } } } })
    expect(headOf(lost, 'check-failed', 'paused')).toEqual({ headline: "Shopify isn't connected.", status: { kind: 'line', text: t('Disconnected yesterday at 4:12~PM.'), tone: 'warning' } })
    const off = headOf(ctxOf({ problems: [status('off', 'The store check is off')] }), 'check-failed', 'paused')
    expect(off.status).toEqual({ kind: 'line', text: 'The store check is off.', tone: 'warning' })
  })

  test('an incomplete check names an expired tool by role, with the reconnect wording', () => {
    const skipped = { tool: 'stripe', name: 'Stripe', reason: 'login_expired' as const, areaNote: 'Needs someone to sign in again', at: SIX_AM }
    const ctx = ctxOf({
      tools: { ...EMPTY.tools, connected: ['shopify', 'stripe'], readDone: 1, details: { shopify: tool('Shopify'), stripe: tool('Stripe') }, connection: { stripe: { status: 'disconnected', since: SIX_AM } } },
      problems: [status('incomplete', "The 6:00 AM check couldn't read everything: Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud")],
      todayScene: { ...NO_TODAY_SCENE, skippedTools: [skipped] },
    })
    expect(headOf(ctx, 'check-failed', 'failed', true).status).toEqual({ kind: 'line', text: t('Stripe needs reconnecting, so payment checks were skipped at 6:00~AM.'), tone: 'warning' })
    expect(headOf(ctx, 'check-failed', 'failed', false).status).toEqual({ kind: 'line', text: t("Stripe wasn't read at 6:00~AM. Ask an admin to reconnect Stripe."), tone: 'warning' })
  })

  test('day one and the load error have their status lines (failure 4)', () => {
    const notYet = ctxOf({ tools: { ...EMPTY.tools, connected: [], readDone: 1, details: { shopify: tool('Shopify') } }, routines: [morning({ last: undefined })] })
    expect(headOf(notYet, 'setup', 'first').status).toEqual({ kind: 'line', text: 'The first check runs as soon as Shopify is connected.', tone: 'brand' })
    expect(headOf(ctxOf({ routines: [morning({ last: undefined })] }), 'setup', 'first').status).toEqual({ kind: 'line', text: 'Shopify is connected. The first check starts within a minute or two.', tone: 'brand' })
    expect(headOf(ctxOf(), 'error', 'error').status).toEqual({ kind: 'line', text: "Couldn't reach Inhouse.", tone: 'faint' })
  })
})
