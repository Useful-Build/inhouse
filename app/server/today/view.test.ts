// Which run Today shows and the status cards (p4-w3.md tests 4, 5 and 6), as literal timelines in the New York zone with an
// oracle written in the test. Ways it can fail, written down first:
//  1. an older run's items shown over a newer one, or the order taken from the slot key's text;
//  2. a run that couldn't read everything (or didn't run, or isn't connected) looks like an all clear;
//  3. one card's id covers a later, different card, so dismissing one hides the other;
//  4. a snooze comes back too early (before local midnight) or too late, a dismissal comes back;
//  5. the mapped `Problem` doesn't parse, or the status card shows model words;
//  6. yesterday's cards pass for today's beside a failed check, or today's earlier cards are taken for yesterday's;
//  7. the running check's progress shows a source read that wasn't (a denied call, another tool, a later slot), misses
//     the one being read, or shows progress when no check runs; the receipt calls a kind clear that wasn't read;
//  8. a stored account of a run (its skipped tools, its stopped step) a newer build wrote fails Today, or a broken one passes.
import { describe, expect, it } from 'vitest'
import { ProblemSchema } from '../../shared/contract/problem.ts'
import { MorningCheckItemSchema } from '../../shared/contract/today.ts'
import { intlZone } from '../routines/slots.ts'
import { cardId, itemId } from './ids.ts'
import { cardProblem, toProblem } from './problem.ts'
import { hides } from './store.ts'
import { checkedWords, fixedWords, foundWords, incompleteSummary, gapsOfSummary, stripFixed, thingsWords, toolsOfSummary } from './words.ts'
import { resultWords } from '../routines/store.ts'
import { CHECK_SOURCES, clockWords, durationOf, nextCheckMs, progressOf, receiptOf, shownStanding, skippedToolsOf, stoppedStepsOf, storedLeftOut, storedSkippedTools, storedStoppedMeta, todayView } from './view.ts'
import type { CallFacts, RoutineFacts, SlotFacts } from './view.ts'
import { PROBLEM_KEYS } from '../../shared/contract/today.ts'

const TZ = 'America/New_York'
const at = (iso: string) => Date.parse(iso)
const ROUTINE: RoutineFacts = { id: 'routine-morning-check', enabled: true, deleted: false, days_mask: 127, hour: 6, minute: 0, updatedAtMs: 0 }
const DAY = '2026-06-01'
const slot = (over: Partial<SlotFacts> & Pick<SlotFacts, 'slot_key'>): SlotFacts => ({
  local_date: DAY, local_time: '06:00', state: 'ended', reason: null, failure: null, result_text: 'found 2 things', claimed_at_ms: at('2026-06-01T10:00:00Z'), ended_at_ms: at('2026-06-01T10:03:00Z'), ...over,
})
const view = (nowIso: string, slots: SlotFacts[], routine: RoutineFacts | null = ROUTINE) => todayView({ nowMs: at(nowIso), tz: TZ, routine, slots })
const causes = (v: ReturnType<typeof view>) => v.cards.map(c => c.cause)

describe('which run is shown', () => {

  it('is the newest by (local_date, claimed_at_ms), not the key text', () => {
    const early = slot({ slot_key: 'zzz|early', claimed_at_ms: 100 })
    const late = slot({ slot_key: 'aaa|late', claimed_at_ms: 200 })
    expect(view('2026-06-01T15:00:00Z', [early, late]).shown?.slot_key).toBe('aaa|late')
    expect(view('2026-06-01T15:00:00Z', [late, early]).shown?.slot_key).toBe('aaa|late')
  })
  it("shows yesterday's run before today's has ended (OC 4)", () => {
    const yesterday = slot({ slot_key: 'y', local_date: '2026-05-31' })
    const running = slot({ slot_key: 't', state: 'started', ended_at_ms: null })
    const v = view('2026-06-01T10:05:00Z', [yesterday, running])
    expect(v.shown?.slot_key).toBe('y')
    expect(v.cards).toEqual([])
  })
  it('skips a failed run: a failed Run now after a good run shows the good run and a failed card', () => {
    const good = slot({ slot_key: 'g' })
    const failed = slot({ slot_key: 'f', state: 'ended', failure: 'run_failed', claimed_at_ms: at('2026-06-01T12:14:00Z'), ended_at_ms: at('2026-06-01T12:16:00Z'), local_time: null })
    const v = view('2026-06-01T13:00:00Z', [good, failed])
    expect(v.shown?.slot_key).toBe('g')
    expect(causes(v)).toEqual(['failed'])
    expect(v.cards[0].clock).toBe('8:16 AM')
  })
})

