import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs'
import { EDGE_LAP_MS, edgeLightDelay, rowMark, settleUnread } from './chat-row-state'

const ms = (d: string) => {
  const m = /^(-?\d+)ms$/.exec(d)
  if (!m) throw new Error(`not a delay in ms: ${d}`)
  return Number(m[1])
}

test.prop([fc.string()], { numRuns: runs('default') })('an edge light starts at the same place in its lap for the same task, within one lap', id => {
  const d = ms(edgeLightDelay(id))
  expect(edgeLightDelay(id)).toBe(edgeLightDelay(id))
  expect(d).toBeLessThanOrEqual(0)
  expect(d).toBeGreaterThan(-EDGE_LAP_MS)
})

test('working rows with different task ids start their lights at different places', () => {
  const ids = ['chat-refunds', 'chat-returns', 'chat-black-friday', 'chat-inventory', 'chat-ads', 'chat-q4']
  expect(new Set(ids.map(edgeLightDelay)).size).toBe(ids.length)
})

const flag = fc.boolean()
test.prop([flag, flag, flag], { numRuns: runs('default') })('a row shows one mark: Needs you, then working, then not read', (needsYou, running, unread) => {
  const mark = rowMark({ needsYou, running, unread })
  expect(mark).toBe(needsYou ? 'needs-you' : running ? 'working' : unread ? 'unread' : null)
})

const ID = fc.constantFrom<string>('a', 'b', 'c', 'd')
const ids = fc.uniqueArray(ID).map(xs => new Set<string>(xs) as ReadonlySet<string>)
test.prop([ids, ids, ids, fc.option(ID)], { numRuns: runs('default') })('a turn that ends on a task that isn\'t open marks it not read; the open task never is', (unread, was, now, open) => {
  const next = settleUnread(unread, was, now, open)
  if (open !== null) expect(next.has(open)).toBe(false)
  for (const id of was) if (!now.has(id) && id !== open) expect(next.has(id)).toBe(true)
  // Nothing else joins, and nothing but the open task leaves.
  for (const id of next) expect(unread.has(id) || (was.has(id) && !now.has(id))).toBe(true)
  for (const id of unread) if (id !== open) expect(next.has(id)).toBe(true)
  // A change that settles nothing keeps the same set, so the rows don't redraw.
  if (next.size === unread.size && [...next].every(id => unread.has(id))) expect(next).toBe(unread)
})

test('a task that finishes in the background gets its dot, and opening it clears the dot', () => {
  const none = new Set<string>()
  const done = settleUnread(none, new Set(['refunds']), none, 'payout')
  expect([...done]).toEqual(['refunds'])
  expect(settleUnread(done, none, none, 'payout')).toBe(done)
  expect(settleUnread(done, none, none, 'refunds').size).toBe(0)
  // The open task finishing gets no dot.
  expect(settleUnread(none, new Set(['payout']), none, 'payout')).toBe(none)
})
