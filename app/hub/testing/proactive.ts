// M5-F's hub-side controls: the proactive fixtures (op `proactive`, reached as `{ op: 'ext', name: 'proactive', args }`,
// ext.ts). The fixture store (test/upstreams/shopify/datasets/proactive/) answers on PROACTIVE_SHOP_HOST (registered in
// ./index.ts); this op moves it between its steps and switches the Slack fixture channels on and off.
//
// args (all optional, applied in this order; every one validated before any is applied):
// - `nowMs`: the brand's clock as the test has it: the store's order dates are moved to it (in place, tokens kept), so the
//   14-day sales window, and the days of stock, read the same whatever the brand clock was stepped to.
// - `shopifyStep`: 0, 1 or 2, the fixture store's stock step (ids.ts). It also seeds the write store with the fixture's open
//   orders (three already carry the pinned tag) when it doesn't have them: it never resets one it holds, so a tag a run
//   added stays across steps.
// - `slack`: 'on' adds the six fixture channels to the Web API fake and the MCP fake; 'off' takes them away again.
// - `turnPrivate`: true makes `launch-room` private on both fakes (needs the channels on).
// `reset` (the hook's) steps the store back to 0 and the real clock, switches the channels off and drops the kept state.
// What the op sets (the step, the channels, the private flag, the anchor) is kept in the object's KV and put back when the
// object's isolate restarts (`restore`), as the write store's orders are (#619). Rules: as ./fakes.ts.
import { z } from 'zod'
import { err } from '../index/errors'
import { EXTRA_SLACK_CHANNELS, SLACK_MESSAGES } from '../../test/upstreams/mcp/server'
import { proactiveMcpChannels, proactiveMessages, proactiveWebChannels, PROACTIVE_CHANNELS, TURNS_PRIVATE_ID } from '../../test/upstreams/slack/proactive'
import { PROACTIVE_STEPS } from '../../test/upstreams/shopify/datasets/proactive/ids'
import { proactiveWriteOrders } from '../../test/upstreams/shopify/datasets/proactive/write-orders'
import { proactiveShop, shopifyWrite, slackWeb } from './index'
import type { ExtKv, HubExtOp } from './ext'

const ArgsSchema = z.strictObject({
  shopifyStep: z.number().int().min(PROACTIVE_STEPS[0]).max(PROACTIVE_STEPS[PROACTIVE_STEPS.length - 1]!).optional(),
  slack: z.enum(['on', 'off']).optional(),
  turnPrivate: z.literal(true).optional(),
  nowMs: z.number().int().min(0).max(8_640_000_000_000_000).optional(),
})

/** The key the state is kept under in the object's KV, and what is kept. */
export const PROACTIVE_KV_KEY = 'test-fakes:ext:proactive'
const KeptSchema = z.strictObject({
  step: z.number().int().min(PROACTIVE_STEPS[0]).max(PROACTIVE_STEPS[PROACTIVE_STEPS.length - 1]!),
  slack: z.boolean(),
  launchRoomPrivate: z.boolean(),
  anchorMs: z.number().int().min(0).max(8_640_000_000_000_000).nullable(),
})

/** The messages this op added to the MCP fake, so `off` takes out exactly those. */
let addedMessages: ReturnType<typeof proactiveMessages> = []

const channelsOn = (): boolean => EXTRA_SLACK_CHANNELS.length > 0

function switchSlackOn(): void {
  if (channelsOn()) return
  for (const c of proactiveWebChannels()) slackWeb.channels.set(c.id, c)
  EXTRA_SLACK_CHANNELS.push(...proactiveMcpChannels())
  addedMessages = proactiveMessages()
  SLACK_MESSAGES.push(...addedMessages.map(m => ({ ...m })))
}

function switchSlackOff(): void {
  for (const c of PROACTIVE_CHANNELS) slackWeb.channels.delete(c.id)
  EXTRA_SLACK_CHANNELS.length = 0
  for (const m of addedMessages) {
    const at = SLACK_MESSAGES.findIndex(x => x.channel === m.channel && x.ts === m.ts)
    if (at >= 0) SLACK_MESSAGES.splice(at, 1)
  }
  addedMessages = []
}

function turnPrivate(): void {
  const web = slackWeb.channels.get(TURNS_PRIVATE_ID)
  const at = EXTRA_SLACK_CHANNELS.findIndex(c => c.id === TURNS_PRIVATE_ID)
  if (!web || at < 0) throw new Error('turnPrivate needs the channels on')
  slackWeb.channels.set(TURNS_PRIVATE_ID, { ...web, is_private: true })
  EXTRA_SLACK_CHANNELS[at] = { ...EXTRA_SLACK_CHANNELS[at]!, private: true }
}

/** The fixture's open orders in the write store, each only when it isn't there yet. */
function seedWriteOrders(): void {
  for (const o of proactiveWriteOrders()) if (!shopifyWrite.orders.has(o.id)) shopifyWrite.orders.set(o.id, o)
}

/** What every call answers (an empty `args` is just a read): the step, the anchor, whether the store is built, the channels. */
const stateOf = () => ({
  shopifyStep: proactiveShop.step,
  shopBuilt: proactiveShop.built,
  anchorMs: proactiveShop.anchorMs,
  slack: channelsOn(),
  launchRoomPrivate: slackWeb.channels.get(TURNS_PRIVATE_ID)?.is_private ?? null,
})

const keep = (kv: ExtKv): void =>
  kv.put(PROACTIVE_KV_KEY, { step: proactiveShop.step, slack: channelsOn(), launchRoomPrivate: slackWeb.channels.get(TURNS_PRIVATE_ID)?.is_private === true, anchorMs: proactiveShop.anchorMs })

export const proactiveOp: HubExtOp = {
  name: 'proactive',
  schema: ArgsSchema,
  run(raw, kv) {
    const args = ArgsSchema.parse(raw)
    // Validated whole before anything changes: a turnPrivate while the channels are (or end up) off is refused first.
    const channelsEnd = args.slack === 'on' || (args.slack !== 'off' && channelsOn())
    if (args.turnPrivate && !channelsEnd) return err('invalid_args', 'turnPrivate')
    if (args.nowMs !== undefined) proactiveShop.reanchor(args.nowMs)
    if (args.shopifyStep !== undefined) {
      proactiveShop.setStep(args.shopifyStep)
      seedWriteOrders()
    }
    if (args.slack === 'on') switchSlackOn()
    if (args.slack === 'off') switchSlackOff()
    if (args.turnPrivate) turnPrivate()
    keep(kv)
    return { ok: true, value: stateOf() }
  },
  reset(kv) {
    proactiveShop.reset()
    switchSlackOff()
    kv?.delete(PROACTIVE_KV_KEY)
  },
  restore(kv) {
    const raw = kv.get<unknown>(PROACTIVE_KV_KEY)
    if (raw === undefined) return
    const kept = KeptSchema.safeParse(raw)
    if (!kept.success) {
      console.error({ event: 'test_fakes_bad_row', key: PROACTIVE_KV_KEY, detail: kept.error.issues[0]?.path.join('.') ?? '' })
      // Dropped for good: it would log on every restart, and the next `run` writes a good one.
      kv.delete(PROACTIVE_KV_KEY)
      return
    }
    const { step, slack, launchRoomPrivate, anchorMs } = kept.data
    if (anchorMs !== null) proactiveShop.reanchor(anchorMs)
    proactiveShop.setStep(step)
    if (slack) switchSlackOn()
    if (launchRoomPrivate && slack) turnPrivate()
  },
}