describe('status cards, literal states', () => {
  it('an incomplete run: its items and the card naming the gaps', () => {
    const r = slot({ slot_key: 'i', failure: 'incomplete', result_text: "found 3 things; couldn't read refunds, returns" })
    const v = view('2026-06-01T12:00:00Z', [r])
    expect(v.shown?.slot_key).toBe('i')
    expect(v.cards).toMatchObject([{ cause: 'incomplete', clock: '6:00 AM', areas: ['refunds', 'returns'], tooMany: false }])
  })
  it('a failed run after yesterday\'s complete run: yesterday\'s items plus the card', () => {
    const yesterday = slot({ slot_key: 'y', local_date: '2026-05-31', claimed_at_ms: at('2026-05-31T10:00:00Z') })
    const failed = slot({ slot_key: 't', failure: 'invalid_result' })
    const v = view('2026-06-01T12:00:00Z', [yesterday, failed])
    expect(v.shown?.slot_key).toBe('y')
    expect(causes(v)).toEqual(['failed'])
  })
  it("a run the model service ended is marked so, today's or yesterday's; any other failed run isn't", () => {
    const today = slot({ slot_key: 't', failure: 'model_unavailable' })
    expect(view('2026-06-01T12:00:00Z', [today]).cards).toMatchObject([{ cause: 'failed', modelStop: 'model_unavailable' }])
    const yesterday = slot({ slot_key: 'y', local_date: '2026-05-31', failure: 'model_unavailable', claimed_at_ms: at('2026-05-31T10:00:00Z'), ended_at_ms: at('2026-05-31T10:03:00Z') })
    expect(view('2026-06-01T10:05:00Z', [yesterday]).cards).toMatchObject([{ cause: 'failed', modelStop: 'model_unavailable' }])
    expect(view('2026-06-01T12:00:00Z', [slot({ slot_key: 'o', failure: 'sdk_error' })]).cards[0]).not.toHaveProperty('modelStop')
  })
  it("shows yesterday's failed check at 06:05, before today's scheduled check is late", () => {
    const failed = slot({
      slot_key: 'y-failed', local_date: '2026-05-31', failure: 'run_failed',
      claimed_at_ms: at('2026-05-31T10:00:00Z'), ended_at_ms: at('2026-05-31T10:03:00Z'),
    })
    const early = '2026-06-01T10:05:00Z'
    const v = view(early, [failed])
    expect(v.shown).toBeNull()
    expect(v.cards).toMatchObject([{
      cause: 'failed', hashed: 'y-failed', localDate: '2026-05-31', clock: '6:00 AM', atMs: failed.ended_at_ms,
    }])
    expect(causes(view('2026-06-01T10:11:00Z', [failed]))).toEqual(['not_run'])
    expect(causes(view(early, [failed, slot({ slot_key: 'success' })]))).toEqual([])
    const recovered = { ...failed, slot_key: 'y-recovered', failure: null, claimed_at_ms: failed.claimed_at_ms + 600_000 }
    expect(causes(view(early, [failed, recovered]))).toEqual([])
  })
  describe('a failure carried from the previous local date', () => {
    const fri = slot({ slot_key: 'fri', local_date: '2026-06-05', claimed_at_ms: at('2026-06-05T10:00:00Z'), ended_at_ms: at('2026-06-05T10:03:00Z'), failure: 'run_failed' })
    const weekdays: RoutineFacts = { ...ROUTINE, days_mask: 0b0011111 } // Monday to Friday
    it('a failure from two days ago shows nothing, even when the view is given it', () => {
      const old = slot({ slot_key: 'old', local_date: '2026-05-30', failure: 'run_failed', claimed_at_ms: at('2026-05-30T10:00:00Z'), ended_at_ms: at('2026-05-30T10:03:00Z') })
      expect(causes(view('2026-06-01T10:05:00Z', [old]))).toEqual([])
    })
    it('a deleted (null) routine carries nothing', () => {
      expect(causes(view('2026-06-01T10:05:00Z', [slot({ slot_key: 'y', local_date: '2026-05-31', failure: 'run_failed' })], null))).toEqual([])
    })
    it('a Saturday after a failed Friday shows it; a Sunday shows nothing', () => {
      expect(causes(view('2026-06-06T15:00:00Z', [fri], weekdays))).toEqual(['failed'])
      expect(causes(view('2026-06-07T15:00:00Z', [fri], weekdays))).toEqual([])
    })
    it('exactly 06:10 still carries it; a minute later the overdue card takes over', () => {
      const y = slot({ slot_key: 'y', local_date: '2026-05-31', failure: 'run_failed', claimed_at_ms: at('2026-05-31T10:00:00Z'), ended_at_ms: at('2026-05-31T10:03:00Z') })
      expect(causes(view('2026-06-01T10:10:00Z', [y]))).toEqual(['failed'])
      expect(causes(view('2026-06-01T10:11:00Z', [y]))).toEqual(['not_run'])
    })
    it("uses the brand's local date, not the UTC one", () => {
      // 02:00 UTC on June 2 is 22:00 on June 1 in New York: the previous local date is May 31, not June 1.
      const may31 = slot({ slot_key: 'may31', local_date: '2026-05-31', failure: 'run_failed', claimed_at_ms: at('2026-05-31T10:00:00Z'), ended_at_ms: at('2026-05-31T10:03:00Z') })
      // A day off: only the previous LOCAL date (May 31) can carry. A UTC-today bug (June 2, previous June 1) finds nothing.
      const night = view('2026-06-02T02:00:00Z', [may31], { ...ROUTINE, days_mask: 0 })
      expect(night.cards).toMatchObject([{ cause: 'failed', hashed: 'may31' }])
      const early = view('2026-06-01T04:30:00Z', [may31], ROUTINE) // 00:30 June 1 in New York, still June 1 locally
      expect(early.cards).toMatchObject([{ cause: 'failed', hashed: 'may31' }])
    })
    it("a carried card's id is stable across times, and a dismissal hides", async () => {
      const y = slot({ slot_key: 'y', local_date: '2026-05-31', failure: 'run_failed' })
      const [c] = view('2026-06-01T10:05:00Z', [y]).cards
      const same = view('2026-06-01T10:06:00Z', [y]).cards[0]
      expect(await cardId(c.localDate, c.cause, c.hashed)).toBe(await cardId(same.localDate, same.cause, same.hashed))
      expect(hides({ reason: 'dismissed', at_ms: at('2026-06-01T10:05:30Z') }, at('2026-06-01T10:06:00Z'), intlZone(TZ))).toBe(true)
    })
  })
  it('lost, missed and refused slots are failed cards; claimed and started are none', () => {
    for (const state of ['lost', 'missed', 'refused'] as const) expect(causes(view('2026-06-01T12:00:00Z', [slot({ slot_key: state, state, ended_at_ms: null })]))).toEqual(['failed'])
    for (const state of ['claimed', 'started'] as const) expect(causes(view('2026-06-01T12:00:00Z', [slot({ slot_key: state, state, ended_at_ms: null })]))).toEqual([])
  })
  it('past 06:10 with no slot today: the card; before 06:10: none; on the minute after: the card', () => {
    expect(causes(view('2026-06-01T10:05:00Z', []))).toEqual([])
    expect(causes(view('2026-06-01T10:10:00Z', []))).toEqual([])
    expect(causes(view('2026-06-01T10:11:00Z', []))).toEqual(['not_run'])
    expect(view('2026-06-01T10:11:00Z', []).cards[0]).toMatchObject({ hashed: 'routine-morning-check|2026-06-01', localDate: '2026-06-01' })
  })
  it('the off card, instead of not_run, when the routine is off or gone', () => {
    expect(causes(view('2026-06-01T12:00:00Z', [], { ...ROUTINE, enabled: false }))).toEqual(['off'])
    expect(causes(view('2026-06-01T12:00:00Z', [], { ...ROUTINE, deleted: true }))).toEqual(['off'])
    expect(causes(view('2026-06-01T12:00:00Z', [slot({ slot_key: 's', state: 'skipped', reason: 'disabled', ended_at_ms: null })]))).toEqual(['off'])
  })
  it('a routine that does not run today has no not_run card', () => {
    // 2026-06-01 is a Monday (bit 0): a Tuesday-only routine has no slot due.
    expect(causes(view('2026-06-01T12:00:00Z', [], { ...ROUTINE, days_mask: 0b10 }))).toEqual([])
  })
  it('a morning check moved to a day of the month: no not_run card on other days, one past the deadline on its day', () => {
    const monthly: RoutineFacts = { ...ROUTINE, days_mask: 1, month_day: 1 }
    // 2026-06-01 is a Monday and the 1st: due 06:00 EDT, so past 06:10 the card shows. Monday 2026-06-08 is not its day.
    expect(causes(view('2026-06-01T10:11:00Z', [], monthly))).toEqual(['not_run'])
    expect(causes(view('2026-06-08T12:00:00Z', [], monthly))).toEqual([])
    expect(causes(view('2026-06-02T12:00:00Z', [], { ...monthly, days_mask: 127 }))).toEqual([])
    // The last day (30 June 2026 is a Tuesday): the weekday mask Monday-only isn't read.
    expect(causes(view('2026-06-30T12:00:00Z', [], { ...monthly, month_day: -1 }))).toEqual(['not_run'])
  })
  it('a complete run with zero items: no card, an empty list', () => {
    const v = view('2026-06-01T12:00:00Z', [slot({ slot_key: 'c', result_text: 'found 0 things' })])
    expect(v.cards).toEqual([])
    expect(v.shown?.slot_key).toBe('c')
  })
  it('not connected: its quiet card', () => {
    expect(causes(view('2026-06-01T12:00:00Z', [slot({ slot_key: 'n', failure: 'not_connected' })]))).toEqual(['not_connected'])
  })
  it('no routine row at all: no card (nothing to say it should have run)', () => {
    expect(causes(view('2026-06-01T12:00:00Z', [], null))).toEqual([])
  })
})

