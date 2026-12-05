// Today (Today redesign, build 1): the greeting, the line to Approvals and the check's freshness, the composer, then the
// morning check's findings, day one's checklist, or the quiet day's figures and sample questions. Never a draft and never
// an Approve button: what waits for a yes waits in Approvals.
//
// Desktop layout, chosen when Today opens and held for the visit: with finding cards the composer docks at the foot and
// the cards scroll above it; with none it sits under the greeting as on a blank New chat, the group centred a little
// above the middle when short. A card that arrives mid-visit shows under the composer, so nothing moves while someone
// types. The phone keeps one top-aligned column.
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { agent, demo, type Instant, type Problem } from '../agent'
import type { TodaySummary } from '../../shared/contract/today'
import { Composer } from '../components/Composer'
import { askForTool } from '../lib/product-flow'
import { daysBefore, fmtCount, fmtMoney, hasAmount, majorOf, partOfDay, type Display } from '../lib/format'
import { display, nowOf } from '../state/display'
import { flags } from '../state/derive'
import { useCan, canNow } from '../state/can'
import { useCtx, useUi } from '../state/store'
import { FIGURE_QUESTIONS, type SampleSet } from '../state/sample-questions'
import { useSetupHidden, setSetupHidden } from '../state/setup-hidden'
import {
  approvalsLine, askAboutFinding, checkLine, MORNING_CHECK, setupOpen, setupSteps, stepsLeft, stepsLeftText, STORE, todayFindings, todayHead, todayKind,
  todaySamples, whenText, type CheckLine, type SetupStep, type TodayKind,
} from '../state/today'
import { useWaiting } from '../shell/asks-count'
import { Skeleton } from '@/components/ui/skeleton'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { escapeClosesMenuOnly } from '../ui/dialogs'
import { Button, CardGrid, EmptyState, Icon, IconButton, InhouseMark, LogoTile, MenuItem, SectionHeader } from '../ui'
import { PromptBento, RoutineCard } from '../ui/PromptBento'
import { TAP } from '../ui/fields'
import { ListGate } from '../ui/list-state'
import { isUrgent } from '../ui/severity'
import { gateOf } from './list-gate'
import { CHAT_FORBIDDEN } from './chat/notes'
import { prefersReducedMotion } from './chat/reveal'

const SKELETON_WIDTHS = ['w-39/50', 'w-16/25', 'w-43/50', 'w-7/10', 'w-29/50', 'w-41/50'] // 78, 64, 86, 70, 58 and 82%
const COLUMN = 'mx-auto w-full max-w-today-column'

type Layout = 'docked' | 'centred'

