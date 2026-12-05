import { amountOf, draftView, flags, lowRiskIds, memberFor, pendingIds, problemById, riskLabel, userName } from '../state/derive'
import { isUrgent } from '../ui/severity'
import { fmtTime } from '../lib/format'
import { display } from '../state/display'
import { Skeleton } from '@/components/ui/skeleton'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useCtx, useUi } from '../state/store'
import type { ApprovalSort } from '../state/store'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { escapeClosesMenuOnly } from '../ui/dialogs'
import { Avatar, Button, DetailList, Icon, LogoTile, MenuItem, Page, PageHeader, SectionHeader } from '../ui'
import { Select, TAP } from '../ui/fields'
import { AskSections, useAgentAsks } from './approvals/AgentAsks'

const SORTS: [ApprovalSort, string][] = [['oldest', 'Oldest first'], ['newest', 'Newest first'], ['stake', 'Most at stake']]

export function Approvals() {
  const ctx = useCtx()
  const approve = useUi(s => s.approve)
  const unapprove = useUi(s => s.unapprove)
  const openProblem = useUi(s => s.openProblem)
  const { approveMany, setAside, patch } = useUi.getState()
  const phone = useUi(s => s.phone)
  const sort = useUi(s => s.approvalSort)
  const tap = phone ? TAP : undefined
  const { agent } = ctx
  const go = useUi(s => s.go)
  // The agent's questions and actions for this person (Stage 1 M2-H; the demo's are its sample cards).
  const asks = useAgentAsks()
  // Sorted on when the draft was made, never on the shown "6:02 AM". Drafts made at the same moment keep the agent's
  // order, whichever way time sorts.
  const draftedAt = (id: string) => problemById(ctx.data, id).draftedAt.ms
  const byTime = (a: string, b: string) => draftedAt(a) - draftedAt(b)
  const pending = pendingIds(ctx).sort(sort === 'stake'
    ? (a, b) => amountOf(draftView(ctx, b).problem) - amountOf(draftView(ctx, a).problem)
    : sort === 'newest' ? (a, b) => byTime(b, a) : byTime)
  const lowRisk = lowRiskIds(ctx)
  // The review window steps through the waiting drafts in the order they're listed.
  const review = (id: string) => openProblem(id, pending)
  // Edit always opens the panel with the draft in view: its text ready to change, or a note field when it has no text.
  const edit = (id: string) => {
    review(id)
    patch({ editing: id })
  }
  const { noData, isLoading } = flags(ctx)
  // The drafts are the demo's drafted fixes (the product's server cards have none), from Act: they wait under Needs your OK.
  const draftsGate = gateOf(ctx.data, 'problems')
  const draftsShown = ctx.S >= 1 && !noData && draftsGate.state === 'ready'
  const drafts = draftsShown ? pending : []
  // Nothing is waiting only once every list is in: a list being read, or one that failed, is never "nothing here".
  const allIn = (asks.state === 'ready' || asks.state === 'off') && (noData ? !isLoading : draftsGate.state === 'ready')
  const nothing = allIn && asks.questions.length + asks.mine.length + asks.team.length + drafts.length === 0
  const approvedList = ctx.data.problems.filter(p => agent.approved[p.id]).map(p => draftView(ctx, p.id))

  const approveAll = lowRisk.length >= 2 && (
    <Button variant="outline" size="sm" className={tap} onClick={() => approveMany(lowRisk)}>
      <Icon name="done_all" size={16} />Approve all low-risk<span className="font-normal text-muted-foreground tabular-nums">{lowRisk.length}</span>
    </Button>
  )
  const waitingActions = (
    <>
      {approveAll}
      <Select label="Sort drafts" value={SORTS.find(([k]) => k === sort)![1]} options={SORTS.map(([, l]) => l)} minWidth={0}
        onChange={v => patch({ approvalSort: SORTS.find(([, l]) => l === v)![0] })}
        className={cn('rounded-lg border-transparent bg-transparent pr-1.5 pl-2.5 text-sm text-foreground-3 data-[size=default]:h-7', tap)} />
    </>
  )

  return (
    <Page>
      <PageHeader title="Approvals" description="Answer questions and review actions your agent wants to take. Nothing changes until someone says yes." />
      <AskSections asks={asks} draftCount={drafts.length} okActions={drafts.length === 0 ? undefined : phone ? approveAll || undefined : waitingActions}
        drafts={drafts.length > 0 && <>
        {drafts.map(id => {
          const dv = draftView(ctx, id)
          const p = dv.problem
          // Low risk (no money, no customers): one-tap Approve. Anything else: Review draft, which opens the panel.
          const low = lowRisk.includes(id)
          // The usual approver's first sentence, their name in semibold: "Leo Park usually signs off customer emails."
          const approver = dv.approverNote ? dv.approverNote.split('. ')[0].replace(/\.?$/, '.') : null
          const approverName = approver ? memberFor(ctx.data, approver, userName(ctx))?.name : undefined
          const named = approverName && approver?.startsWith(approverName) ? approverName : null
          const urgent = isUrgent(p.sev) && <Badge variant="destructive" size="lg">Urgent</Badge>
          const risk = <Badge variant={low ? 'muted' : 'warning'} size="lg">{low ? 'Low risk' : riskLabel(dv) ?? 'Needs review'}</Badge>
          const when = <span className="text-sm whitespace-nowrap text-muted-foreground">{p.area} · {fmtTime(p.draftedAt, display())}</span>
          const sources = (
            <span className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              {p.logos.length > 0 && (
                <span className="flex flex-none">{p.logos.map(l => <LogoTile key={l} k={l} size="sm" round className="-mr-1.25 last:mr-0" />)}</span>
              )}
              <span className="min-w-0">From {dv.sourceNames}</span>
            </span>
          )
          return (
            <Card key={id} className="gap-0 overflow-hidden rounded-2xl border-border py-0 shadow-card">
              {phone ? (
                <div className="border-b border-divider px-4.5 py-3.5">
                  <div className="flex flex-wrap items-center gap-2">{urgent}{risk}<span className="flex-1" />{when}</div>
                  <h2 className="mt-2 text-lg font-semibold">{dv.draftTitle}</h2>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-divider px-4.5 py-3.5">
                  {urgent}
                  <h2 className="min-w-40 flex-1 text-lg font-semibold">{dv.draftTitle}</h2>
                  {risk}{when}
                </div>
              )}
              {/* The demo links a draft to the finding it fixes; the product's actions never carry one. */}
              <button type="button" data-about={p.id} onClick={() => review(id)}
                className="mx-4.5 mt-3.5 flex items-center gap-2 rounded-lg bg-muted py-2 pr-2 pl-3 text-left text-sm text-foreground-2 transition-colors hover:bg-fill-hover">
                <Icon name="wb_twilight" size={17} className="text-foreground-3" />
                <span className="min-w-0 flex-1"><span className="text-muted-foreground">About:</span> <span className="font-medium">{p.title}</span></span>
                <Icon name="chevron_right" size={17} className="text-muted-foreground" />
              </button>
              <DetailList variant={phone ? 'relaxed' : 'ruled'} strong items={dv.lines} className={cn('px-4.5 py-1 text-base', phone && 'divide-y divide-divider')} />
              {dv.body && (
                <div className="mx-4.5 mt-3 rounded-xl bg-draft-sheet px-4 py-3.5 text-base leading-prose text-foreground-2 wrap-anywhere">
                  <div className="mb-1 text-sm text-muted-foreground">{dv.bodyLabel}</div>
                  {dv.body}
                </div>
              )}
              {p.lapsed && <p className="m-0 mx-4.5 mt-3 text-sm text-warning-text">{p.lapsed}</p>}
              {approver && (
                <div className="mx-4.5 mt-3.5 flex items-center gap-2 text-sm text-muted-foreground">
                  {named ? <Avatar who={named} size={24} fontSize={9} /> : <Icon name="person" size={16} />}
                  <span className="min-w-0 flex-1">{named ? <><b className="font-semibold text-foreground-2">{named}</b>{approver.slice(named.length)}</> : approver}</span>
                </div>
              )}
              {phone && <div className="px-4.5 pt-3.5">{sources}</div>}
              <div className="flex items-center gap-2 px-4.5 pt-3.5 pb-4">
                <Button size="lg" className={cn('whitespace-nowrap', phone && 'min-w-0 flex-1', tap)} onClick={low ? () => approve(id) : () => review(id)}>
                  {low ? <><Icon name="check" size={16} />{dv.cta}</> : <>Review draft<Icon name="arrow_forward" size={16} /></>}
                </Button>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="lg" aria-label={`More actions for ${dv.draftTitle}`} className={cn('flex-none', tap)}>More<Icon name="expand_more" size={18} /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" collisionPadding={16} aria-label="Draft actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input"
                    // Escape closes only this menu, not every overlay (App's window listener hears it after Radix).
                    onEscapeKeyDown={escapeClosesMenuOnly}>
                    <MenuItem onSelect={() => setAside(id, 'declined')}>
                      <Icon name="cancel_schedule_send" size={18} /><span className="flex-1">Don't send</span>
                    </MenuItem>
                    {low && (
                      <MenuItem onSelect={() => review(id)}>
                        <Icon name="visibility" size={18} /><span className="flex-1">Review</span>
                      </MenuItem>
                    )}
                    {/* A Slack post has no Edit (the product's card goes out as written). */}
                    {p.draft.kind !== 'Slack post' && (
                      <MenuItem onSelect={() => edit(id)}>
                        <Icon name="edit" size={18} /><span className="flex-1">Edit</span>
                      </MenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
                {!phone && <span className="ml-auto flex min-w-0 justify-end pl-2">{sources}</span>}
              </div>
            </Card>
          )
        })}
        </>} />
      {/* The drafts' own list: still being read, or a read that failed, says so (never "nothing is waiting"). */}
      {isLoading && (
        <div className="mt-7.5 flex flex-col gap-3">
          <p role="status" className="sr-only">Reading your tools</p>
          {[0, 1].map(i => (
            <div key={i} aria-hidden="true" className="box-border flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-4.5">
              <Skeleton className="h-3.5 w-3/5 animate-none rounded-sm bg-fill-hover" />
              <Skeleton className="h-2.5 w-4/5 animate-none rounded-sm" />
              <Skeleton className="h-2.5 w-7/10 animate-none rounded-sm" />
              <Skeleton className="mt-1.5 h-9.5 w-30 animate-none rounded-lg bg-fill-hover" />
            </div>
          ))}
        </div>
      )}
      {!noData && draftsGate.state !== 'ready' && <div className="mt-7.5"><ListGate {...draftsGate} what="the drafts" /></div>}
      {nothing && (
        <div role="status" data-approvals-empty className="mt-7.5 flex flex-col items-center rounded-2xl border border-border bg-card px-5.5 py-14 text-center">
          <h2 className="text-xl font-semibold tracking-card">Nothing is waiting for you.</h2>
          <p className="m-0 mt-2 max-w-reading-measure text-base text-pretty text-foreground-3">When your agent wants to change something, or needs an answer, it asks here first.</p>
          <Button variant="outline" size="lg" className={cn('mt-5', tap)} onClick={() => go('today')}>Back to Today</Button>
        </div>
      )}
      {approvedList.length > 0 && (
        <section aria-labelledby="approved-today">
          <SectionHeader id="approved-today" title="Approved today" className="mt-7.5 mb-2.5" />
          <Card className="gap-0 rounded-2xl border-border px-4.5 py-0.5 shadow-none">
            {approvedList.map(dv => (
              // On a phone the text takes its own line and the time and Undo wrap under it.
              <div key={dv.problem.id} className="flex min-h-14.75 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-divider py-2 text-sm">
                <Icon name="check_circle" size={17} weight={400} className="text-foreground" />
                <span className="min-w-0 flex-1 basis-40">{dv.doneText}</span>
                <span className={cn('inline-flex items-center gap-1.75 text-muted-foreground', phone && 'order-3 basis-full pl-6.5')}>{memberFor(ctx.data, dv.metaBy, userName(ctx)) && <Avatar who={dv.metaBy} size={20} fontSize={9} />}{dv.meta}</span>
                {dv.canUndo && <Button variant="soft" size="sm" className={tap} onClick={() => unapprove(dv.problem.id)}>Undo</Button>}
              </div>
            ))}
          </Card>
        </section>
      )}
    </Page>
  )
}