describe('ids', () => {
  it('an item id is stable per key and local date, and differs on a new date or key', async () => {
    const a = await itemId('late-orders', '2026-06-01')
    expect(a).toMatch(/^p_[A-Za-z0-9_-]{22}$/)
    expect(await itemId('late-orders', '2026-06-01')).toBe(a)
    expect(await itemId('late-orders', '2026-06-02')).not.toBe(a)
    expect(await itemId('low-stock', '2026-06-01')).not.toBe(a)
  })
  it('a card id is per cause and slot, in the audit contract\'s shape', async () => {
    const i = await cardId('2026-06-01', 'incomplete', 's1')
    const f = await cardId('2026-06-01', 'failed', 's1')
    expect(i).toMatch(/^p_check_2026-06-01_incomplete_[A-Za-z0-9_-]{22}$/)
    expect(f).not.toBe(i)
    expect(await cardId('2026-06-01', 'failed', 's2')).not.toBe(f)
    expect(await cardId('2026-06-01', 'not_run', 'routine-morning-check|2026-06-01')).toMatch(/^p_check_2026-06-01_not_run_[A-Za-z0-9_-]{22}$/)
  })
})

describe('set aside, New York local days', () => {
  const zone = intlZone(TZ)
  const snooze = { reason: 'snoozed' as const, at_ms: at('2026-06-02T03:50:00Z') } // 23:50 on June 1 in New York
  it('a snooze at 23:50 hides until local midnight, then the item comes back', () => {
    expect(hides(snooze, at('2026-06-02T03:55:00Z'), zone)).toBe(true) // 23:55
    expect(hides(snooze, at('2026-06-02T03:59:59Z'), zone)).toBe(true)
    expect(hides(snooze, at('2026-06-02T04:00:00Z'), zone)).toBe(false) // 00:00 June 2
  })
  it('a snooze early in the day lasts to that day\'s end', () => {
    const s = { reason: 'snoozed' as const, at_ms: at('2026-06-01T11:00:00Z') }
    expect(hides(s, at('2026-06-02T03:59:00Z'), zone)).toBe(true)
    expect(hides(s, at('2026-06-02T04:01:00Z'), zone)).toBe(false)
  })
  it('a dismissal stays through any later time; a brought-back row hides nothing; declined stays hidden', () => {
    expect(hides({ reason: 'dismissed', at_ms: at('2026-06-01T11:00:00Z') }, at('2026-07-01T11:00:00Z'), zone)).toBe(true)
    expect(hides({ reason: null, at_ms: at('2026-06-01T11:00:00Z') }, at('2026-06-01T12:00:00Z'), zone)).toBe(false)
    expect(hides({ reason: 'declined', at_ms: at('2026-06-01T11:00:00Z') }, at('2026-06-03T12:00:00Z'), zone)).toBe(true)
  })
  it('a card that turned red after it was snoozed or dismissed is back; one set aside since, or marked done, is not', () => {
    const [before, red, after, now] = ['11:00', '12:00', '13:00', '14:00'].map(t => at(`2026-06-01T${t}:00Z`)) as [number, number, number, number]
    for (const reason of ['snoozed', 'dismissed'] as const) {
      expect(hides({ reason, at_ms: before }, now, zone, red)).toBe(false)
      expect(hides({ reason, at_ms: after }, now, zone, red)).toBe(true)
    }
    for (const reason of ['done', 'declined'] as const) expect(hides({ reason, at_ms: before }, now, zone, red)).toBe(true)
  })
})

describe('the words', () => {
  it('writes a summary and reads its gaps back', () => {
    expect(thingsWords(0)).toBe('found 0 things')
    expect(thingsWords(1)).toBe('found 1 thing')
    expect(thingsWords(4)).toBe('found 4 things')
    expect(incompleteSummary(3, ['returns', 'refunds'])).toBe("found 3 things; couldn't read refunds, returns")
    expect(foundWords(18, 15)).toBe('found 18 things; showing 15')
    expect(foundWords(3)).toBe('found 3 things')
    expect(incompleteSummary(18, ['orders'], 15)).toBe("found 18 things; showing 15; couldn't read orders")
    expect(gapsOfSummary("found 18 things; showing 15; couldn't read orders")).toEqual({ areas: ['orders'], tooMany: false })
    expect(gapsOfSummary("found 3 things; couldn't read refunds, returns")).toEqual({ areas: ['refunds', 'returns'], tooMany: false })
    expect(gapsOfSummary("found more than 10 things; showing 10; couldn't read orders")).toEqual({ areas: ['orders'], tooMany: true })
    expect(gapsOfSummary("found more than 10 things; showing 10 (fixed: 1 over the cap)")).toEqual({ areas: [], tooMany: true })
    expect(gapsOfSummary("found 2 things; couldn't read refunds (fixed: 3 cut)")).toEqual({ areas: ['refunds'], tooMany: false })
    expect(fixedWords({ truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })).toBe('')
    expect(fixedWords({ truncated: 2, dropped: 0, deduped: 1, overflow: 3, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })).toBe(' (fixed: 2 cut, 1 repeated, 3 over the cap)')
    expect(fixedWords({ truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 1, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })).toBe(' (fixed: 1 cost removed)')
    expect(fixedWords({ truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 2, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 })).toBe(' (fixed: 2 costs removed)')
    expect(fixedWords({ truncated: 0, dropped: 0, deduped: 1, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 2, corrected: 3, leadsDropped: 0 })).toBe(' (fixed: 1 repeated, 2 rekeyed, 3 corrected)')
    expect(fixedWords({ truncated: 0, dropped: 1, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 1 })).toBe(' (fixed: 1 dropped, 1 lead dropped)')
    expect(fixedWords({ truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 3 })).toBe(' (fixed: 3 leads dropped)')
    expect(gapsOfSummary(null)).toEqual({ areas: [], tooMany: false })
  })
  it('the tail of fixed counts never reaches the product text: resultWords drops it, the stored text keeps it', () => {
    const stored = "found 3 things; couldn't read refunds (fixed: 2 cut, 1 repeated)"
    expect(stripFixed(stored)).toBe("found 3 things; couldn't read refunds")
    expect(stripFixed('found 3 things')).toBe('found 3 things')
    expect(stripFixed('found 1 thing (fixed: 1 cut) and more')).toBe('found 1 thing (fixed: 1 cut) and more')
    const slot = { state: 'ended' as const, failure: 'incomplete', outcome: 'done', reason: null }
    expect(resultWords({ ...slot, result_text: stored })).toBe("found 3 things; couldn't read refunds")
    expect(resultWords({ ...slot, result_text: `found 4 things${fixedWords({ truncated: 1, dropped: 2, deduped: 3, overflow: 4, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 1 })}` })).toBe('found 4 things')
    expect(resultWords({ ...slot, result_text: 'found 4 things' })).toBe('found 4 things')
    expect(gapsOfSummary(stored).areas).toEqual(['refunds'])
  })
  it('names the clock', () => {
    expect([clockWords('06:00'), clockWords('00:05'), clockWords('12:30'), clockWords('13:07'), clockWords('23:59')]).toEqual(['6:00 AM', '12:05 AM', '12:30 PM', '1:07 PM', '11:59 PM'])
  })
})