export function Today() {
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  const scenario = useUi(s => s.scenario)
  const canChat = useCan('chat')
  const d = display()
  const now = nowOf()
  const f = flags(ctx)
  const cardsGate = gateOf(ctx.data, 'problems')
  const toolsGate = gateOf(ctx.data, 'tools')
  const me = ctx.data.meta.currentUser.id
  const setupHidden = useSetupHidden(me)
  const admin = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.invite === true)
  const waiting = useWaiting(ctx)

  const findings = todayFindings(ctx)
  const steps = setupSteps(ctx, { now, d, admin, requested: !!ctx.agent.requestedTools[STORE] })
  const kind = todayKind(ctx, {
    loading: f.isLoading || cardsGate.state === 'loading',
    error: cardsGate.state !== 'ready' && cardsGate.state !== 'loading',
    setup: toolsGate.state === 'ready' && setupOpen(steps),
    findings: findings.length,
  })
  const summary = ctx.data.todaySummary
  const line = checkLine(ctx, now, d, summary?.asOf ?? null)
  const approvals = approvalsLine(waiting.count, waiting.questions)
  const head = todayHead(ctx, { kind, cards: findings.length, now, d, setupHidden, partOfDay: partOfDay(now, d), waiting: waiting.count })

  // The layout is picked once the page knows what it shows, and kept until the next visit (or the demo's next scenario).
  const [held, setHeld] = useState<{ layout: Layout; for: string } | null>(null)
  if (kind !== 'loading' && held?.for !== scenario) setHeld({ layout: kind === 'cards' ? 'docked' : 'centred', for: scenario })
  const layout: Layout = phone ? 'centred' : held?.layout ?? (kind === 'cards' ? 'docked' : 'centred')

  // Hide setup shortens the group, so the centring springs move it: ease it from where it was (not under reduced motion).
  const group = useRef<HTMLDivElement>(null)
  const before = useRef<number | null>(null)
  const toggleSetup = (hide: boolean) => {
    before.current = group.current?.getBoundingClientRect().top ?? null
    setSetupHidden(me, hide)
  }
  useLayoutEffect(() => {
    const el = group.current, from = before.current
    before.current = null
    if (!el || from === null || prefersReducedMotion()) return
    const dy = from - el.getBoundingClientRect().top
    if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  }, [setupHidden])

  const composer = canChat
    ? <Composer variant="today" showToolsLabel={!phone} docked={layout === 'docked'} />
    : <p data-no-chat role="note" className="m-0 box-border w-full max-w-chat-column rounded-2xl border border-border bg-card px-4.5 py-3.5 text-left text-base text-foreground-3">{CHAT_FORBIDDEN}</p>

  const header = (
    <div className="flex flex-col items-center text-center">
      <h1 className="px-3.5 text-hero leading-hero font-medium tracking-title text-pretty">
        {head.greeting}<span className="block text-muted-foreground">{head.headline}</span>
      </h1>
      {head.sub && <p data-today-sub className="m-0 mt-4 text-sm text-muted-foreground">{head.sub}</p>}
      {kind === 'setup' && setupHidden && setupOpen(steps) && <FinishSetup left={stepsLeft(steps)} onShow={() => toggleSetup(false)} />}
      <StatusRow kind={kind} approvals={approvals} line={line} />
    </div>
  )
  const content = <TodayContent kind={kind} findings={findings} steps={steps} setupHidden={setupHidden} onHide={() => toggleSetup(true)} summary={summary} canChat={canChat} now={now} d={d} />

  if (layout === 'docked') {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 basis-0 overflow-auto">
          <div className="relative mx-auto box-border max-w-page-wide px-(--app-pad-x) pt-today-top pb-10">
            {header}
            {content}
          </div>
        </div>
        {/* The page fades out under the composer; toasts stack above it (data-bottom-dock). */}
        <div data-bottom-dock className="relative z-composer flex-none px-(--app-pad-x) pb-5">
          <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-full h-6 bg-linear-to-b from-transparent to-background" />
          <div className={COLUMN}>{composer}</div>
        </div>
      </div>
    )
  }
  const body = (
    <div ref={group}>
      {header}
      <div className={cn(COLUMN, 'mt-6')}>{composer}</div>
      {content}
    </div>
  )
  if (phone) return <div className="relative mx-auto box-border max-w-page-wide px-(--app-pad-x) pt-today-top pb-14">{body}</div>
  return (
    // Two springs share the free space around the group and the rest block under it gives way first, so a short group's
    // centre sits near 40% of the window and a tall one starts at the normal top.
    <div data-today-centred className="flex min-h-0 flex-1 basis-0 flex-col overflow-auto px-(--app-pad-x)">
      <div aria-hidden="true" className="min-h-today-top flex-1 basis-0" />
      <div className="mx-auto w-full max-w-page-wide flex-none">{body}</div>
      <div aria-hidden="true" className="flex-1 basis-0" />
      <div aria-hidden="true" className="min-h-10 shrink grow-0 basis-today-rest" />
    </div>
  )
}

/** The Approvals line and the freshness line, one row on desktop. The quiet day's own line says when it was checked. */
function StatusRow({ kind, approvals, line }: { kind: TodayKind; approvals: string | null; line: CheckLine | null }) {
  const go = useUi(s => s.go)
  const showLine = line !== null && kind !== 'setup' && kind !== 'loading' && kind !== 'error' && (line.amber || kind === 'cards')
  if (!approvals && !showLine) return null
  return (
    <div data-today-status className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-2.5">
      {approvals && (
        <button type="button" data-approvals-line onClick={() => go('approvals')}
          className="inline-flex h-8.5 items-center gap-2 rounded-full bg-brand-tint px-3 text-sm text-brand-text transition-colors hover:bg-brand/12">
          <Icon name="task_alt" size={17} />
          <b className="font-semibold whitespace-nowrap">{approvals}</b>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1 font-semibold whitespace-nowrap">Open Approvals<Icon name="arrow_forward" size={15} /></span>
        </button>
      )}
      {showLine && (line.amber ? <CheckProblem line={line} /> : <p data-check-line className="m-0 text-sm text-muted-foreground">{line.text}</p>)}
    </div>
  )
}

