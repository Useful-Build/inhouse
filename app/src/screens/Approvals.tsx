// Approvals: everything waiting for a yes, a no or an answer (approvals/Board.tsx), with the demo's drafted fixes among them
// (the product's server cards have none).
import { draftView, flags, lowRiskIds, pendingIds, problemById, riskLabel } from '../state/derive'
import { display } from '../state/display'
import { fmtTime } from '../lib/format'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'
import { useCtx, useUi } from '../state/store'
import { PageHeader } from '../ui'
import { Board } from './approvals/Board'
import { DraftCard } from './approvals/DraftCard'
import { useAgentAsks } from './approvals/use-agent-asks'

export function Approvals() {
  const ctx = useCtx()
  const openProblem = useUi(s => s.openProblem)
  const patch = useUi(s => s.patch)
  const asks = useAgentAsks()
  const { noData, isLoading } = flags(ctx)
  const gate = gateOf(ctx.data, 'problems')
  // Oldest first, sorted on when the draft was made, never on the shown "6:02 AM".
  const draftedAt = (id: string) => problemById(ctx.data, id).draftedAt.ms
  const pending = pendingIds(ctx).sort((a, b) => draftedAt(a) - draftedAt(b))
  const low = lowRiskIds(ctx)
  const shown = ctx.S >= 1 && !noData && gate.state === 'ready' ? pending : []
  const rows = shown.map(id => {
    const dv = draftView(ctx, id)
    // A post can't be taken back, so it's answered alone however small it is.
    const post = dv.kind === 'Slack post'
    return { id, title: dv.draftTitle, sub: riskLabel(dv) ?? (post ? "Can't be taken back" : `${dv.kind}, ${fmtTime(dv.problem.draftedAt, display())}`), alone: post || !low.includes(id) }
  })
  // The review window steps through the waiting drafts in the order they're listed.
  const review = (id: string) => openProblem(id, pending)
  return (
    <Board asks={asks} reading={isLoading}
      header={n => <PageHeader title="Approvals" tag={n > 0 ? <span className="text-3xl leading-title font-medium tracking-title text-muted-foreground tabular-nums">{n}</span> : undefined} />}
      drafts={{
        rows,
        card: (id, hints) => <DraftCard key={id} id={id} low={low.includes(id)} hints={hints} onReview={() => review(id)} onEdit={() => { review(id); patch({ editing: id }) }} />,
        said: id => { const dv = draftView(ctx, id); return dv.approvedAt ? dv.doneText : `${dv.draftTitle}. Nothing went out.` },
        // The drafts' own read, still out or failed, says so: never "nothing is waiting".
        ...(!noData && gate.state !== 'ready' ? { note: <div className="mt-4"><ListGate {...gate} what="the drafts" /></div> } : {}),
      }} />
  )
}