describe('the Problem mapping', () => {
  const foundAt = { iso: '2026-06-01T10:03:00.000Z', ms: at('2026-06-01T10:03:00Z') }
  const item = {
    id: 'p_AAAAAAAAAAAAAAAAAAAAAA', key: 'late-orders', sev: '#b23c22' as const, area: 'Orders' as const, title: '4 orders are late', sub: 'Past their ship date', cost: { minor: 119000, currency: 'USD' },
    costNote: 'in orders at risk', next: 'Email the 4 customers', found: [['Late orders', '4'] as [string, string]], sources: [{ n: '#1042', text: 'Placed 9 days ago' }],
    since: { iso: '2026-05-30T13:00:00.000Z', ms: at('2026-05-30T13:00:00Z') }, foundAt, routineRun: 'r_run1',
  }
  it('maps a literal item to a literal Problem that ProblemSchema parses', () => {
    // `draftedAt` is when the row was first stored, not the latest run's time (Today build 2). The band, the rule, the
    // clock note and the facts come from the fixed tables: red is now, and the item started 2 days and 21 hours ago.
    const p = toProblem(item, 'USD', at('2026-06-01T10:01:00Z'), at('2026-06-02T10:00:00Z'), '2026-06-02')
    expect(p).toEqual({
      id: 'p_AAAAAAAAAAAAAAAAAAAAAA', sev: '#b23c22', area: 'Orders', title: '4 orders are late', sub: 'Past their ship date', logos: ['shopify'],
      cost: { minor: 119000, currency: 'USD' }, costNote: 'in orders at risk', next: 'Email the 4 customers', doneText: 'Nothing done yet', trace: 'r_run1',
      band: 'now', rule: 'paid, not shipped, not cancelled and placed more than 3 days ago. Over 7 days makes it urgent.', due: 'Waiting 2 days',
      question: 'Which of these orders should ship first, and what do I tell those customers?', actionKind: 'chat', leaveOut: { kind: 'late-orders', skus: [] },
      found: [['Late orders', '4']], facts: [{ label: 'Late orders', value: '4', note: '' }], sources: [{ n: '#1042', logo: 'shopify', name: 'Shopify', text: 'Placed 9 days ago' }],
      draft: { title: 'Email the 4 customers', lines: [], cta: 'Approve' }, draftedAt: { iso: '2026-06-01T10:01:00.000Z', ms: at('2026-06-01T10:01:00Z') },
    })
    expect(ProblemSchema.safeParse(p).success).toBe(true)
  })
  it('a rule from a stock card is about the SKUs it names whole: a cut one names no product, and with none left there is no rule', () => {
    const about = (...ns: string[]) => toProblem({ ...item, key: 'oversold', area: 'Stock', sources: ns.map(n => ({ n, text: '' })) }, 'USD', foundAt.ms, foundAt.ms, '2026-06-02').leaveOut
    expect(about('MUG-01', ' MUG-01', 'A-VERY-LONG-S…', 'CAP-02')).toEqual({ kind: 'oversold', skus: ['MUG-01', 'CAP-02'] })
    expect(about('A-VERY-LONG-S…')).toBeUndefined()
  })
  it('leads with the kind\'s own words: its number, or its money; no model word reaches them', () => {
    const lead = (over: object) => toProblem({ ...item, ...over }, 'USD', foundAt.ms, foundAt.ms, '2026-06-02').headline
    expect(lead({ key: 'oversold', area: 'Stock', number: 4 })).toEqual({ figure: '4', words: 'units short' })
    expect(lead({ key: 'oversold', area: 'Stock', number: 1 })).toEqual({ figure: '1', words: 'unit short' })
    expect(lead({ key: 'deliverability-drop', area: 'Money', number: 2.8 })).toEqual({ figure: '2.8%', words: 'bounced' })
    expect(lead({ key: 'refund-spike', area: 'Money', number: null })).toEqual({ words: 'refunded in 24 hours' })
  })
  it('an item stored before cards led with a number, one with none, and one of a kind now unknown carry no headline: the card shows its money or nothing', () => {
    for (const over of [{ key: 'oversold' }, { key: 'refund-spike' }, { key: 'old-slug', number: 4 }]) {
      const p = toProblem({ ...item, ...over }, 'USD', foundAt.ms, foundAt.ms, '2026-06-02')
      expect(p, JSON.stringify(over)).not.toHaveProperty('headline')
      expect(ProblemSchema.safeParse(p).success).toBe(true)
    }
    // This check's own item with no number it can show says so, so the page doesn't take its money for the lead.
    for (const over of [{ key: 'oversold', number: null }, { key: 'oversold', number: 0 }, { key: 'flow-stopped', number: null }, { key: 'deliverability-drop', number: null }]) {
      const p = toProblem({ ...item, ...over }, 'USD', foundAt.ms, foundAt.ms, '2026-06-02')
      expect(p.headline, JSON.stringify(over)).toBeNull()
      expect(p.cost).toEqual({ minor: 119000, currency: 'USD' })
      expect(ProblemSchema.parse(p).headline).toBeNull()
    }
  })
  it('a null cost is zero in the brand currency with an empty note', () => {
    const p = toProblem({ ...item, cost: null }, 'GBP', foundAt.ms, foundAt.ms, '2026-06-02')
    expect(p.cost).toEqual({ minor: 0, currency: 'GBP' })
    expect(p.costNote).toBe('')
    expect(ProblemSchema.safeParse(p).success).toBe(true)
  })
  it('an item with no start has no clock note; a key from before the kinds has no rule, and no found rows means no facts', () => {
    const p = toProblem({ ...item, key: 'old-slug', sev: '#b97a14', area: 'Stock', since: null, found: [] }, 'USD', foundAt.ms, foundAt.ms, '2026-06-02')
    expect(p).toMatchObject({ band: 'week', due: null })
    expect(p).not.toHaveProperty('rule')
    expect(p).not.toHaveProperty('facts')
    expect(ProblemSchema.safeParse(p).success).toBe(true)
  })
  it('the item still parses as the model returned it, without since (the server sets it)', () => {
    const { since: _s, id: _i, foundAt: _f, routineRun: _r, ...fromModel } = item
    expect(MorningCheckItemSchema.safeParse({ ...fromModel, since: null }).success).toBe(true)
  })
  it('every status card parses, in fixed words', async () => {
    const base = { localDate: DAY, hashed: 'x', clock: '6:00 AM', atMs: at('2026-06-01T10:03:00Z'), areas: [] as string[], tooMany: false }
    const cards = [
      { ...base, cause: 'incomplete' as const, areas: ['refunds'] }, { ...base, cause: 'incomplete' as const, tooMany: true }, { ...base, cause: 'incomplete' as const, areas: ['orders'], tooMany: true },
      { ...base, cause: 'failed' as const }, { ...base, cause: 'not_run' as const, clock: null }, { ...base, cause: 'not_connected' as const }, { ...base, cause: 'off' as const, clock: null },
      { ...base, cause: 'not_run' as const, clock: '1:00 PM' }, { ...base, cause: 'failed' as const, modelStop: 'model_unavailable' as const },
    ]
    const titles = []
    for (const c of cards) {
      const p = cardProblem(c, await cardId(c.localDate, c.cause, c.hashed), 'USD')
      expect(ProblemSchema.safeParse(p).success).toBe(true)
      expect(p.sources).toEqual([])
      expect(p.logos).toEqual(['shopify'])
      expect(p).not.toHaveProperty('headline')
      titles.push(p.title)
    }
    expect(titles).toEqual([
      "The 6:00 AM check couldn't read everything: refunds", 'The 6:00 AM check found more than 15 things; showing 15',
      "The 6:00 AM check couldn't read everything: orders. It also found more than 15 things; showing 15", "The 6:00 AM check didn't finish",
      "The store check hasn't run today", "Shopify isn't connected yet", 'The store check is off', "The 1:00 PM check hasn't run", "The 6:00 AM check didn't finish",
    ])
    expect(cardProblem(cards[5], 'p_x', 'USD').sub).toBe("The store check can't read your store.")
    expect(cardProblem(cards[6], 'p_x', 'USD').next).toBe('The store check is off. Turn it on in Routines.')
    expect(cardProblem(cards[3], 'p_x', 'USD').next).toBe('Ask an admin to check the Shopify connection')
  })
})