/** A check that failed, is off or can't read the store: amber, with its fix. */
function CheckProblem({ line }: { line: CheckLine }) {
  const { go, showToast } = useUi.getState()
  const run = () => {
    // Shown once the run is taken; a refused run has the agent's own notice instead (as Routines' Run now).
    agent.runRoutine(MORNING_CHECK).then(() => showToast('The morning check is running now', { icon: 'play_arrow', ms: 4000 }), () => {})
  }
  const fix = line.fix
  return (
    <div role="status" data-check-line="amber" className="inline-flex min-h-9.5 flex-wrap items-center justify-center gap-x-2.5 gap-y-1 rounded-xl bg-warning-tint py-1.5 pr-1.5 pl-3.5 text-sm text-warning-on-tint">
      <Icon name="error" size={18} />
      <span className="text-left">{line.text}</span>
      {fix && (
        <Button variant="surface" size="sm" onClick={fix.kind === 'run' ? run : () => go(fix.kind === 'tools' ? 'apps' : 'routines')}>
          {fix.kind === 'run' && <Icon name="refresh" size={15} />}{fix.label}
        </Button>
      )}
    </div>
  )
}

/** Day one with the checklist hidden: one line under the greeting brings it back. */
function FinishSetup({ left, onShow }: { left: number; onShow: () => void }) {
  return (
    <button type="button" data-finish-setup onClick={onShow}
      className="mt-4 inline-flex h-7 items-center gap-1 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-accent">
      <span className="font-medium text-foreground-2">Finish setup</span><span aria-hidden="true">·</span><span>{stepsLeftText(left)}</span>
      <Icon name="chevron_right" size={16} />
    </button>
  )
}

function TodayContent({ kind, findings, steps, setupHidden, onHide, summary, canChat, now, d }: {
  kind: TodayKind; findings: Problem[]; steps: SetupStep[]; setupHidden: boolean; onHide: () => void; summary: TodaySummary | null
  canChat: boolean; now: number; d: Display
}) {
  const ctx = useCtx()
  const { ask, newChat } = useUi.getState()
  const samples = todaySamples(ctx, now, d)
  const aside = ctx.data.problems.length - ctx.data.problems.filter(p => !ctx.agent.setAside[p.id]).length

  if (kind === 'loading') return <Loading checking={ctx.data.status === 'loading'} />
  if (kind === 'error') return <div className={cn(COLUMN, 'mt-7')}><ListGate {...gateOf(ctx.data, 'problems')} what="today's cards" /></div>
  if (kind === 'cards') return <FindingCards findings={findings} canChat={canChat} />

  const tryAsking = canChat && <TryAsking samples={samples} onAsk={q => { void ask(q) }} onRoutine={t => newChat(t)} />
  if (kind === 'setup') {
    return <>
      {!setupHidden && <div className={cn(COLUMN, 'mt-7')}><Checklist steps={steps} onHide={onHide} /></div>}
      {tryAsking}
    </>
  }
  // The quiet day, or a check that didn't finish: the figures each beside the question that explains them, when the
  // agent has them; else the sample questions. Never an empty figure, a zero or an "unavailable" box.
  return <>
    {aside > 0 && <div className={cn(COLUMN, 'mt-7')}><EmptyState>Every card is set aside for today. Activity lists them, each with Undo.</EmptyState></div>}
    {summary && canChat
      ? <Figures summary={summary} samples={samples} now={now} d={d} onAsk={q => { void ask(q) }} onRoutine={t => newChat(t)} />
      : tryAsking}
  </>
}

function TryAsking({ samples, onAsk, onRoutine }: { samples: SampleSet; onAsk: (q: string) => void; onRoutine: (t: string) => void }) {
  if (!samples.questions.length && !samples.routine) return null
  return (
    <div className={cn(COLUMN, 'mt-7')}>
      <SectionHeader title="Try asking" className="mb-3" />
      <PromptBento questions={samples.questions} routine={samples.routine} onAsk={onAsk} onRoutine={onRoutine} />
    </div>
  )
}

