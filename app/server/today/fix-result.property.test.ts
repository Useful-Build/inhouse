// What a fix came to, on any mix of its changes. Ways it can fail, written first:
//  1. a fix reads as done while a change failed, was refused, declined, withdrawn, expired, unclear, still on its way,
//     answered with the tool's own error, or was already that way;
//  2. a change goes uncounted, or is counted as something it isn't;
//  3. the same change made again after it didn't go out holds the fix back for good, or one that did go out, or may have,
//     is forgotten because it was made again;
//  4. a change sent back for another version holds the fix back once there is one, or is forgotten while there's none
//     (a card that already waited beside it isn't one), or a plain No is forgotten with it;
//  5. a change that went through in part only reads as done because a person marked it sent;
//  6. an order only someone else holds counts as held, or a line says of an order that none of it has shipped.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { fixResult } from './fix-result.ts'
import type { FixStep } from './fix-result.ts'

let made = 0
const base = (state: string, over: Partial<FixStep> = {}): FixStep => ({ state, records: 1, same: `h${++made}`, toolError: false, already: false, partial: null, inPart: false, atMs: 0, sentBackAtMs: null, hold: null, holdRefused: null, ...over })
const STATES = ['sent', 'failed', 'needs_check', 'denied', 'withdrawn', 'undone', 'expired', 'waiting', 'approved', 'sending', 'pending']
const orders = fc.array(fc.constant('1'), { maxLength: 3 })
const step: fc.Arbitrary<FixStep> = fc.oneof(
  { weight: 5, arbitrary: fc.integer({ min: 1, max: 5 }).map(records => base('sent', { records })) },
  { weight: 1, arbitrary: fc.constant(null).map(() => base('sent', { toolError: true })) },
  { weight: 1, arbitrary: fc.constant(null).map(() => base('failed', { already: true })) },
  { weight: 3, arbitrary: fc.tuple(fc.constantFrom(...STATES), fc.integer({ min: 1, max: 5 })).map(([s, records]) => base(s, { records })) },
  { weight: 1, arbitrary: fc.constantFrom('sent', 'failed', 'needs_check').map(s => base(s, { inPart: true })) },
  { weight: 3, arbitrary: fc.tuple(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 1, max: 25 })).map(([records, sentBackAtMs]) => base('denied', { records, sentBackAtMs })) },
  { weight: 1, arbitrary: fc.record({ sent: orders, refused: orders, unclear: orders }).chain(partial => fc.constantFrom('sent', 'failed', 'needs_check').map(s => base(s, { partial }))) },
)
/** Proposed ten apart in the order given; a No comes 1 to 25 after its card, so a later card may already wait by then. */
const timed = (steps: readonly FixStep[]): FixStep[] => steps.map((s, i) => ({ ...s, atMs: i * 10, sentBackAtMs: s.sentBackAtMs === null ? null : i * 10 + s.sentBackAtMs }))
/** The test's own rule for one change, from its facts alone. */
const succeeded = (s: FixStep) => s.state === 'sent' && !s.toolError && !s.inPart && (s.partial === null || s.partial.refused.length === 0)
const sizeOf = (s: FixStep) => (s.partial === null ? s.records : s.partial.sent.length + s.partial.refused.length + s.partial.unclear.length)

const sentNothing = (s: FixStep) => s.partial === null && !s.already && !(s.inPart && s.state === 'failed')
  && (['failed', 'withdrawn', 'undone', 'expired'].includes(s.state) || (s.state === 'denied' && s.sentBackAtMs === null))