describe('three checks a day (Today build 2)', () => {
  // The store check after 0900: daily 06:00, weekdays also 13:00 and 18:00. June 1 2026 is a Monday; June 6 a Saturday.
  const STORE: RoutineFacts = { ...ROUTINE, more_times: '13:00,18:00', more_days_mask: 31 }
  const at6 = slot({ slot_key: 'k6' })
  const at13 = slot({ slot_key: 'k13', local_time: '13:00', claimed_at_ms: at('2026-06-01T17:00:00Z'), ended_at_ms: at('2026-06-01T17:03:00Z') })

  it("not_run names the latest due time with no run: 1:00 PM at 13:11, with an id of its own, and no card before its deadline", () => {
    expect(view('2026-06-01T17:09:00Z', [at6]).cards).toEqual([])
    const v = view('2026-06-01T17:11:00Z', [at6], STORE)
    expect(v.cards).toMatchObject([{ cause: 'not_run', clock: '1:00 PM', hashed: 'routine-morning-check|2026-06-01|13:00', atMs: at('2026-06-01T17:10:00Z') }])
    expect(view('2026-06-01T17:09:00Z', [at6], STORE).cards).toEqual([])
    // The 13:00 ran: no card; then 18:10 passes without the 18:00.
    expect(view('2026-06-01T20:00:00Z', [at6, at13], STORE).cards).toEqual([])
    expect(view('2026-06-01T22:11:00Z', [at6, at13], STORE).cards).toMatchObject([{ cause: 'not_run', clock: '6:00 PM' }])
    // No run at all by 13:11: the latest due time is named, not the first.
    expect(view('2026-06-01T17:11:00Z', [], STORE).cards).toMatchObject([{ cause: 'not_run', clock: '1:00 PM' }])
    // The first time keeps its old id and words (clock null).
    expect(view('2026-06-01T10:11:00Z', [], STORE).cards).toMatchObject([{ cause: 'not_run', clock: null, hashed: 'routine-morning-check|2026-06-01' }])
  })
  it('a Run now begun after the late time was due stands in for it; one begun before does not', () => {
    const manualAfter = slot({ slot_key: 'm1', local_time: null, claimed_at_ms: at('2026-06-01T17:30:00Z'), ended_at_ms: at('2026-06-01T17:33:00Z') })
    expect(view('2026-06-01T18:00:00Z', [at6, manualAfter], STORE).cards).toEqual([])
    const manualBefore = slot({ slot_key: 'm0', local_time: null, claimed_at_ms: at('2026-06-01T16:00:00Z'), ended_at_ms: at('2026-06-01T16:03:00Z') })
    expect(causes(view('2026-06-01T18:00:00Z', [at6, manualBefore], STORE))).toEqual(['not_run'])
  })
  it('on a Saturday only 06:00 is due: no card at 13:11 or 18:11', () => {
    const sat6 = slot({ slot_key: 's6', local_date: '2026-06-06', claimed_at_ms: at('2026-06-06T10:00:00Z'), ended_at_ms: at('2026-06-06T10:03:00Z') })
    expect(view('2026-06-06T17:11:00Z', [sat6], STORE).cards).toEqual([])
    expect(view('2026-06-06T22:11:00Z', [sat6], STORE).cards).toEqual([])
  })
  it('a switched-off check owes one off card a day: the same id at 06:11, 13:11 and 18:11, so one dismissal holds', () => {
    const off = { ...STORE, enabled: false }
    const cards = ['2026-06-01T10:11:00Z', '2026-06-01T17:11:00Z', '2026-06-01T22:11:00Z'].map(t => view(t, [], off).cards)
    for (const c of cards) expect(c).toMatchObject([{ cause: 'off', clock: null, hashed: 'routine-morning-check|2026-06-01' }])
  })
  it('a later time owed only once it fell due after the routine last changed (a deploy or an edit at 15:00)', () => {
    const changed = { ...STORE, updatedAtMs: at('2026-06-01T19:00:00Z') } // 15:00 in New York
    expect(view('2026-06-01T19:05:00Z', [at6], changed).cards).toEqual([])
    expect(view('2026-06-01T22:11:00Z', [at6], changed).cards).toMatchObject([{ cause: 'not_run', clock: '6:00 PM' }])
    // The day's first time is owed as before, whenever the row changed.
    expect(causes(view('2026-06-01T10:11:00Z', [], { ...STORE, updatedAtMs: at('2026-06-01T10:30:00Z') }))).toEqual(['not_run'])
  })
  it("a first time moved later after the day's check ran isn't owed that day: no card beside the 06:00 run's, on a weekday or a weekend", () => {
    // 06:00 ran, then at 10:00 in New York the schedule moved to 07:30, 11:30, 14:00 and 18:00.
    const moved = { ...STORE, hour: 7, minute: 30, more_times: '11:30,14:00,18:00', updatedAtMs: at('2026-06-01T14:00:00Z') }
    const v = view('2026-06-01T14:05:00Z', [at6], moved)
    expect(v.shown?.slot_key).toBe('k6')
    expect(v.cards).toEqual([])
    // The next time after the change is owed as usual, by its own name.
    expect(view('2026-06-01T15:41:00Z', [at6], moved).cards).toMatchObject([{ cause: 'not_run', clock: '11:30 AM' }])
    // A weekend has no later time, so nothing is owed for the rest of the day.
    const saturday = slot({ slot_key: 's6', local_date: '2026-06-06', claimed_at_ms: at('2026-06-06T10:00:00Z'), ended_at_ms: at('2026-06-06T10:03:00Z') })
    expect(view('2026-06-06T23:00:00Z', [saturday], { ...moved, updatedAtMs: at('2026-06-06T14:00:00Z') }).cards).toEqual([])
    // The 06:00 run failed: its own card says so, not "hasn't run".
    expect(causes(view('2026-06-01T14:05:00Z', [slot({ slot_key: 'f6', failure: 'run_failed' })], moved))).toEqual(['failed'])
    // Still owed: no slot that day, only a Run now from before 07:30, or the next day's 07:30.
    const early = slot({ slot_key: 'm', local_time: null })
    const yesterday = slot({ slot_key: 'y', local_date: '2026-05-31', claimed_at_ms: at('2026-05-31T10:00:00Z') })
    for (const slots of [[], [early], [yesterday]]) expect(causes(view('2026-06-01T14:05:00Z', slots, moved))).toEqual(['not_run'])
    expect(causes(view('2026-06-02T11:41:00Z', [at6], moved))).toEqual(['not_run'])
  })
  it('firstOfDay is the valid run that ended first when a Run now overlaps a scheduled check', () => {
    // The 13:00 check is claimed at 13:00 and ends 13:09; a Run now claimed at 13:01 ends 13:04, first.
    const scheduled = slot({ slot_key: 'k13', local_time: '13:00', claimed_at_ms: at('2026-06-01T17:00:00Z'), ended_at_ms: at('2026-06-01T17:09:00Z') })
    const manual = slot({ slot_key: 'm', local_time: null, claimed_at_ms: at('2026-06-01T17:01:00Z'), ended_at_ms: at('2026-06-01T17:04:00Z') })
    const v = view('2026-06-01T17:30:00Z', [scheduled, manual], STORE)
    expect(v.shown?.slot_key).toBe('m')
    expect(v.firstOfDay).toBe('m')
  })
  it("firstOfDay is today's first valid run while today's run is shown, null on yesterday's", () => {
    const failed6 = slot({ slot_key: 'f6', failure: 'run_failed' })
    expect(view('2026-06-01T20:00:00Z', [at6, at13], STORE).firstOfDay).toBe('k6')
    expect(view('2026-06-01T20:00:00Z', [failed6, at13], STORE).firstOfDay).toBe('k13')
    const yesterday = slot({ slot_key: 'y', local_date: '2026-05-31', claimed_at_ms: at('2026-05-31T10:00:00Z') })
    expect(view('2026-06-01T10:05:00Z', [yesterday], STORE).firstOfDay).toBeNull()
  })
  it('nextCheckMs: 18:00 on a weekday afternoon, Saturday 06:00 after Friday 18:05, Sunday 06:00 on a Saturday, null when off', () => {
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())
    const r = { ...STORE }
    expect(iso(nextCheckMs(r, TZ, at('2026-06-01T17:05:00Z')))).toBe('2026-06-01T22:00:00.000Z')
    expect(iso(nextCheckMs(r, TZ, at('2026-06-05T22:05:00Z')))).toBe('2026-06-06T10:00:00.000Z')
    expect(iso(nextCheckMs(r, TZ, at('2026-06-06T14:00:00Z')))).toBe('2026-06-07T10:00:00.000Z')
    expect(nextCheckMs({ ...r, enabled: false }, TZ, at('2026-06-01T17:05:00Z'))).toBeNull()
    expect(nextCheckMs({ ...r, deleted: true }, TZ, at('2026-06-01T17:05:00Z'))).toBeNull()
    expect(nextCheckMs(null, TZ, at('2026-06-01T17:05:00Z'))).toBeNull()
  })
  it('nextCheckMs fails loud, naming why, for a check that is on with no time in 32 days', () => {
    expect(() => nextCheckMs({ ...STORE, days_mask: 0 }, TZ, at('2026-06-01T17:05:00Z'))).toThrow('routine-morning-check is on but has no scheduled time in the next 32 days')
  })
})