function Loading({ checking }: { checking: boolean }) {
  const readDone = useCtx().data.tools
  return (
    <div className="mt-7">
      {/* The demo's Loading scenario is the morning check itself; in the product the lists are only being read (U-03). */}
      {checking
        ? <SectionHeader icon={<InhouseMark size={16} />} title="Reading your tools" count={`${readDone.readDone} of ${readDone.connected.length} done`} className="mb-3" />
        : <p role="status" data-list-loading className="sr-only">Loading</p>}
      <CardGrid size="wide" aria-hidden="true">
        {SKELETON_WIDTHS.map(w => (
          <div key={w} className="box-border flex min-h-47.5 flex-col gap-2.5 rounded-2xl border border-border bg-card p-4.5">
            <Skeleton className="h-2.5 w-18 animate-none rounded-sm" />
            <Skeleton className={`h-3.5 animate-none rounded-sm bg-fill-hover ${w}`} />
            <Skeleton className="h-2.5 w-31/50 animate-none rounded-sm" />
            <div className="flex-1" />
            <Skeleton className="h-4.5 w-21 animate-none rounded-sm bg-fill-hover" />
          </div>
        ))}
      </CardGrid>
    </div>
  )
}

/** What the morning check found: one list, urgent first, then newest. Ask Inhouse asks about the finding's own facts. */
function FindingCards({ findings, canChat }: { findings: Problem[]; canChat: boolean }) {
  const phone = useUi(s => s.phone)
  const { openProblem, ask, setAside } = useUi.getState()
  const tap = phone ? TAP : undefined
  const ids = findings.map(p => p.id)
  return (
    <CardGrid size="wide" className="mt-5">
      {findings.map(p => {
        const urgent = isUrgent(p.sev)
        const amount = hasAmount(p.cost) ? fmtMoney(p.cost, display()) : null
        const open = () => openProblem(p.id, ids)
        const askAbout = () => void ask(askAboutFinding(p, amount))
        return (
          // The title is the card's one link: its ::after stretches over the card, and the card's other buttons sit above it.
          <article key={p.id} data-finding={p.id} className="today-card relative flex cursor-pointer flex-col rounded-2xl bg-card shadow-card transition focus-within:shadow-float hover:shadow-float" aria-label={p.title}>
            <div className="flex flex-1 flex-col pt-4 pr-4 pl-5.5">
              <div className="flex min-h-7 items-center gap-2">
                {urgent && <Badge variant="destructive" size="lg">Urgent</Badge>}
                <span className="flex-1 text-sm font-medium text-foreground-3">{p.area}</span>
                {p.logos.length > 0 && (
                  <span className="mr-1 flex flex-none">
                    {p.logos.map(l => <LogoTile key={l} k={l} size="sm" round className="-mr-1.25 last:mr-0" />)}
                  </span>
                )}
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <IconButton icon="more_horiz" label={`More actions for ${p.title}`} size={18} variant="ghost" box="icon-sm" className={cn('relative z-raised -my-1.5 -mr-1', tap)} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" collisionPadding={16} aria-label="Card actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input"
                    // Escape closes only this menu, not every overlay (App's window listener hears it after Radix).
                    onEscapeKeyDown={escapeClosesMenuOnly}>
                    <MenuItem onSelect={() => setAside(p.id, 'snoozed')}>
                      <Icon name="snooze" size={18} /><span className="flex-1">Snooze until tomorrow</span>
                    </MenuItem>
                    <MenuItem onSelect={() => setAside(p.id, 'dismissed')}>
                      <Icon name="do_not_disturb_on" size={18} /><span className="flex-1">Not a problem</span>
                    </MenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <button type="button" onClick={open}
                className="mt-3 mr-1.5 block cursor-pointer rounded-xs text-left text-xl leading-snug font-semibold tracking-card after:absolute after:inset-0 after:rounded-2xl">{p.title}</button>
              <div className="mt-1.5 mr-1.5 text-base text-pretty text-foreground-3">{p.sub}</div>
              {/* The space sits above the amount, so amounts and bottom blocks line up across a row. */}
              <div className="min-h-3.5 flex-1" />
              <div className="flex flex-wrap items-baseline gap-x-2 pb-4">
                {/* A card with no money at stake (an item the check couldn't put a value on) shows no amount. */}
                {amount && <span className="text-2xl leading-none font-semibold tracking-stat tabular-nums">{amount}</span>}
                <span className="text-sm text-pretty text-muted-foreground">{p.costNote}</span>
              </div>
            </div>
            <div className={cn('mx-2 mb-2 flex gap-3 rounded-xl bg-muted p-3.5', phone ? 'flex-col' : 'items-center')}>
              {/* Two lines tall on desktop, so every footer in a grid row lines up whether the suggestion wraps or not. */}
              <div className={cn('flex min-w-0 flex-1 gap-1.5 text-sm text-foreground-3', phone ? 'items-start' : 'min-h-today-status items-center')}>
                <Icon name="lightbulb" size={15} weight={400} className="mt-px self-start" />
                <span className="min-w-0 flex-1 text-pretty">Suggested: {p.next}</span>
              </div>
              {/* Ink marks the cards that can't wait (the Urgent ones): the rest take the outline button, so the page says where to start. */}
              {canChat && <Button variant={urgent ? 'primary' : 'outline'} className={cn('relative z-raised', phone && 'self-start', tap)} onClick={askAbout}>Ask Inhouse</Button>}
            </div>
          </article>
        )
      })}
    </CardGrid>
  )
}

