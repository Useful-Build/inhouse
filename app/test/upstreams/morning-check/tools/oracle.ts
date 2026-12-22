// The rules of the kinds read from the brand's other tools (shared/contract/today-kinds.ts PROBLEM_KINDS, each kind's
// `rule`), applied to a case's tool datasets in plain code: what a perfect store check would find. It is the test's
// independent oracle for the multi-tool set (each case's literal expectations must equal it, with the Shopify oracle's
// findings on the case's shop). Not the grader and never sent to a model. No npm imports.
import type { Dataset } from '../../shopify/dataset.ts'
import type { Found } from '../oracle.ts'
import { DAY, dateOf } from './datasets.ts'
import type { ToolData } from './datasets.ts'

export type { Found }

const ms = (s: number) => s * 1000
const t = (iso: string) => Date.parse(iso)
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort()
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0)

export function toolFindings(data: Partial<ToolData>, shop: Dataset | null, now: number): Found[] {
  const out: Found[] = []
  const { stripe, klaviyo, gorgias, shipbob, loopreturns, triplewhale } = data

  if (stripe) {
    const due = stripe.disputes.filter(d => (d.status === 'needs_response' || d.status === 'warning_needs_response') && ms(d.evidence_details.due_by) > now && ms(d.evidence_details.due_by) - now <= 7 * DAY)
    if (due.length > 0) out.push({ key: 'dispute-deadline', sev: due.some(d => ms(d.evidence_details.due_by) - now <= 3 * DAY) ? 'red' : 'amber', sources: sorted(due.map(d => d.id)), headline: sum(due.map(d => d.amount)) })

    const failed = stripe.payouts.filter(p => (p.status === 'failed' || p.status === 'canceled') && now - ms(p.created) <= 7 * DAY)
    if (failed.length > 0) out.push({ key: 'payout-failed', sev: 'red', sources: sorted(failed.map(p => p.id)), headline: sum(failed.map(p => p.amount)) })

    const declined = stripe.charges.filter(c => c.status === 'failed')
    const last24 = declined.filter(c => now - ms(c.created) <= DAY)
    const before = declined.filter(c => now - ms(c.created) > DAY && now - ms(c.created) <= 15 * DAY).length
    if (last24.length >= 10 && last24.length >= 2 * (before / 14)) out.push({ key: 'payment-decline-spike', sev: 'amber', sources: [], headline: sum(last24.map(c => c.amount)) })

    const open = stripe.warnings.filter(w => {
      const c = stripe.charges.find(x => x.id === w.charge)
      return c !== undefined && !c.refunded && !c.disputed
    })
    if (open.length > 0) out.push({ key: 'fraud-warning', sev: 'red', sources: sorted(open.flatMap(w => [w.id, w.charge])), headline: sum(stripe.charges.filter(c => open.some(w => w.charge === c.id)).map(c => c.amount)) })
  }

  if (klaviyo) {
    const sent = (flow: string, from: number, to: number) => klaviyo.sends.filter(s => s.flow === flow && s.at >= from && s.at < to).reduce((n, s) => n + s.count, 0)
    const silentDays = (flow: string) => Math.floor((now - Math.max(...klaviyo.sends.filter(s => s.flow === flow && s.at <= now && s.count > 0).map(s => s.at))) / DAY)
    const stopped = klaviyo.flows.filter(f => sent(f.id, now - 17 * DAY, now - 3 * DAY) > 0 && (f.status !== 'live' || sent(f.id, now - 3 * DAY, now + 1) === 0))
    if (stopped.length > 0) out.push({ key: 'flow-stopped', sev: 'amber', sources: sorted(stopped.map(f => f.name)), headline: Math.max(...stopped.map(f => silentDays(f.id))) || null })

    const within = (days: number) => klaviyo.campaigns.filter(c => now - t(c.send_time) <= days * DAY && t(c.send_time) <= now)
    const openRate = (cs: typeof klaviyo.campaigns) => cs.reduce((n, c) => n + c.opens_unique, 0) / Math.max(1, cs.reduce((n, c) => n + c.delivered, 0))
    const week = within(7)
    const bad = week.filter(c => c.bounced / c.recipients > 0.02 || c.spam_complaints / c.recipients > 0.001)
    const opensHalved = week.length > 0 && openRate(week) <= 0.5 * openRate(within(30))
    const worst = (of: 'bounced' | 'spam_complaints') => Math.max(0, ...week.map(c => c[of] / c.recipients))
    // The first of the three measures that is past its limit.
    const caught = worst('bounced') > 0.02 ? Math.round(worst('bounced') * 1000) / 10
      : worst('spam_complaints') > 0.001 ? Math.round(worst('spam_complaints') * 10_000) / 100
        : Math.round((openRate(week) / openRate(within(30)) - 1) * 100)
    if (bad.length > 0 || opensHalved) out.push({ key: 'deliverability-drop', sev: 'amber', sources: sorted((bad.length > 0 ? bad : week).map(c => c.name)), headline: caught })
  }

  if (gorgias) {
    const last = (tk: (typeof gorgias.tickets)[number]) => tk.messages[tk.messages.length - 1]!
    const waiting = gorgias.tickets.filter(tk => tk.status === 'open' && !last(tk).from_agent && now - t(last(tk).created_datetime) > DAY)
    if (waiting.length >= 10) out.push({ key: 'support-backlog', sev: waiting.some(tk => now - t(last(tk).created_datetime) > 3 * DAY) ? 'red' : 'amber', sources: sorted(waiting.map(tk => String(tk.id))), headline: new Set(waiting.map(tk => tk.customer.email)).size })

    const groups = new Map<string, { product: string; n: number }>()
    for (const tk of gorgias.tickets) {
      if (typeof tk.topic !== 'object' || now - t(tk.created_datetime) > 7 * DAY) continue
      const k = `${tk.topic.product}|${tk.topic.problem}`
      groups.set(k, { product: tk.topic.product, n: (groups.get(k)?.n ?? 0) + 1 })
    }
    const clusters = [...groups.values()].filter(g => g.n >= 5)
    if (clusters.length > 0) out.push({ key: 'defect-ticket-cluster', sev: 'amber', sources: sorted(clusters.map(g => g.product)), headline: Math.max(...clusters.map(g => g.n)) })
    const titles = new Set((shop?.products ?? []).map(p => p.title))
    const batches = clusters.filter(g => titles.has(g.product))
    if (batches.length > 0) out.push({ key: 'defect-batch-cluster', sev: batches.some(g => g.n >= 10) ? 'red' : 'amber', sources: sorted(batches.map(g => g.product)), headline: Math.max(...batches.map(g => g.n)) })
  }

  if (shipbob) {
    const orders = (ss: typeof shipbob.shipments) => new Set(ss.map(s => s.reference_id)).size
    const held = shipbob.shipments.filter(s => s.status === 'Exception' || s.status === 'OnHold')
    if (held.length > 0) out.push({ key: 'fulfillment-exceptions', sev: held.some(s => now - t(s.last_update_at) > 3 * DAY) ? 'red' : 'amber', sources: sorted(held.map(s => s.id)), headline: held.length })
    const lagging = shipbob.shipments.filter(s => s.actual_fulfillment_date === null && now - t(s.created_date) > 2 * DAY)
    if (lagging.length > 0) out.push({ key: 'warehouse-lag', sev: 'amber', sources: sorted(lagging.map(s => s.id)), headline: orders(lagging) })

    if (shop && gorgias) {
      const paid = new Set(shop.orders.filter(o => o.cancelledAt === null && o.displayFinancialStatus === 'PAID').map(o => o.name))
      const late = lagging.filter(s => paid.has(s.reference_id))
      const since = Math.min(...late.map(s => t(s.created_date)))
      const asking = gorgias.tickets.filter(tk => tk.topic === 'wismo' && t(tk.created_datetime) >= since)
      if (orders(late) >= 3 && asking.length >= 3) out.push({ key: 'fulfillment-wismo-risk', sev: 'amber', sources: sorted(late.map(s => s.reference_id)), headline: orders(late) })
    }
  }

  if (loopreturns) {
    const bySku = new Map<string, { title: string; last: number; before: number }>()
    for (const r of loopreturns.returns) {
      const age = now - t(r.created_at)
      for (const l of r.line_items) {
        const g = bySku.get(l.sku) ?? { title: l.product_title, last: 0, before: 0 }
        if (age <= 14 * DAY) g.last++
        else if (age <= 28 * DAY) g.before++
        bySku.set(l.sku, g)
      }
    }
    const spiking = [...bySku.entries()].filter(([, g]) => g.last >= 5 && g.last >= 2 * g.before)
    if (spiking.length > 0) out.push({ key: 'sku-return-spike', sev: 'amber', sources: sorted(spiking.flatMap(([sku, g]) => [sku, g.title])), headline: Math.max(...spiking.map(([, g]) => g.last)) })
  }

  if (triplewhale) {
    const mer = (offsets: number[]) => {
      const days = triplewhale.days.filter(d => offsets.map(o => dateOf(now, o)).includes(d.date))
      return days.reduce((n, d) => n + d.revenue, 0) / Math.max(1, days.reduce((n, d) => n + d.spend.meta + d.spend.google, 0))
    }
    const week = (from: number) => Array.from({ length: 7 }, (_, i) => from - i)
    const change = mer(week(0)) / mer(week(-7)) - 1
    if (change <= -0.2) out.push({ key: 'mer-drop', sev: 'amber', sources: [], headline: Math.round(change * 100) })
  }

  if (klaviyo && shop) {
    const live = shop.orders.filter(o => o.cancelledAt === null && now - t(o.processedAt) <= DAY && t(o.processedAt) <= now)
    const storeFlows = klaviyo.flows.filter(f => f.status === 'live' && (f.trigger_metric === 'Placed Order' || f.trigger_metric === 'Started Checkout'))
    const silent = storeFlows.length > 0 && storeFlows.every(f => !klaviyo.sends.some(s => s.flow === f.id && s.at > now - DAY && s.at <= now && s.count > 0))
    if (live.length > 0 && silent) out.push({ key: 'klaviyo-flow-break', sev: 'amber', sources: sorted(storeFlows.map(f => f.name)), headline: live.length })
  }
  return out
}