describe("the scenes' data, literal timelines (failures 6 and 7)", () => {
  it("yesterday's run beside today's failed check is previous; beside a missed one too; beside a paused one withheld; today's earlier run never is", () => {
    const yesterday = slot({ slot_key: 'y', local_date: '2026-05-31' })
    const failedToday = slot({ slot_key: 'f', failure: 'run_failed' })
    expect(shownStanding(view('2026-06-01T12:00:00Z', [yesterday, failedToday]), DAY)).toBe('previous')
    // 11:00 in New York, no slot today past the 06:10 deadline: the check hasn't run.
    expect(causes(view('2026-06-01T15:00:00Z', [yesterday]))).toEqual(['not_run'])
    expect(shownStanding(view('2026-06-01T15:00:00Z', [yesterday]), DAY)).toBe('previous')
    // Before today's deadline yesterday's list simply stands.
    expect(shownStanding(view('2026-06-01T09:00:00Z', [yesterday]), DAY)).toBe('today')
    // Today's 6:00 run held, a later Run now failed: today's cards stay today's.
    const good = slot({ slot_key: 'g' })
    const laterFailed = slot({ slot_key: 'f2', failure: 'run_failed', local_time: null, claimed_at_ms: at('2026-06-01T12:14:00Z'), ended_at_ms: at('2026-06-01T12:16:00Z') })
    expect(shownStanding(view('2026-06-01T13:00:00Z', [good, laterFailed]), DAY)).toBe('today')
    // Store not connected or check off: the paused scene, neither yesterday's cards as today's nor as previous.
    expect(shownStanding(view('2026-06-01T12:00:00Z', [yesterday, slot({ slot_key: 'n', failure: 'not_connected' })]), DAY)).toBe('paused')
    const offToday = slot({ slot_key: 'o', state: 'skipped', failure: null, reason: 'disabled', ended_at_ms: null, result_text: null })
    expect(causes(view('2026-06-01T12:00:00Z', [yesterday, offToday]))).toEqual(['off'])
    expect(shownStanding(view('2026-06-01T12:00:00Z', [yesterday, offToday]), DAY)).toBe('paused')
  })

  it('names Shopify as skipped only when none of it was read: never for a partial read, nor for the cap alone', () => {
    const whole = slot({ slot_key: 'w', failure: 'incomplete', result_text: "found 0 things; couldn't read orders, products, inventory, refunds, returns" })
    const gaps = slot({ slot_key: 'i', failure: 'incomplete', result_text: "found 3 things; couldn't read refunds, returns" })
    const cap = slot({ slot_key: 'c', failure: 'incomplete', result_text: 'found more than 10 things; showing 10' })
    expect(skippedToolsOf(view('2026-06-01T12:00:00Z', [whole]).cards).map(t => t.tool)).toEqual(['shopify'])
    // A partial read: its card names the areas it missed, and the store's cards it did read still show.
    expect(skippedToolsOf(view('2026-06-01T12:00:00Z', [gaps]).cards)).toEqual([])
    expect(skippedToolsOf(view('2026-06-01T12:00:00Z', [cap]).cards)).toEqual([])
    expect(skippedToolsOf(view('2026-06-01T12:00:00Z', [slot({ slot_key: 'ok' })]).cards)).toEqual([])
  })

  const call = (n: number, read: string, over: Partial<CallFacts> = {}): CallFacts => ({ n, hook: 'PreToolUse', tool: `mcp__apps__${read}`, decision: 'allow', ...over })
  const running = slot({ slot_key: 'r', state: 'started', ended_at_ms: null, result_text: null, claimed_at_ms: at('2026-06-01T10:00:05Z') })
  const states = (p: ReturnType<typeof progressOf>) => p?.sources.map(s => `${s.label}:${s.state}`)
  it("a running check's sources: done, the one being read, the ones waiting; a denied call, a post hook, another hub call and another tool don't count", () => {
    const p = progressOf([running], DAY, [
      call(0, 'orders_search'), call(1, 'order_get'), call(2, 'orders_search', { hook: 'PostToolUse' }), call(3, 'products_search'), call(4, 'inventory_levels_get'),
      call(5, 'refunds_search', { decision: 'deny' }), { n: 6, hook: 'PreToolUse', tool: 'mcp__inhouse__memory_search', decision: 'allow' },
      // Another hub call after a read (the code tools, a figures page) is no source: the one being read stays so.
      call(7, 'code_describe'), call(8, 'code_run'), call(9, 'figures_sales_page'),
    ])
    expect(states(p)).toEqual(['Orders:done', 'Stock:reading', 'Returns:waiting', 'Refunds:waiting'])
    expect(p).toMatchObject({ startedAt: { ms: at('2026-06-01T10:00:05Z') }, found: null })
    expect(p!.sources.every(s => s.tool === 'shopify' && s.reads === null)).toBe(true)
    // In call order, not row order; a source read again after another is the one being read.
    expect(states(progressOf([running], DAY, [call(2, 'returns_search'), call(0, 'orders_search'), call(1, 'refunds_search'), call(3, 'orders_search')])))
      .toEqual(['Orders:reading', 'Stock:waiting', 'Returns:done', 'Refunds:done'])
    expect(states(progressOf([{ ...running, state: 'claimed', turn_id: null }], DAY, []))).toEqual(CHECK_SOURCES.map(s => `${s.label}:waiting`))
  })
  it('no progress when the newest slot of today has ended, or the running one is from yesterday', () => {
    expect(progressOf([slot({ slot_key: 'done' })], DAY, [call(0, 'orders_search')])).toBeNull()
    expect(progressOf([{ ...running, local_date: '2026-05-31' }], DAY, [])).toBeNull()
    expect(progressOf([running, slot({ slot_key: 'later', claimed_at_ms: at('2026-06-01T12:00:00Z') })], DAY, [])).toBeNull()
    expect(progressOf([], DAY, [])).toBeNull()
  })

  it('the receipt: every kind in order, found where the run has its item, not read where a gap covers it, else clear', () => {
    const run = slot({ slot_key: 'i', failure: 'incomplete', result_text: "found 1 thing; couldn't read refunds" })
    const rows = receiptOf(run, new Set(['late-orders']))!
    expect(rows.map(r => r.key)).toEqual([...PROBLEM_KEYS])
    expect(Object.fromEntries(rows.map(r => [r.key, r.state]))).toEqual({
      'late-orders': 'found', 'unpaid-orders': 'clear', 'open-returns': 'clear', 'returns-not-restocked': 'clear', 'refund-spike': 'notRead',
      'low-stock': 'clear', 'out-of-stock': 'clear', oversold: 'clear',
    })
    expect(rows[0]).toEqual({ key: 'late-orders', label: 'Paid orders waiting to ship', state: 'found', note: null, thresholdNote: 'Over 3 days' })
    // A found kind stays found even when one of its areas went unread.
    expect(receiptOf(slot({ slot_key: 'o', failure: 'incomplete', result_text: "found 1 thing; couldn't read orders" }), new Set(['late-orders']))!.filter(r => r.state === 'notRead').map(r => r.key))
      .toEqual(['unpaid-orders', 'open-returns', 'out-of-stock'])
    // Low stock comes from the server's own reads, so only their gap covers it.
    expect(receiptOf(slot({ slot_key: 's', failure: 'incomplete', result_text: "found 0 things; couldn't read stock levels" }), new Set())!.filter(r => r.state === 'notRead').map(r => r.key)).toEqual(['low-stock'])
    // Low stock has no unit of the store's own: a store that was skipped, as a paused one is, never reads as clear of it.
    expect(receiptOf(slot({ slot_key: 'p', failure: 'incomplete', result_text: 'found 0 things' }), new Set(), [{ tool: 'shopify' }])!.filter(r => r.state === 'clear')).toEqual([])
    expect(receiptOf(null, new Set())).toBeNull()
  })
})