/** Day one: connect the store, its first check, and (for an admin) the team. Hide setup tucks it under the greeting. */
function Checklist({ steps, onHide }: { steps: SetupStep[]; onHide: () => void }) {
  const ctx = useCtx()
  const { openSettings, showToast, clearToast } = useUi.getState()
  const current = steps.find(s => s.state !== 'done')?.key
  const storeName = ctx.data.tools.details[STORE]?.name ?? 'Shopify'
  const request = () => askForTool({
    product: demo === null,
    request: () => agent.requestTool(STORE, true),
    say: () => showToast(`Request sent to your Inhouse team: connect ${storeName}`, { undo: () => { void agent.requestTool(STORE, false); clearToast() } }),
  })
  const action = (s: SetupStep): ReactNode => {
    if (s.key === 'store' && s.state === 'todo') return canNow('teamRequest') ? <Button onClick={request}>Request {storeName}</Button> : null
    if (s.key === 'store' && s.state === 'requested') return <Button variant="requested" disabled><Icon name="check" size={17} />Requested</Button>
    if (s.key === 'team' && s.state === 'todo') return <Button variant="outline" onClick={() => openSettings('team-members')}>Invite people</Button>
    return s.note && <span className="text-sm whitespace-nowrap text-muted-foreground">{s.note}</span>
  }
  return (
    <section data-setup aria-label="Setup" className="rounded-2xl border border-border bg-card px-4.5 pb-1 shadow-card">
      <div className="flex h-11 items-center justify-between border-b border-divider">
        <span className="text-sm text-muted-foreground">{stepsLeftText(stepsLeft(steps))}</span>
        <button type="button" data-hide-setup onClick={onHide}
          className="-mr-1.5 flex h-7 items-center rounded-md px-1.5 text-sm text-foreground-3 transition-colors hover:bg-accent hover:text-foreground">Hide setup</button>
      </div>
      <ol className="m-0 list-none p-0">
        {steps.map((s, i) => (
          <li key={s.key} data-setup-step={s.key} data-state={s.state} className={cn('flex min-h-17 items-center gap-3.5 py-3', i > 0 && 'border-t border-divider')}>
            <span aria-hidden="true" className={cn('flex size-7 flex-none items-center justify-center rounded-full text-sm font-strong tabular-nums',
              s.state === 'done' ? 'bg-brand-tint text-brand-text' : s.key === current ? 'bg-primary text-primary-foreground' : 'border border-input text-foreground-3')}>
              {s.state === 'done' ? <Icon name="check" size={16} /> : i + 1}
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn('flex items-center gap-2 text-base font-medium', s.key === current ? 'text-foreground' : s.state === 'done' ? 'text-muted-foreground' : 'text-foreground-2')}>
                {s.title}
                {s.state === 'done' && <span className="sr-only">(done)</span>}
                {s.optional && <span className="inline-flex h-5 items-center rounded-full border border-input px-1.75 text-2xs font-strong text-muted-foreground">Optional</span>}
              </span>
              <span className="mt-0.5 block text-sm text-pretty text-muted-foreground">{s.text}</span>
            </span>
            {action(s)}
          </li>
        ))}
      </ol>
    </section>
  )
}

