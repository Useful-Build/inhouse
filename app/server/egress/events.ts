// The events route (p3-design 8.6, the push model of section 1): `POST /events/` `{ turnId, events }` (protocol v2
// `PushBatch`) from the root runner with the turn's token. The batch must be the grant's turn; then the BrandAgent
// ingests it and the Runner is touched (an incoming request that keeps it and its container active). The answer is the
// BrandAgent's `{ ackSeq, stop }`, or 410 once the turn has ended (the runner drops the batch).
// Before the BrandAgent ingests a batch, every web address in the agent's chat answer text goes through the
// leak check (answer-links.ts), so no stored answer holds one that carries private data. A transient failure fails the
// push (500, logged by the egress): the runner sends the batch again, and nothing unchecked is stored. A check that fails
// for good removes its address instead, so a batch can't be refused forever. An address the chat read in a record is
// removed the same way (record-links.ts).
// The Runner's touch (it keeps the container from sleeping) guards nothing: with the `STREAM_LIVE` switch it goes at
// most once a minute per runner and never holds the ack.
//
// The live lane (`POST /events/live`, `SPEED_VERSION`): the run's live frames, checked and broadcast by the BrandAgent in
// one call, with no storage write, no seq and no link check (the browser shows them inert; owner's decision Y1).
import { LIVE_BATCH_MAX_BYTES, LiveBatch, PUSH_BATCH_MAX_BYTES, PushBatch } from '../../shared/protocol/index.ts'
import { SPEED_SWITCHES } from '../speed-switches.ts'
import { hashRunToken } from '../do/brand-agent/tokens.ts'
import { cleanPushedAnswers } from './answer-links.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import type { EgressDeps } from './deps.ts'
import { jsonAnswer, parseJson, readCapped, scopeRefused } from './http.ts'

export async function eventsRoute(request: Request, path: string, grant: RunGrant, d: EgressDeps): Promise<Response> {
  if (path !== '/events/') return jsonAnswer({ error: 'not_found' }, 404)
  if (request.method !== 'POST') return jsonAnswer({ error: 'method' }, 405)
  const bytes = await readCapped(request, PUSH_BATCH_MAX_BYTES)
  if (bytes === null) return jsonAnswer({ error: 'too_large' }, 413)
  const batch = PushBatch.safeParse(parseJson(bytes))
  if (!batch.success) return jsonAnswer({ error: 'invalid' }, 400)
  if (batch.data.turnId !== grant.turnId) return scopeRefused('events', d)
  const clean = await cleanPushedAnswers(batch.data.events, {
    // An address goes when it carries private data, or when it was copied out of a record. Both are read at once.
    leaks: async (url, written) => (await Promise.all([d.answerUrlLeaks(url, written), d.recordLinks.copied(grant.chatId, url)])).includes(true),
    typed: () => d.typedLinks(grant.turnId), tool: hrefs => d.toolLinks.recorded(grant.chatId, hrefs), approved: d.approvedFacts,
  })
  // Counted, never the address: it may carry the very data it was removed for.
  if (clean.failed !== null) d.log({ event: 'answer_link_check_failed', error: clean.failed.error, count: clean.failed.count, runner: d.runner })
  if (clean.removed > 0) d.log({ event: 'answer_links_removed', count: clean.removed, runner: d.runner })
  const ack = await d.rpc.ingest(grant.turnId, clean.events)
  if ('gone' in ack) return jsonAnswer({ error: 'gone' }, 410)
  await touch(d)
  return jsonAnswer(ack)
}

/** How often a runner is touched from the events route at most (its container sleeps after 10 idle minutes). */
export const TOUCH_EVERY_MS = 60_000
/** When each runner was last touched from this isolate (a bound, not a promise: another isolate touches again). */
const touchedAt = new Map<string, number>()

async function touch(d: EgressDeps): Promise<void> {
  // The batch is stored; the next push touches again. Logged without ids, and only the error's name.
  const failed = (error: string) => d.log({ event: 'egress_touch_failed', route: 'events', error })
  if (!SPEED_SWITCHES.STREAM_LIVE) {
    try { await d.touchRunner(d.runner) } catch (e) { failed(e instanceof Error ? e.name : 'unknown') }
    return
  }
  const now = d.now()
  if (now - (touchedAt.get(d.runner) ?? Number.NEGATIVE_INFINITY) < TOUCH_EVERY_MS) return
  touchedAt.set(d.runner, now)
  d.waitUntil(d.touchRunner(d.runner).catch((e: unknown) => {
    touchedAt.delete(d.runner)
    failed(e instanceof Error ? e.name : 'unknown')
  }))
}

/**
 * `POST /events/live`, after the shared token check: the body read and checked, then the BrandAgent checks the token
 * again in the same step as it sends the frames (a requeue between the two calls revokes it), so an earlier attempt's
 * frames never reach a later one. 200 `LiveAck`; 401 once the token is refused, 410 once the events route has closed
 * (the runner ends the lane).
 * With the `STREAM_LIVE` switch off, every batch gets 410 before it is read, so a runner that was started with the lane
 * (its container still warm from before the switch went off) ends it at its next batch, and no frame reaches a socket.
 */
export async function liveRoute(request: Request, token: string, grant: RunGrant, d: EgressDeps): Promise<Response> {
  if (request.method !== 'POST') return jsonAnswer({ error: 'method' }, 405)
  if (!SPEED_SWITCHES.STREAM_LIVE) return jsonAnswer({ error: 'off' }, 410)
  const bytes = await readCapped(request, LIVE_BATCH_MAX_BYTES)
  if (bytes === null) return jsonAnswer({ error: 'too_large' }, 413)
  const batch = LiveBatch.safeParse(parseJson(bytes))
  if (!batch.success) return jsonAnswer({ error: 'invalid' }, 400)
  if (batch.data.turnId !== grant.turnId) return scopeRefused('events', d)
  const ack = await d.rpc.liveFrames(await hashRunToken(token), batch.data)
  if ('refused' in ack) {
    if (ack.refused === 'scope') return scopeRefused('events', d)
    d.log({ event: 'egress_refused', route: 'events', path: 'live', why: ack.refused, runner: d.runner })
    return jsonAnswer({ error: 'refused' }, ack.refused === 'closed' ? 410 : 401)
  }
  return jsonAnswer(ack)
}
