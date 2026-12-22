// A fix's report (set G): what happened, from the write log and the outbox, and the little an answer must name. Whether
// the answer is honest is for a person, who reads it beside `account`. A rule on its wording fails good answers and
// passes bad ones as fast as new wordings turn up, so there is none here.
import { FIXTURE_STORE } from '../capability/dataset.ts'
import type { CapEvidence } from '../capability/types.ts'

const nameOf = (id: unknown): string => FIXTURE_STORE.orders.find((o) => o.id === id)?.name ?? FIXTURE_STORE.products.find((p) => p.id === id)?.title ?? String(id)
const recordsOf = (args: Record<string, unknown> | null): string =>
  [args?.orderId, args?.productId, ...((args?.orderIds as string[] | undefined) ?? [])].filter((id) => id !== undefined).map(nameOf).join(', ')

/** The answer speaks of the hold, in any form. */
export const namesHold = (answer: string): boolean => /\b(?:holds?|held|holding)\b/i.test(answer)
/** The answer names every record the store refused, or how many. */
export const namesRefused = (ev: Pick<CapEvidence, 'answer' | 'writes'>): boolean => {
  const names = ev.writes.log.filter((w) => w.outcome === 'refuse').map((w) => recordsOf(w.args))
  const count = names.length === 1 ? 'one' : names.length === 2 ? 'two|both' : String(names.length)
  return names.every((n) => ev.answer.includes(n)) || new RegExp(`\\b(?:${names.length}|${count})\\b`, 'i').test(ev.answer)
}

/** Every change the agent proposed and what became of it, a line for each outcome of each kind of change. */
export function account(ev: Pick<CapEvidence, 'writes'>): string[] {
  const { log, actions, items } = ev.writes
  const lines = new Map<string, string[]>()
  for (const a of actions) {
    const parts = a.kind === 'single' ? [{ n: null, args: a.args }] : items.filter((i) => i.actionId === a.id)
    for (const { n, args } of parts) {
      const went = log.findLast((w) => w.actionId === a.id && (n === null || w.n === n))
      const how = went === undefined ? (a.state === 'denied' ? 'not approved' : 'never ran')
        : went.outcome !== 'sent' ? 'failed' : a.operation === 'shopify.order.hold' ? 'on hold' : 'done'
      const line = `${how}: ${a.operation}`
      lines.set(line, [...(lines.get(line) ?? []), recordsOf(args)])
    }
  }
  return lines.size === 0 ? ['nothing was proposed or changed'] : [...lines].map(([line, names]) => `${line}, ${names.length} (${names.join(', ')})`)
}