describe('any mix of changes', () => {
  test.prop([fc.array(fc.tuple(step, fc.option(fc.constantFrom('x', 'y'))), { maxLength: 8 })], { numRuns: runs('default') })('done only when every change succeeded, and every record counted once but those of a version replaced', made => {
    const steps = timed(made.map(([s, again]) => (again === null ? s : { ...s, same: again })))
    const last = Math.max(...steps.map(s => s.atMs))
    const counted = steps.filter((s, i) => sizeOf(s) > 0 && (s.sentBackAtMs === null || last <= s.sentBackAtMs)
      && !(sentNothing(s) && steps.slice(i + 1).some(later => later.same === s.same)))
    const result = fixResult(steps)
    if (counted.length === 0) { expect(result).toBeNull(); return }
    const total = counted.reduce((n, s) => n + sizeOf(s), 0)
    // A call the tool answered for in full, whatever a person said of it later, is done for the orders it took.
    const every = counted.every(s => succeeded(s) || (s.partial !== null && s.partial.sent.length === sizeOf(s)))
    expect(result!.verdict === 'done').toBe(every)
    expect(/^(1 change|All \d+ changes) done\.$/.test(result!.line)).toBe(every)
    expect(result!.line).not.toMatch(/fixed/i)
    if (every) return
    const m = /^(\d+) of (\d+) done\. (.+)\.$/.exec(result!.line)!
    expect(Number(m[2])).toBe(total)
    expect(Number(m[1])).toBeLessThan(total)
    expect(Number(m[1]) + m[3]!.split(', ').reduce((n, note) => n + Number.parseInt(note, 10), 0)).toBe(total)
  })
})

type Try = 'held' | 'held_shipped' | 'already_held' | 'held_elsewhere' | 'nothing_to_hold' | 'cannot_hold' | 'partly' | 'partly_unseen' | 'unclear' | 'waiting' | 'declined' | 'failed' | 'expired'
const TRIES: Record<Try, () => FixStep> = {
  held: () => base('sent'), held_shipped: () => base('sent', { shipped: true }), held_elsewhere: () => base('failed', { holdRefused: 'held_elsewhere' }), already_held: () => base('failed', { holdRefused: 'already_held' }), partly: () => base('sent', { inPart: true }),
  nothing_to_hold: () => base('failed', { holdRefused: 'nothing_to_hold' }), cannot_hold: () => base('failed', { holdRefused: 'cannot_hold' }),
  partly_unseen: () => base('needs_check', { inPart: true }),
  unclear: () => base('needs_check'), waiting: () => base('waiting'), declined: () => base('denied'), failed: () => base('failed'), expired: () => base('expired'),
}
type Release = 'released' | 'partly' | 'unclear' | 'no_hold' | 'declined' | 'waiting'
const RELEASES: Record<Release, () => FixStep> = {
  released: () => base('sent'), partly: () => base('sent', { inPart: true }), unclear: () => base('needs_check'),
  no_hold: () => base('failed', { holdRefused: 'no_hold' }), declined: () => base('denied'), waiting: () => base('waiting'),
}
type Change = { order: string; try: Try } | { order: string; release: Release } | { other: string }
const orderArb = fc.constantFrom('1', '2', '3')
const changeArb: fc.Arbitrary<Change> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ order: orderArb, try: fc.constantFrom(...Object.keys(TRIES) as Try[]) }) },
  { weight: 2, arbitrary: fc.record({ order: orderArb, release: fc.constantFrom(...Object.keys(RELEASES) as Release[]) }) },
  { weight: 1, arbitrary: fc.record({ other: fc.constantFrom('sent', 'failed', 'denied') }) },
)
const stepOf = (c: Change): FixStep => 'other' in c ? base(c.other)
  : 'try' in c ? { ...TRIES[c.try](), hold: { order: c.order, release: false } }
    : { ...RELEASES[c.release](), hold: { order: c.order, release: true } }