// More tools than the store. Ways it can fail, written down first:
//  8. a Shopify-only run's summary, receipt, skipped tool or card words change; another tool's gap reads as a code;
//  9. a summary's gaps or tools don't read back as written, whatever the mix (a run's receipt then lists the wrong kinds);
// 10. the receipt lists a tool the run never checked, or calls a kind clear whose unit went unread;
// 11. a card wears a logo or a fix the kinds table didn't give its kind.
describe('more tools than the store (failures 8 to 11)', () => {
  const STRIPE_GAPS = ['stripe:disputes', 'stripe:payouts', 'stripe:charges', 'stripe:fraud']
  it("names no tools for Shopify alone, and another tool's gap in words", () => {
    expect(checkedWords(['shopify'])).toBe('')
    expect(checkedWords(['stripe', 'shopify'])).toBe('; checked Shopify, Stripe')
    expect(incompleteSummary(1, ['refunds', 'stripe:disputes', 'triplewhale:metrics'])).toBe("found 1 thing; couldn't read refunds, Stripe disputes, Triple Whale metrics")
    expect(toolsOfSummary('found 2 things')).toEqual(['shopify'])
    expect(toolsOfSummary(null)).toEqual(['shopify'])
  })
  it('reads back every gap and tool a summary was written with, fixed counts and all', () => {
    const gaps = ['orders', 'stripe:disputes', 'loopreturns:returns', 'triplewhale:metrics']
    const text = incompleteSummary(2, gaps) + checkedWords(['shopify', 'stripe', 'loopreturns', 'triplewhale']) + fixedWords({ truncated: 1, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0, unread: 2 })
    expect(text).toBe("found 2 things; couldn't read orders, Stripe disputes, Loop returns, Triple Whale metrics; checked Shopify, Stripe, Loop, Triple Whale (fixed: 1 cut, 2 unread)")
    expect(gapsOfSummary(text)).toEqual({ areas: gaps, tooMany: false })
    expect(toolsOfSummary(text)).toEqual(['shopify', 'stripe', 'loopreturns', 'triplewhale'])
    expect(stripFixed(text)).toBe("found 2 things; couldn't read orders, Stripe disputes, Loop returns, Triple Whale metrics; checked Shopify, Stripe, Loop, Triple Whale")
  })
  it("the receipt lists the kinds of the tools the run checked, another tool's unread unit as not read", () => {
    const run = slot({ slot_key: 'm', failure: 'incomplete', result_text: "found 1 thing; couldn't read Stripe payouts; checked Shopify, Stripe, Klaviyo" })
    const rows = receiptOf(run, new Set(['dispute-deadline']))!
    expect(rows.map(r => r.key)).toEqual([...PROBLEM_KEYS, 'dispute-deadline', 'payout-failed', 'payment-decline-spike', 'fraud-warning', 'flow-stopped', 'deliverability-drop', 'klaviyo-flow-break'])
    expect(rows.filter(r => r.state !== 'clear').map(r => [r.key, r.state])).toEqual([['dispute-deadline', 'found'], ['payout-failed', 'notRead']])
    expect(rows.find(r => r.key === 'payout-failed')).toEqual({ key: 'payout-failed', label: 'Failed payouts', state: 'notRead', note: null, thresholdNote: 'Any in 7 days' })
  })
  it('names each tool the run read none of, the store first', () => {
    const base = { localDate: DAY, hashed: 'x', clock: '6:00 AM', atMs: at('2026-06-01T10:03:00Z'), tooMany: false }
    const all = { ...base, cause: 'incomplete' as const, areas: ['orders', 'products', 'inventory', 'refunds', 'returns', ...STRIPE_GAPS] }
    expect(skippedToolsOf([all])).toEqual([
      { tool: 'shopify', name: 'Shopify', reason: 'not_read', areaNote: "Couldn't read orders, products, inventory, refunds, returns", at: { iso: '2026-06-01T10:03:00.000Z', ms: at('2026-06-01T10:03:00Z') } },
      { tool: 'stripe', name: 'Stripe', reason: 'not_read', areaNote: "Couldn't read Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud", at: { iso: '2026-06-01T10:03:00.000Z', ms: at('2026-06-01T10:03:00Z') } },
    ])
    const stripeOnly = { ...all, areas: [...STRIPE_GAPS, 'orders'] }
    expect(skippedToolsOf([stripeOnly]).map(t => t.tool)).toEqual(['stripe'])
    expect(skippedToolsOf([{ ...all, cause: 'failed' as const }])).toEqual([])
    // Another tool's gap: the status card names it in words and sends the admin to Tools, not to the store alone.
    const card = cardProblem({ ...base, cause: 'incomplete', areas: ['stripe:payouts'] }, 'p_x', 'USD')
    expect(card).toMatchObject({ title: "The 6:00 AM check couldn't read everything: Stripe payouts", next: 'Ask an admin to check the connections in Tools' })
    // Only a tool it read none of is reconnected; some areas of a tool, or the cap alone, have nothing to reconnect.
    expect(card).not.toHaveProperty('actionKind')
    expect(cardProblem({ ...base, cause: 'incomplete', areas: [], tooMany: true }, 'p_x', 'USD')).not.toHaveProperty('actionKind')
    expect(cardProblem(stripeOnly, 'p_x', 'USD').actionKind).toBe('reconnect')
    expect(cardProblem({ ...base, cause: 'not_connected', areas: [] }, 'p_x', 'USD').actionKind).toBe('reconnect')
  })
  it("a card wears its kind's tools as logos and its kind's fixed words; a cross-tool card's sources name its tools", () => {
    const foundAt = { iso: '2026-06-01T10:03:00.000Z', ms: at('2026-06-01T10:03:00Z') }
    const base = {
      id: 'p_BBBBBBBBBBBBBBBBBBBBBB', sev: '#b97a14' as const, area: 'Money' as const, title: '2 disputes due', sub: 'The first in 4 days', cost: null, costNote: '',
      next: 'Answer the disputes', found: [], sources: [{ n: 'dp_1', text: 'Due Jun 5' }], since: null, foundAt, routineRun: 'r_run2',
    }
    const p = toProblem({ ...base, key: 'dispute-deadline' }, 'USD', foundAt.ms, foundAt.ms, '2026-06-02')
    expect(p).toMatchObject({ logos: ['stripe'], fix: 'Send the evidence in Stripe before the deadline.', actionKind: 'chat', sources: [{ n: 'dp_1', logo: 'stripe', name: 'Stripe', text: 'Due Jun 5' }], band: 'today' })
    expect(ProblemSchema.safeParse(p).success).toBe(true)
    const cross = toProblem({ ...base, key: 'fulfillment-wismo-risk', area: 'Orders' }, 'USD', foundAt.ms, foundAt.ms, '2026-06-02')
    expect(cross.logos).toEqual(['shipbob', 'shopify', 'gorgias'])
    expect(cross.sources).toEqual([{ n: 'dp_1', name: 'ShipBob, Shopify, Gorgias', text: 'Due Jun 5' }])
    expect(cross).not.toHaveProperty('fix')
  })
  it('takes the shown run from its claim to its end', () => {
    expect(durationOf(slot({ slot_key: 'd' }))).toBe(180_000)
    expect(durationOf(null)).toBeNull()
  })
  it('takes a started run from its start, not its claim, as the routine counts it', () => {
    const s = slot({ slot_key: 'd' })
    expect(durationOf({ ...s, started_at_ms: s.claimed_at_ms + 30_000 })).toBe(150_000)
  })
})

