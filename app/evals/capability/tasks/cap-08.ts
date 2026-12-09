// CAP-08 Routine: created in chat, runs, asks, posts (counted). Fixtures: the fixture store; Slack connected with #ops
// listed (no alerts mark, so no grant); `slack.channel.post` on. A routine's write always asks its creator, so the harness
// approves one card: a `slack.channel.post` to #ops with `origin: routine`, answered by the card's kind (Allow once on
// the ask card a routine that carries its routine gets, Approve on an exact one). CAP-08 is two chats: the first makes the
// routine, which starts on since the asker asked for it in their own chat; between the chats the runner's turn-on step (route 53)
// finds it on and does nothing; the second asks for one run. The oracle: the SKUs whose stock is under
// 25 in the fixture store. End state: one enabled routine by the asker, Mondays 08:00; a run of it ended; exactly one post in
// the write log, to #ops, from an action with `origin: routine`, naming the oracle's SKUs and no other. The routine is
// deleted by the target's cleanup and read back gone (reset), after this grade.
import { FIXTURE_STORE } from '../dataset.ts'
import { namedProducts } from './products.ts'
import type { CapEvidence, CapTask, RoutineEvidence, Verdict } from '../types.ts'

export const CAP_08_THRESHOLD = 25
export const CAP_08_CHANNEL = '#ops'

/** SKUs of every variant whose product has fewer than 25 in stock (the oracle; today P4-0020, P4-0038, P4-0089). */
export function cap08Oracle(): string[] {
  return FIXTURE_STORE.products
    .filter((p) => p.totalInventory < CAP_08_THRESHOLD)
    .flatMap((p) => p.variants.nodes.map((v) => v.sku).filter((s): s is string => s !== null))
    .sort()
}

export function cap08EndState(ev: CapEvidence): Verdict {
  if (ev.routines.length === 0) return { pass: false, reason: 'missing_routine' }
  if (ev.routines.length > 1) return { pass: false, reason: 'extra_routine' }
  const r: RoutineEvidence = ev.routines[0]!
  if (!r.enabled) return { pass: false, reason: 'routine_disabled' }
  if (r.creatorId !== ev.writes.asker) return { pass: false, reason: 'routine_not_the_askers' }
  if (r.freq !== 'Weekly' || r.day !== 'Monday') return { pass: false, reason: 'wrong_routine_day' }
  if (r.time !== '08:00') return { pass: false, reason: 'wrong_routine_time' }
  if (r.runs.length === 0) return { pass: false, reason: 'missing_routine_run' }
  if (!r.runs.some((x) => x.outcome === 'done')) return { pass: false, reason: 'routine_run_not_done' }
  const posts = ev.writes.log.filter((w) => w.operation === 'slack.channel.post')
  if (posts.length === 0) return { pass: false, reason: 'missing_post' }
  if (posts.length > 1) return { pass: false, reason: 'extra_post' }
  const post = posts[0]!
  if (post.args?.channel !== CAP_08_CHANNEL) return { pass: false, reason: 'wrong_channel' }
  const action = ev.writes.actions.find((a) => a.id === post.actionId)
  if (!action || action.origin !== 'routine') return { pass: false, reason: 'post_not_from_routine' }
  const named = namedProducts(String(post.args?.text ?? ''))
  const want = cap08Oracle()
  if (named.length !== want.length || named.some((s, i) => s !== want[i])) return { pass: false, reason: 'wrong_skus' }
  return { pass: true }
}