const pct = (n: number) => `${(Math.abs(n) * 100).toFixed(1)}%`

/**
 * The quiet day's figures (option B): each beside the question that explains it, from the last full check. A figure
 * the agent doesn't have is left out, never shown as zero. Then the routine.
 */
function Figures({ summary, samples, now, d, onAsk, onRoutine }: {
  summary: TodaySummary; samples: SampleSet; now: number; d: Display; onAsk: (q: string) => void; onRoutine: (t: string) => void
}) {
  const ctx = useCtx()
  const storeName = ctx.data.tools.details[STORE]?.name ?? 'Shopify'
  const rows: { key: string; label: string; value: string; sub: ReactNode; question: string }[] = []
  if (summary.sales) {
    const { total, previous } = summary.sales
    const change = previous && majorOf(previous) > 0 ? (majorOf(total) - majorOf(previous)) / majorOf(previous) : null
    rows.push({
      key: 'sales', label: 'Sales, last 7 days', value: fmtMoney(total, d), question: FIGURE_QUESTIONS.sales,
      sub: change !== null && (
        <span className="flex items-center gap-1">
          <span className={cn('flex items-center gap-0.5 font-medium', change >= 0 ? 'text-success-text' : 'text-warning-text')}>
            <Icon name={change >= 0 ? 'arrow_upward' : 'arrow_downward'} size={14} />{pct(change)}
          </span>
          <span>on the 7 days before</span>
        </span>
      ),
    })
  }
  if (summary.waiting) {
    const { count, oldestPaidAt } = summary.waiting
    rows.push({ key: 'waiting', label: 'Orders waiting to ship', value: fmtCount(count, d), question: FIGURE_QUESTIONS.waiting, sub: oldestPaidAt && oldestPaid(oldestPaidAt, now, d) })
  }
  if (summary.refunds) {
    const { total, shareOfSales } = summary.refunds
    rows.push({ key: 'refunds', label: 'Refunds, last 7 days', value: fmtMoney(total, d), question: FIGURE_QUESTIONS.refunds, sub: shareOfSales !== null && `${pct(shareOfSales)} of sales` })
  }
  // Nothing to show: the sample questions instead, never an empty card.
  if (rows.length === 0) return <TryAsking samples={samples} onAsk={onAsk} onRoutine={onRoutine} />
  return (
    <div data-figures className={cn(COLUMN, 'mt-7')}>
      <SectionHeader icon={<LogoTile k={STORE} size="sm" />} title={storeName} className="mb-3"
        actions={<span className="text-sm text-muted-foreground">As of {whenText(summary.asOf, now, d)}</span>} />
      <div className="rounded-2xl border border-border bg-card shadow-card">
        {rows.map((r, i) => (
          <div key={r.key} data-figure={r.key} className={cn('flex flex-col items-stretch sm:flex-row', i > 0 && 'border-t border-divider')}>
            <div className="flex flex-none flex-col justify-center py-4.5 pr-4 pl-5 sm:w-59">
              <span className="text-sm text-foreground-3">{r.label}</span>
              <span className="mt-2.5 text-2xl leading-none font-semibold tracking-stat tabular-nums">{r.value}</span>
              {r.sub && <span className="mt-2.5 text-sm text-muted-foreground">{r.sub}</span>}
            </div>
            <button type="button" onClick={() => onAsk(r.question)}
              className="mx-2 mb-2 flex min-w-0 flex-1 items-center gap-3 rounded-xl bg-muted px-4 py-3 text-left transition-colors hover:bg-fill-hover sm:my-2 sm:ml-0">
              <span className="min-w-0 flex-1 text-base leading-card font-medium tracking-card text-pretty text-foreground">{r.question}</span>
              <Icon name="arrow_forward" size={16} className="text-muted-foreground" />
            </button>
          </div>
        ))}
      </div>
      {samples.routine && <div className="mt-2.5"><RoutineCard text={samples.routine} onOpen={onRoutine} /></div>}
    </div>
  )
}

const oldestPaid = (at: Instant, now: number, d: Display): string => {
  const days = daysBefore(at, now, d)
  return days <= 0 ? 'Oldest paid today' : days === 1 ? 'Oldest paid yesterday' : `Oldest paid ${days} days ago`
}