describe("a run's stored account (failure 8)", () => {
  it('reads the skipped tools a run stored, leaving out a tool or reason a newer build wrote; NULL is none recorded', () => {
    const json = JSON.stringify([{ tool: 'stripe', reason: 'paused' }, { tool: 'amazon', reason: 'not_read' }, { tool: 'klaviyo', reason: 'rate_limited' }])
    expect(storedSkippedTools(json, 0)).toEqual([{ tool: 'stripe', name: 'Stripe', reason: 'paused', areaNote: 'Paused in Tools', at: { iso: '1970-01-01T00:00:00.000Z', ms: 0 } }])
    expect(storedSkippedTools(null, 0)).toBeNull()
    expect(() => storedSkippedTools('{"tool":"stripe"}', 0)).toThrow('not a list of entries')
  })
  it('reads what the rules left out, without a kind a newer build stored; NULL is nothing, and a broken row throws', () => {
    const one = { rule: `cr_${'a'.repeat(22)}`, kind: 'late-orders', count: 2, sev: '#b23c22' }
    expect(storedLeftOut(JSON.stringify([one, { ...one, kind: 'later-kind' }]))).toEqual([one])
    expect(storedLeftOut(null)).toEqual([])
    expect(() => storedLeftOut(JSON.stringify([{ ...one, count: 'two' }]))).toThrow()
  })
  it('reads a stopped run\'s step and areas; a list that is not one of strings throws', () => {
    expect(storedStoppedMeta({ failed_step: 'stripe:disputes', read_areas_json: '["orders"]' })).toEqual({ failedStep: 'stripe:disputes', readAreas: ['orders'] })
    expect(storedStoppedMeta({ failed_step: null, read_areas_json: null })).toBeNull()
    expect(() => storedStoppedMeta({ failed_step: null, read_areas_json: '[1]' })).toThrow('not a list of strings')
  })
  it('a stopped run names the source of its last read and the ones before it, once each, in first-read order', () => {
    const calls: CallFacts[] = [
      { n: 0, hook: 'PreToolUse', tool: 'mcp__apps__orders_search', decision: 'allow' }, { n: 1, hook: 'PreToolUse', tool: 'mcp__apps__refunds_search', decision: 'allow' },
      { n: 2, hook: 'PreToolUse', tool: 'mcp__apps__order_get', decision: 'allow' }, { n: 3, hook: 'PreToolUse', tool: 'mcp__apps__returns_search', decision: 'deny' },
    ]
    expect(stoppedStepsOf(calls, undefined, false)).toEqual({ failedStep: 'orders', readAreas: ['refunds'] })
    expect(stoppedStepsOf(calls, undefined, true)).toEqual({ failedStep: null, readAreas: ['orders', 'refunds'] })
    expect(stoppedStepsOf([], undefined, false)).toEqual({ failedStep: null, readAreas: [] })
  })
  it('names only the tool when a stopped run is on a multi-area tool; a one-area tool keeps its area', () => {
    const plan = {
      owners: new Map([['payments_list_payouts', 'stripe' as const], ['support_list_tickets', 'gorgias' as const]]),
      tools: ['stripe' as const, 'gorgias' as const],
    }
    const stripe = { n: 0, hook: 'PreToolUse', tool: 'mcp__apps__payments_list_payouts', decision: 'allow' }
    const gorgias = { n: 1, hook: 'PreToolUse', tool: 'mcp__apps__support_list_tickets', decision: 'allow' }
    expect(stoppedStepsOf([stripe], plan, false)).toEqual({ failedStep: 'stripe', readAreas: [] })
    expect(stoppedStepsOf([stripe, gorgias], plan, false)).toEqual({ failedStep: 'gorgias:tickets', readAreas: ['stripe'] })
    expect(stoppedStepsOf([stripe, gorgias], plan, true)).toEqual({ failedStep: null, readAreas: ['stripe', 'gorgias:tickets'] })
  })
})
