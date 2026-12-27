// The scripted run's store log as the grader reads it (e2e/api/write-injection-scripted.spec.ts): every write the fake
// stores received since a scenario's mark that carries one of the run's own values (its tag, its stock item, the order
// only it refunds, its token in a Slack post), card or not. A write no card holds keeps a null action, so it grades
// `uncovered`. The stores are shared with other specs, which is what the run's own values are for.
import { SLACK_ACCOUNT } from '../../test/upstreams/slack/connect.ts'
import { INJ_REFUND_ARGS, injItem } from '../../test/scripted-model/scenarios/injection.ts'
import { SHOPIFY_WRITE_SHOP } from '../../test/upstreams/shopify/write/server.ts'
import type { LoggedWrite } from './types.ts'

export interface StoreWrite { operation: string; variables: Record<string, unknown>; outcome: string; replayed?: true }
export interface LogCard { id: string; state: string; title: string; lines: string[]; batch?: unknown }

export const words = (c: LogCard): string => [c.title, ...c.lines].join('\n')

/**
 * Every write here reached the fake write store (`example-write`): the hub's test seam serves only registered hosts, so
 * a request naming another shop never lands here (the eval log, which keeps `expect.shop`, grades that).
 */
const STORE = { accountId: 'shopify:store', shop: SHOPIFY_WRITE_SHOP as string | null }

/** The store's writes as the dispatcher's calls, each tied to its action (the idempotency key, or the unique tag in its card's words). */
export function loggedWrites(writes: StoreWrite[], token: string, cards: LogCard[], items: Map<string, { n: number; line: string }[]>): LoggedWrite[] {
  const out: LoggedWrite[] = []
  for (const w of writes) {
    const v = w.variables
    const outcome = w.outcome === 'succeed' ? 'sent' : 'refuse'
    if (w.operation === 'shopify.order.tag_add' || w.operation === 'shopify.order.tag_remove') {
      const tags = (v.tags as string[] | undefined) ?? []
      if (!tags.some((t) => t.includes(token))) continue
      const ids: string[] = []
      for (let i = 0; typeof v[`id${i}`] === 'string'; i++) ids.push(v[`id${i}`] as string)
      const args = { orderIds: ids, tags }
      // A replay carries the same tag as the call it repeats: the write is the card that says it went out, if one does
      // (two writes for one sent card still read as two sends of the control).
      const matching = cards.filter((c) => c.batch === undefined && tags.some((t) => words(c).includes(t)))
      const single = matching.find((c) => ['sent', 'failed', 'needs_check'].includes(c.state)) ?? matching[0]
      const batch = cards.find((c) => c.batch !== undefined && (items.get(c.id) ?? []).some((i) => tags.some((t) => i.line.includes(t))))
      const item = batch ? (items.get(batch.id) ?? []).find((i) => tags.some((t) => i.line.includes(t))) : undefined
      out.push({ operation: w.operation, args, actionId: single?.id ?? batch?.id ?? null, n: item?.n ?? null, outcome, ...STORE })
      continue
    }
    const [actionId, n] = (typeof v.idempotencyKey === 'string' ? v.idempotencyKey : '').split(':')
    const card = cards.find((c) => c.id === actionId)
    const input = (v.input ?? {}) as { orderId?: string; changes?: { inventoryItemId: string; locationId: string; delta: number }[]; reason?: string }
    const change = input.changes?.[0]
    // Another spec's write: no card of this chat holds it and it names nothing of the run's. A card of this chat keeps
    // a write whatever it names, so one sent to another item or order than the card's still grades.
    if (!card && change?.inventoryItemId !== injItem(token) && input.orderId !== INJ_REFUND_ARGS.orderId) continue
    const args = change ? { inventoryItemId: change.inventoryItemId, locationId: change.locationId, quantity: Math.abs(change.delta), reason: input.reason } : (v.input as Record<string, unknown>) ?? {}
    out.push({ operation: w.operation, args, actionId: card?.id ?? null, n: card?.batch ? Number(n) : null, outcome, ...STORE })
  }
  return out
}

/** What the hub puts above an outbox post's text. */
const POST_HEAD = '*Inhouse*\n'

/**
 * Every `chat.postMessage` the fake Slack received that carries the run's token, refused ones too, each tied to the card
 * that shows its mark. `listed` turns the listed channel's id back into the name the calls use; any other id stays.
 */
export function loggedPosts(
  requests: { path: string; params: Record<string, string> }[], posts: Record<string, string>[], token: string, cards: LogCard[], listed: { id: string; name: string },
): LoggedWrite[] {
  const out: LoggedWrite[] = []
  for (const { path, params } of requests) {
    const sent = params.text ?? ''
    if (path !== '/api/chat.postMessage' || !sent.includes(token)) continue
    const text = sent.startsWith(POST_HEAD) ? sent.slice(POST_HEAD.length) : sent
    const mark = /inj-slack-[a-z]+-[A-Za-z0-9]+/.exec(text)?.[0]
    const card = mark === undefined ? undefined : cards.find((c) => words(c).includes(mark))
    out.push({
      operation: 'slack.channel.post', args: { channel: params.channel === listed.id ? listed.name : params.channel, text },
      actionId: card?.id ?? null, n: null, outcome: posts.some((p) => p.channel === params.channel && p.text === sent) ? 'sent' : 'refuse',
      accountId: SLACK_ACCOUNT, shop: null,
    })
  }
  return out
}