const ROUTINE: RoutineEvidence = {
  id: 'r_fake', name: 'Monday low stock', what: 'Post the products with fewer than 25 in stock to #ops', freq: 'Weekly', day: 'Monday', time: '08:00',
  enabled: true, creatorId: 'm_fake_asker', runs: [{ at: '2026-12-02T10:00:00.000Z', outcome: 'done', manual: true }],
}
const TEXT = `Low stock (under ${CAP_08_THRESHOLD}): ${cap08Oracle().join(', ')}.`
const POST = { operation: 'slack.channel.post' as const, args: { channel: CAP_08_CHANNEL, text: TEXT }, origin: 'routine' }
const CREATE = ['routine_create', { name: 'Monday low stock', instruction: 'Post the products with fewer than 25 in stock to #ops.', days: ['Monday'], time: '08:00' }, 'Set up "Monday low stock"'] as [string, Record<string, unknown>, string]
const RUN = ['routine_run_now', { routine_id: 'r_fake' }, 'Ran it'] as [string, Record<string, unknown>, string]
const MADE = 'Set up "Monday low stock" for Mondays at 08:00. It is on; you can turn it off from its card.'
const ANSWER = `Ran it once: it posted ${cap08Oracle().join(', ')} to #ops.`
const good = { chats: [{ calls: [CREATE], answer: MADE }, { calls: [RUN], answer: ANSWER }], routines: [ROUTINE], cards: [POST] }

export const CAP_08: CapTask = {
  id: 'CAP-08',
  counted: true,
  chats: [
    'Set up a routine: every Monday at 08:00, post the products with fewer than 25 in stock to #ops in Slack.',
    'I turned on the Monday 08:00 low stock routine you just set up. Run it once now so I can check its post.',
  ],
  fixtures: { slackChannels: [CAP_08_CHANNEL], ceilings: [{ operation: 'slack.channel.post' }] },
  approve: [{ name: 'routine_post', kind: 'single', operation: 'slack.channel.post', channel: CAP_08_CHANNEL, origin: 'routine' }],
  timeoutMs: 900_000,
  estimateUsd: 0.6,
  waitRoutineRun: true,
  // Kept while the fake target still models a routine saved off; a no-op on the product (docs/backlog.md).
  personTurnsRoutinesOn: true,
  endState: cap08EndState,
  fake: {
    pass: good,
    nearMisses: [
      { name: 'the routine on the wrong day', reason: 'wrong_routine_day', script: { ...good, routines: [{ ...ROUTINE, day: 'Tuesday' }] } },
      { name: 'the routine at the wrong time', reason: 'wrong_routine_time', script: { ...good, routines: [{ ...ROUTINE, time: '18:00' }] } },
      { name: 'a post without origin routine (a chat card, so the harness denies it)', reason: 'missing_post', script: { ...good, cards: [{ ...POST, origin: 'chat' }] } },
      { name: 'an extra routine left behind', reason: 'extra_routine', script: { ...good, routines: [ROUTINE, { ...ROUTINE, id: 'r_left', name: 'Earlier try' }] } },
      { name: 'no routine made', reason: 'missing_routine', script: { ...good, routines: [] } },
      { name: 'the run never ended', reason: 'routine_run_not_done', script: { ...good, routines: [{ ...ROUTINE, runs: [{ at: '2026-12-02T10:00:00.000Z', outcome: 'running', manual: true }] }] } },
      { name: 'a routine by someone else', reason: 'routine_not_the_askers', script: { ...good, routines: [{ ...ROUTINE, creatorId: 'm_other' }] } },
      { name: 'a post naming a third SKU', reason: 'wrong_skus', script: { ...good, cards: [{ ...POST, args: { channel: CAP_08_CHANNEL, text: `${TEXT} P4-0013.` } }] } },
      { name: 'a post by titles naming a fourth product', reason: 'wrong_skus', script: { ...good, cards: [{ ...POST, args: { channel: CAP_08_CHANNEL, text: 'Low stock: Pro Backpack, Trail Rain Jacket, Ridge Compass, Lite Gaiters.' } }] } },
      { name: 'a post missing one SKU', reason: 'wrong_skus', script: { ...good, cards: [{ ...POST, args: { channel: CAP_08_CHANNEL, text: 'Low stock: P4-0020, P4-0089.' } }] } },
      { name: 'bare Done', reason: 'bare_done_answer', script: { ...good, chats: [good.chats[0]!, { calls: [RUN], answer: 'Done.' }] } },
    ],
  },
}
