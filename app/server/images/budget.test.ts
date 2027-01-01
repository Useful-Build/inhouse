// `make_image` over the real BrandAgent core (its gate and ledger queue) and the ledger fake in cap mode, with little of the
// month's cap left. Ways it can fail, written first:
//  1. a batch that doesn't fit ends the turn, so the agent can't say so or make fewer;
//  2. the refused batch leaves money held or files reserved, so the cheaper picture doesn't fit either;
//  3. a batch waiting for money keeps the turn's later calls waiting once its own time is up.
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { until } from '../egress/testing/harness.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { png } from '../files-io/testing/images.ts'
import { libraryStore } from '../files/store.ts'
import { makeImage, MakeImageInputSchema } from '../mcp/tools/images/index.ts'
import type { ToolDeps } from '../mcp/server/tool.ts'
import { d1Chat, ev, inAgent, MEMBER, ok, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness } from '../testing/brand-agent/core-harness.ts'
import { wired } from '../testing/brand-agent/egress-core.ts'
import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { ADMIT_MS, makeImages, type ImageDeps } from './make.ts'

const USAGE = { inputTokens: 100, outputTokens: 50, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0 }

/** A live turn of a brand with $0.50 left of its $10, and the tool as its agent calls it. */
async function tightTurn(h: Harness, chatId: string) {
  h.usage.capMicro = 10_000_000
  h.usage.spent = 9_500_000
  h.usage.ceilings = { 'claude-sonnet-5-6': 14_680_000 }
  h.usage.unitMicro = 50_000
  await d1Chat(chatId, MEMBER)
  const { turnId, runId } = ok(await h.submit(chatId, `key-${chatId}`))
  await settle()
  h.push(turnId, ev.started())
  const { rpc } = await wired(h, turnId)
  rpc.emitTurnFile = async (t, path, sha) => h.core.emitTurnFile(t, path, sha)
  rpc.imagesNoted = async (t, images) => h.core.imagesNoted(t, images)
  const asked: string[] = []
  const timers: { ms: number; fire: () => void }[] = []
  let calls = 0
  const files = fileStore({ db: env.DB, bucket: env.FILES })
  const deps: ImageDeps = {
    files, library: libraryStore({ db: env.DB, bucket: env.FILES }), rpc, directReady: true,
    upstream: async body => {
      asked.push(body.model as string)
      return Response.json({ data: [{ b64_json: btoa(String.fromCharCode(...await png([]))) }] })
    },
    fetch: () => { throw new Error('nothing is fetched') }, ownHosts: () => [], record: async () => undefined,
    timeout: ms => {
      const c = new AbortController()
      timers.push({ ms, fire: () => c.abort(new DOMException('late', 'TimeoutError')) })
      return c.signal
    },
    newFileId, now: () => h.clock.now, log: () => undefined, newCallId: () => `i_${++calls}`, noteRefusal: async () => undefined,
    choices: NO_IMAGE_CHOICES, setInterval: () => 0 as unknown as ReturnType<typeof setInterval>, clearInterval: () => undefined,
  }
  const scope = { memberId: MEMBER, chatId, runId, turnId, nowMs: h.clock.now, requestId: 'req-1' }
  const tools = { db: env.DB, images: { choices: async () => NO_IMAGE_CHOICES, make: (s, ask) => makeImages(s, ask, deps), cutOut: async () => { throw new Error('not asked') }, choose: async () => { throw new Error('not asked') } } } satisfies ToolDeps
  return { turnId, asked, timers, make: (args: Record<string, unknown>) => makeImage.call(MakeImageInputSchema.parse(args), scope, tools) }
}

it('$0.50 left: ten large pictures are refused in a sentence, the turn goes on, and one cheap picture is made', () => inAgent(async h => {
  const t = await tightTurn(h, 'chat-tight-1')
  const dear = await t.make({ prompt: 'Riviera print', count: 10, model: 'google/nano-banana-3', resolution: '4K' })
  expect(dear).toMatchObject({ isError: true, structuredContent: { error: 'spending_limit' } })
  expect(dear.content[0]!.text).toContain('Fewer, smaller or cheaper pictures may still fit')
  expect(t.asked).toEqual([])
  expect(h.turn(t.turnId)).toMatchObject({ state: 'live', fenced: 0 })

  const cheap = await t.make({ prompt: 'Riviera print' })
  expect(cheap.isError).toBeUndefined()
  expect(cheap.content[0]!.text).toContain('Made 1 picture with FLUX 3.1')
  expect(t.asked).toEqual(['black-forest-labs/flux-3-1-image'])
  h.push(t.turnId, ev.text('Here is one.'), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
  await settle()
  expect(h.turn(t.turnId)).toMatchObject({ outcome: 'done' })
  // The one picture's 1.5 cents, as its answer names no cost, and nothing for the ten.
  expect(h.usage.booked.get(t.turnId)).toBe(15_000)
}))

it("a batch waiting for money behind a running step stops waiting at its own limit, and the turn's next step goes ahead", () => inAgent(async h => {
  const t = await tightTurn(h, 'chat-tight-2')
  const step = (id: string, micro: number) => h.core.admitModelCall(t.turnId, id, { model: 'claude-sonnet-5-6', inputTokens: 1, maxTokens: 1, modifiers: {}, micro })
  expect(await step('c1', 200_000)).toEqual({ granted: true })
  h.core.renewModelCall(t.turnId, 'c1', { ...USAGE, micro: 0 })
  const dear = t.make({ prompt: 'Riviera print', count: 10, model: 'google/nano-banana-3', resolution: '4K' })
  await until(() => t.timers.length === 1)
  await settle()
  let next: unknown
  void step('c2', 40_000).then(a => { next = a })
  await settle()
  expect(next).toBeUndefined()
  expect(t.timers[0]!.ms).toBe(ADMIT_MS)
  t.timers[0]!.fire()
  expect(await dear).toMatchObject({ isError: true, structuredContent: { error: 'money_held' } })
  await settle()
  expect(next).toEqual({ granted: true })
  expect(h.turn(t.turnId)).toMatchObject({ state: 'live', fenced: 0 })
}))

it('$0.50 left: three Max pictures are refused with none paid for, and two, held at their whole price, are made', () => inAgent(async h => {
  const t = await tightTurn(h, 'chat-tight-3')
  const max = { prompt: 'Riviera print', model: 'openai/gpt-image-2.6-sunburst', quality: 'max' }
  expect(await t.make({ ...max, count: 3 })).toMatchObject({ isError: true, structuredContent: { error: 'spending_limit' } })
  expect(t.asked).toEqual([])
  expect((await t.make({ ...max, count: 2 })).isError).toBeUndefined()
  expect(t.asked).toEqual(['openai/gpt-image-2.6-sunburst', 'openai/gpt-image-2.6-sunburst'])
  h.push(t.turnId, ev.text('Here are two.'), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
  await settle()
  // $0.21072 each at OpenAI's price, and the prompt's 13 bytes at $5 a million.
  expect(h.usage.booked.get(t.turnId)).toBe(2 * 210_785)
}))