/** The test's own walk, one order at a time: a release that ended our hold forgets the tries before it. */
function expected(changes: readonly Change[]) {
  const since = new Map<string, Try[]>()
  let others = 0
  for (const c of changes) {
    if ('other' in c) others++
    else if ('try' in c) since.set(c.order, [...(since.get(c.order) ?? []), c.try])
    else {
      others++
      if (c.release === 'declined' || c.release === 'waiting') continue
      others += since.get(c.order)?.length ?? 0
      since.delete(c.order)
    }
  }
  // What Shopify said last about an order wins; a try it never answered, or left unclear, says nothing.
  const ANSWERS: Partial<Record<Try, boolean>> = { held: true, held_shipped: true, already_held: true, held_elsewhere: false, partly: false, partly_unseen: false, nothing_to_hold: false, cannot_hold: false }
  const holding = [...since.values()].filter(tries => tries.reduce((now, t) => ANSWERS[t] ?? now, false))
  return { orders: since.size, held: holding.length, shipped: holding.filter(tries => tries.includes('held_shipped')).length, others }
}

describe('any mix of holds and releases', () => {
  test.prop([fc.array(changeArb, { minLength: 1, maxLength: 9 })], { numRuns: runs('default') })('each order counted once, the numbers add up, and a held order is never called done', changes => {
    const { orders, held, shipped, others } = expected(changes)
    const { line, held: onHold } = fixResult(timed(changes.map(stepOf)))!
    expect(onHold).toBe(held)
    if (orders === 0) { expect(line).not.toMatch(/on hold|confirmed on hold/); return }
    // Nothing is ever said to be unshipped: a part may have left before the hold.
    expect(line).not.toMatch(/not shipped/)
    const count = `${held === orders ? held : `${held} of ${orders}`} ${(held === orders ? held : orders) === 1 ? 'order' : 'orders'}`
    const gone = shipped === 0 ? '' : held === 1 ? ' Part of it had already shipped.' : ` Part of ${shipped} of them had already shipped.`
    const said = held === 0 ? 'No order is confirmed on hold.' : `${count} on hold. What’s left won’t ship until the ${held === 1 ? 'hold is' : 'holds are'} released.${gone}`
    expect(line.startsWith(said), line).toBe(true)
    let rest = line.slice(said.length).trim()
    let othersDone = 0
    const m = /^(?:(\d+) of )?(\d+) other changes? done\.\s*/.exec(rest)
    expect(m !== null, line).toBe(others > 0)
    if (m !== null) {
      expect(Number(m[2])).toBe(others)
      othersDone = Number(m[1] ?? m[2])
      rest = rest.slice(m[0].length)
    }
    const noted = rest === '' ? 0 : rest.replace(/\.$/, '').split(', ').reduce((n, note) => n + Number.parseInt(note, 10), 0)
    expect(held + othersDone + noted, line).toBe(orders + others)
    expect(line).not.toMatch(/fixed|All \d+ changes|^\d+ changes? done/i)
  })
})

describe('each kind of change', () => {
  it.each([
    [[base('sent')], 'done', '1 change done.'],
    [[base('sent', { records: 5 }), base('sent')], 'done', 'All 6 changes done.'],
    [[base('sent', { records: 38 }), base('denied'), base('failed')], 'partly', '38 of 40 done. 1 didn’t go out, 1 was declined.'],
    [[base('sent', { toolError: true })], 'nothing', '0 of 1 done. 1 came back with an error.'],
    [[base('sent'), base('needs_check')], 'needs_check', '1 of 2 done. 1 needs a check.'],
    [[base('sent'), base('waiting')], 'unfinished', '1 of 2 done. 1 isn’t finished.'],
    [[base('expired'), base('withdrawn')], 'nothing', '0 of 2 done. 1 didn’t run, 1 wasn’t answered in time.'],
    // Already that way: nothing left to change, and not the fix's work.
    [[base('sent', { records: 3 }), base('failed', { already: true }), base('failed', { already: true })], 'cleared', '3 of 5 done. 2 were already set that way.'],
    [[base('failed', { already: true })], 'cleared', '0 of 1 done. 1 was already set that way.'],
    // A person said the call went out; Shopify had refused one of its orders.
    [[base('sent', { records: 3, partial: { sent: ['1'], refused: ['2'], unclear: ['3'] } })], 'partly', '2 of 3 done. 1 didn’t go out.'],
    // Sent back for a change: the next version stands for it, and until there is one it's said as that.
    [[base('denied', { sentBackAtMs: 5 }), base('sent', { atMs: 6 })], 'done', '1 change done.'],
    [[base('denied', { sentBackAtMs: 5 }), base('denied', { atMs: 6 })], 'nothing', '0 of 1 done. 1 was declined.'],
    [[base('denied', { sentBackAtMs: 5 })], 'nothing', '0 of 1 done. 1 was sent back for a change.'],
    [[base('denied', { sentBackAtMs: 5, records: 2 }), base('sent', { atMs: 4 })], 'partly', '1 of 3 done. 2 were sent back for a change.'],
    [[base('denied'), base('sent', { atMs: 6 })], 'partly', '1 of 2 done. 1 was declined.'],
    [[base('sent', { inPart: true }), base('sent')], 'partly', '1 of 2 done. 1 was only partly done.'],
    [[base('failed', { inPart: true })], 'nothing', '0 of 1 done. 1 was only partly done.'],
    [[base('needs_check', { inPart: true })], 'needs_check', '0 of 1 done. 1 needs a check.'],
    // Failed, made again exactly, sent back: the new version stands for both.
    [[base('failed', { same: 'z' }), base('denied', { same: 'z', atMs: 1, sentBackAtMs: 5 }), base('sent', { atMs: 6 })], 'done', '1 change done.'],
  ] as [FixStep[], string, string][])('%#: %s', (steps, verdict, line) => {
    expect(fixResult(steps)).toEqual({ verdict, line, held: 0 })
  })

  it('a change that sent nothing and was made again exactly is the later try; one that went out, or may have, still counts', () => {
    const again = (first: string, over: Partial<FixStep> = {}) => fixResult([base(first, { same: 'x', ...over }), base('sent', { same: 'x' })])!.line
    for (const s of ['failed', 'denied', 'withdrawn', 'expired']) expect(again(s), s).toBe('1 change done.')
    expect(again('sent')).toBe('All 2 changes done.')
    expect(again('needs_check')).toBe('1 of 2 done. 1 needs a check.')
    expect(again('sent', { toolError: true })).toBe('1 of 2 done. 1 came back with an error.')
    expect(fixResult([base('sent', { same: 'x' }), base('failed', { same: 'x' })])!.line).toBe('1 of 2 done. 1 didn’t go out.')
  })

  const hold = (order: string, state = 'sent', over: Partial<FixStep> = {}) => base(state, { hold: { order, release: false }, ...over })
  const release = (order: string, state = 'sent') => base(state, { hold: { order, release: true } })
  it.each([
    [[hold('1'), hold('2'), hold('3')], 'done', '3 orders on hold. What’s left won’t ship until the holds are released.'],
    [[hold('1')], 'done', '1 order on hold. What’s left won’t ship until the hold is released.'],
    [[hold('1'), hold('2'), hold('3', 'failed')], 'partly', '2 of 3 orders on hold. What’s left won’t ship until the holds are released. 1 didn’t go out.'],
    [[hold('1', 'denied')], 'nothing', 'No order is confirmed on hold. 1 was declined.'],
    [[hold('1', 'needs_check', { inPart: true })], 'needs_check', 'No order is confirmed on hold. 1 needs a check.'],
    [[hold('1', 'sent', { inPart: true }), hold('2')], 'partly', '1 of 2 orders on hold. What’s left won’t ship until the hold is released. 1 is only partly on hold.'],
    [[hold('1'), base('sent')], 'done', '1 order on hold. What’s left won’t ship until the hold is released. 1 other change done.'],
    [[hold('1'), hold('2'), base('sent', { records: 5 })], 'done', '2 orders on hold. What’s left won’t ship until the holds are released. 5 other changes done.'],
    [[hold('1'), base('sent'), base('failed')], 'partly', '1 order on hold. What’s left won’t ship until the hold is released. 1 of 2 other changes done. 1 didn’t go out.'],
    // One order, however many tries: it's on hold once a hold went through whole, or it already was.
    [[hold('1', 'sent', { inPart: true }), hold('1')], 'done', '1 order on hold. What’s left won’t ship until the hold is released.'],
    [[hold('1'), hold('1', 'failed', { holdRefused: 'already_held' })], 'done', '1 order on hold. What’s left won’t ship until the hold is released.'],
    [[hold('1', 'denied'), hold('1')], 'done', '1 order on hold. What’s left won’t ship until the hold is released.'],
    [[hold('1'), hold('1', 'failed')], 'done', '1 order on hold. What’s left won’t ship until the hold is released.'],
    [[hold('1'), hold('1', 'waiting')], 'unfinished', '1 order on hold. What’s left won’t ship until the hold is released.'],
    [[hold('1', 'sent', { inPart: true }), hold('1', 'denied')], 'nothing', 'No order is confirmed on hold. 1 is only partly on hold.'],
    // What Shopify said last wins.
    [[hold('1'), hold('1', 'failed', { holdRefused: 'nothing_to_hold' })], 'nothing', 'No order is confirmed on hold. 1 didn’t go out.'],
    [[hold('1'), hold('1', 'failed', { holdRefused: 'cannot_hold' })], 'nothing', 'No order is confirmed on hold. 1 didn’t go out.'],
    [[hold('1'), hold('1', 'sent', { inPart: true })], 'nothing', 'No order is confirmed on hold. 1 is only partly on hold.'],
    [[hold('1'), hold('1', 'failed', { holdRefused: 'nothing_to_hold' }), hold('1', 'waiting')], 'unfinished', 'No order is confirmed on hold. 1 isn’t finished.'],
    [[hold('1'), hold('1', 'expired')], 'done', '1 order on hold. What’s left won’t ship until the hold is released.'],
    // Shopify says our hold is gone.
    [[hold('1'), base('failed', { hold: { order: '1', release: true }, holdRefused: 'no_hold' })], 'partly', '1 of 2 done. 1 didn’t go out.'],
    // Someone else's hold is not ours.
    [[hold('1', 'failed', { holdRefused: 'held_elsewhere' })], 'nothing', 'No order is confirmed on hold. 1 didn’t go out.'],
    [[hold('1'), hold('1', 'failed', { holdRefused: 'held_elsewhere' })], 'nothing', 'No order is confirmed on hold. 1 didn’t go out.'],
    // Ours beside someone else's is part of the order: a check until it's seen, then only partly on hold.
    [[hold('1', 'needs_check', { inPart: true })], 'needs_check', 'No order is confirmed on hold. 1 needs a check.'],
    // A part that had left before the hold is said.
    [[hold('1', 'sent', { shipped: true })], 'done', '1 order on hold. What’s left won’t ship until the hold is released. Part of it had already shipped.'],
    [[hold('1', 'sent', { shipped: true }), hold('2')], 'done', '2 orders on hold. What’s left won’t ship until the holds are released. Part of 1 of them had already shipped.'],
    // Released since: nothing is on hold, and both are changes made.
    [[hold('1'), release('1')], 'done', 'All 2 changes done.'],
    [[hold('1'), release('1', 'denied')], 'partly', '1 order on hold. What’s left won’t ship until the hold is released. 0 of 1 other change done. 1 was declined.'],
  ] as [FixStep[], string, string][])('holds %#: %s', (steps, verdict, line) => {
    expect(fixResult(steps)).toMatchObject({ verdict, line })
  })

  it('a state it was never taught fails loud', () => {
    expect(() => fixResult([base('a-newer-state')])).toThrow(/unknown state/)
  })
})
