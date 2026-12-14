// Today (Today redesign, build 1): the greeting, the line to Approvals and the check's freshness, the composer, then the
// morning check's findings, day one's checklist, or the quiet day's figures and sample questions. Never a draft and never
// an Approve button: what waits for a yes waits in Approvals.
//
// Desktop layout, picked once Today knows what it shows and held for the visit: with finding cards the composer docks at
// the foot and the cards scroll above it; with none it sits under the greeting as on a blank New chat, the group centred
// a little above the middle when short. While the lists are read the page draws in the layout it settled in last time
// (kept in this browser), so a brand with cards doesn't open centred and jump. Both layouts are one tree with the
// composer in the same place in it (CSS order and sticky move it), so a wrong guess never remounts it or drops focus.
// Once settled, the space above the group is frozen: a card that arrives mid-visit shows under the composer, so nothing
// moves while someone types. The phone keeps one top-aligned column.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { agent, type Instant, type Problem } from '../agent'
import type { TodaySummary } from '../../shared/contract/today'
import { Composer, ComposerFrame } from '../components/Composer'
import { daysBefore, fmtCount, fmtMoney, hasAmount, majorOf, partOfDay, type Display } from '../lib/format'
import { display, nowOf } from '../state/display'
import { FIRST_DAY_LISTS, flags, listState, todayListsRead } from '../state/derive'
import { useCtx, useUi } from '../state/store'
import { FIGURE_QUESTIONS, type SampleSet } from '../state/sample-questions'
import { useClearDoneSetup, useSetupHidden, setSetupHidden } from '../state/setup-hidden'
import { lastTodayLayout, saveTodayLayout, type TodayLayout } from '../state/today-layout'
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
import { Button, EmptyState, Icon, IconButton, InhouseMark, LogoTile, MenuItem, SectionHeader } from '../ui'
import { PromptBento, RoutineCard } from '../ui/PromptBento'
import { TAP } from '../ui/fields'
import { ListGate } from '../ui/list-state'
import { isUrgent } from '../ui/severity'
import { gateOf } from './list-gate'
import { prefersReducedMotion } from './chat/reveal'

/** What each of Today's lists holds, for its error. */
const LIST_WORDS = { problems: "today's cards", tools: 'your tools', routines: 'your routines' } as const
const SKELETON_WIDTHS = ['w-39/50', 'w-16/25', 'w-43/50', 'w-7/10', 'w-29/50', 'w-41/50'] // 78, 64, 86, 70, 58 and 82%
const COLUMN = 'mx-auto w-full max-w-today-column'

export function Today() {
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  const scenario = useUi(s => s.scenario)
  const d = display()
  const now = nowOf()
  const f = flags(ctx)
  const me = ctx.data.meta.currentUser.id
  const setupHidden = useSetupHidden(me)
  const admin = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.invite === true)
  // Whoever may connect a tool on Tools (the same answer Tools reads) gets Connect on the store step.
  const connects = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.editTechnical === true)
  const waiting = useWaiting(ctx)

  const findings = todayFindings(ctx)
  const steps = setupSteps(ctx, { now, d, admin })
  // Today stands on three lists: what the check found, the tools and the routines. One that failed shows its own error
  // (never a quiet day or day one), unless there are findings to show anyway.
  const failing = FIRST_DAY_LISTS.find(k => !['ready', 'loading'].includes(listState(ctx.data, k))) ?? null
  const ready = todayListsRead(ctx.data)
  const kind = todayKind(ctx, {
    loading: f.isLoading && findings.length === 0,
    error: failing !== null && findings.length === 0,
    setup: ready && setupOpen(steps),
    findings: findings.length,
  })
  useClearDoneSetup(me, ready && !setupOpen(steps) && setupHidden)
  const summary = ctx.data.todaySummary
  const line = checkLine(ctx, now, d, summary?.asOf ?? null)
  const approvals = approvalsLine(waiting.count, waiting.forYou)
  const head = todayHead(ctx, { kind, cards: findings.length, now, d, setupHidden, partOfDay: partOfDay(now, d), waiting: waiting.count, waitingReady: waiting.ready })

  // The layout is picked once the page knows what it shows, and kept until the next visit (or the demo's next scenario).
  // Until then: the one stored here last time.
  const [held, setHeld] = useState<{ layout: TodayLayout; for: string } | null>(null)
  const [guess] = useState(() => lastTodayLayout() ?? 'centred')
  if (kind !== 'loading' && held?.for !== scenario) setHeld({ layout: kind === 'cards' ? 'docked' : 'centred', for: scenario })
  // What's stored is what the next open will show, so it follows the cards through the visit (the last one set aside: the
  // next open is quiet). A failed read and the phone say nothing about it.
  const nextOpen: TodayLayout | null = phone || kind === 'loading' || kind === 'error' ? null : kind === 'cards' ? 'docked' : 'centred'
  useEffect(() => { if (nextOpen) saveTodayLayout(nextOpen) }, [nextOpen])
  const docked = !phone && (held?.layout ?? guess) === 'docked'

  // The space above a centred group, frozen once it settles (a new card then can't move the composer). Hide setup, a
  // resize or the demo's next scenario centres it again.
  const scroller = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const [frozen, setFrozen] = useState<{ px: number; for: string } | null>(null)
  const settled = !phone && !docked && held !== null && kind !== 'loading'
  const topPx = frozen?.for === scenario ? frozen.px : null
  useLayoutEffect(() => {
    if (!settled || topPx !== null || !top.current) return
    setFrozen({ px: top.current.getBoundingClientRect().height, for: scenario })
  }, [settled, topPx, scenario])
  useEffect(() => {
    const thaw = () => setFrozen(null)
    window.addEventListener('resize', thaw)
    return () => window.removeEventListener('resize', thaw)
  }, [])

  // Hide setup shortens the group, so it centres again: ease it from where it was (not under reduced motion), then put
  // focus on the way back ("Finish setup") or on Hide setup again.
  const before = useRef<number | null>(null)
  const parts = () => [...(scroller.current?.querySelectorAll<HTMLElement>('[data-today-part]') ?? [])]
  const toggleSetup = (hide: boolean) => {
    before.current = parts()[0]?.getBoundingClientRect().top ?? null
    setFrozen(null)
    setSetupHidden(me, hide)
  }
  useLayoutEffect(() => {
    const from = before.current
    // A centred group waits for its new space to be frozen (one more render); a docked or phone page doesn't centre.
    if (from === null || (settled && topPx === null)) return
    before.current = null
    document.querySelector<HTMLElement>(setupHidden ? '[data-finish-setup]' : '[data-hide-setup]')?.focus()
    const all = parts()
    const dy = from - (all[0]?.getBoundingClientRect().top ?? from)
    if (Math.abs(dy) <= 1 || prefersReducedMotion()) return
    for (const el of all) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  }, [setupHidden, topPx, settled])

  return (
    <TodayLayout phone={phone} docked={docked} topPx={topPx} scroller={scroller} top={top}
      head={<>
        <h1 className={HERO}>
          {head.greeting}<span className="block text-muted-foreground">{head.headline}</span>
        </h1>
        {head.sub && <p data-today-sub className="m-0 mt-4 text-sm text-muted-foreground">{head.sub}</p>}
        {kind === 'setup' && setupHidden && <FinishSetup left={stepsLeft(steps)} onShow={() => toggleSetup(false)} />}
        <StatusRow kind={kind} approvals={approvals} line={line} ready={waiting.ready} />
      </>}
      content={<TodayContent kind={kind} failing={failing} findings={findings} steps={steps} connects={connects} setupHidden={setupHidden} onHide={() => toggleSetup(true)} summary={summary} now={now} d={d} />}
      composer={<Composer variant="today" showToolsLabel={!phone} docked={docked} />} />
  )
}

/**
 * Today as it first draws while its lists are read, for the shell's frame on a reload: the same tree in the layout Today
 * will guess, with the greeting's line as a skeleton, the empty composer and the loading cards. No name and no draft:
 * none of the saved session shows until the member is known (state/store-session.ts).
 */
export function TodayFrame() {
  const phone = useUi(s => s.phone)
  const [guess] = useState(() => lastTodayLayout() ?? 'centred')
  const docked = !phone && guess === 'docked'
  return (
    <TodayLayout phone={phone} docked={docked} topPx={null}
      head={<>
        {/* The greeting's one line (its headline is blank while loading): the bar is shorter than the line and sits on
            its baseline, so the line keeps the greeting's height. */}
        <div aria-hidden="true" className={HERO}><Skeleton className="inline-block h-5 w-80 max-w-full animate-none rounded-md bg-fill-hover" /></div>
        <StatusRow kind="loading" approvals={null} line={null} ready={false} />
      </>}
      content={<Loading header={null} />}
      composer={<ComposerFrame variant="today" />} />
  )
}

/** The greeting's type: Today's h1, and its skeleton line in the frame. */
const HERO = 'px-3.5 text-hero leading-hero font-medium tracking-title text-pretty'

/**
 * Today's page: the greeting, the content and the composer. One tree for Today and its frame, so the frame's parts sit
 * where Today's land. `topPx`: the space above a centred group once Today froze it.
 */
function TodayLayout({ phone, docked, topPx, scroller, top, head, content, composer }: {
  phone: boolean; docked: boolean; topPx: number | null; scroller?: RefObject<HTMLDivElement | null>; top?: RefObject<HTMLDivElement | null>
  head: ReactNode; content: ReactNode; composer: ReactNode
}) {
  const box = 'mx-auto box-border w-full max-w-page-wide flex-none px-(--app-pad-x)'
  return (
    // One tree for both layouts, in the docked order (greeting, cards, composer), so Tab and a screen reader follow what's
    // shown there; the composer is never remounted when the layout changes. Docked: the springs fold away and the composer
    // sticks to the foot, with room kept under a focused card (scroll padding). Centred (and the phone): CSS order puts the
    // composer under the greeting, and two springs share the free space around the group while the rest block under it
    // gives way first, so a short group's centre sits near 40% of the window and a tall one starts at the normal top.
    <div ref={scroller} data-today-centred={!phone && !docked ? '' : undefined} data-today-docked={docked ? '' : undefined}
      className={cn('flex flex-col', !phone && 'min-h-0 flex-1 basis-0 overflow-auto', docked && 'scroll-pb-48')}>
      <div ref={top} aria-hidden="true" style={topPx !== null && !docked ? { height: topPx } : undefined}
        className={cn('flex-none', !docked && 'order-1', (phone || docked) ? 'h-today-top' : topPx === null && 'min-h-today-top flex-1 basis-0')} />
      <div data-today-part className={cn(box, !docked && 'order-2')}>
        <div className="flex flex-col items-center text-center">{head}</div>
      </div>
      <div data-today-part className={cn(box, docked ? 'pb-4' : 'order-4', phone && 'pb-14')}>{content}</div>
      {/* The page fades out under the docked composer; toasts stack above it (data-bottom-dock). */}
      <div data-today-part data-bottom-dock={docked ? '' : undefined}
        className={cn('flex-none px-(--app-pad-x)', docked ? 'sticky bottom-0 z-composer mt-auto bg-background pb-5' : 'order-3 mt-6')}>
        {docked && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-full h-6 bg-linear-to-b from-transparent to-background" />}
        <div className={COLUMN}>{composer}</div>
      </div>
      <div aria-hidden="true" className={(phone || docked) ? 'hidden' : 'order-5 flex-1 basis-0'} />
      <div aria-hidden="true" className={(phone || docked) ? 'hidden' : 'order-5 min-h-10 shrink grow-0 basis-today-rest'} />
    </div>
  )
}


/** The Approvals line and the freshness line, one row on desktop. The quiet day's own line says when it was checked. */
function StatusRow({ kind, approvals, line, ready }: { kind: TodayKind; approvals: string | null; line: CheckLine | null; ready: boolean }) {
  const go = useUi(s => s.go)
  const showLine = line !== null && kind !== 'setup' && kind !== 'loading' && kind !== 'error' && (line.amber || kind === 'cards')
  // Until Approvals' lists are read, the row keeps its height, so the line arriving doesn't push the page down. Not on
  // day one, where a line is rare: a reserved row removed after the group froze would pull everything under it up.
  if (!approvals && !showLine) return ready || kind === 'setup' ? null : <div aria-hidden="true" data-today-status="reserved" className="mt-5 h-8.5" />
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
    <div data-check-line="amber" className="inline-flex min-h-9.5 flex-wrap items-center justify-center gap-x-2.5 gap-y-1 rounded-xl bg-warning-tint py-1.5 pr-1.5 pl-3.5 text-sm text-warning-on-tint">
      <Icon name="error" size={18} />
      <span role="status" className="text-left">{line.text}</span>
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

function TodayContent({ kind, failing, findings, steps, connects, setupHidden, onHide, summary, now, d }: {
  kind: TodayKind; failing: typeof FIRST_DAY_LISTS[number] | null; findings: Problem[]; steps: SetupStep[]; connects: boolean; setupHidden: boolean; onHide: () => void; summary: TodaySummary | null
  now: number; d: Display
}) {
  const ctx = useCtx()
  const { ask, newChat } = useUi.getState()
  const samples = todaySamples(ctx, now, d)
  const aside = ctx.data.problems.length - ctx.data.problems.filter(p => !ctx.agent.setAside[p.id]).length

  // The demo's Loading scenario is the morning check itself; in the product the lists are only being read (U-03).
  if (kind === 'loading') {
    const tools = ctx.data.tools
    return <Loading header={ctx.data.status === 'loading'
      ? <SectionHeader icon={<InhouseMark size={16} />} title="Reading your tools" count={`${tools.readDone} of ${tools.connected.length} done`} className="mb-3" />
      : null} />
  }
  if (kind === 'error') {
    const list = failing ?? 'problems'
    return <div className={cn(COLUMN, 'mt-7')}><ListGate {...gateOf(ctx.data, list)} what={LIST_WORDS[list]} /></div>
  }
  // Cards with a list that failed beside them (the tools, say): the cards, and that list's own error with Retry, never a
  // claim made from the unread list.
  if (kind === 'cards') return <>
    {failing && <div className={cn(COLUMN, 'mt-7')}><ListGate {...gateOf(ctx.data, failing)} what={LIST_WORDS[failing]} /></div>}
    <FindingCards findings={findings} />
  </>

  const tryAsking = <TryAsking samples={samples} onAsk={q => { void ask(q) }} onRoutine={t => newChat(t)} />
  if (kind === 'setup') {
    return <>
      {!setupHidden && <div className={cn(COLUMN, 'mt-7')}><Checklist steps={steps} connects={connects} onHide={onHide} /></div>}
      {tryAsking}
    </>
  }
  // The quiet day, or a check that didn't finish: the figures each beside the question that explains them, when the
  // agent has them; else the sample questions. Never an empty figure, a zero or an "unavailable" box.
  return <>
    {aside > 0 && <div className={cn(COLUMN, 'mt-7')}><EmptyState>Every card is set aside for today. Activity lists them, each with Undo.</EmptyState></div>}
    {summary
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

/** The loading cards, under `header` (or a status line a screen reader hears). Today's and its frame's. */
function Loading({ header }: { header: ReactNode }) {
  return (
    <div className={cn(COLUMN, 'mt-7')}>
      {header ?? <p role="status" data-list-loading className="sr-only">Loading</p>}
      <div aria-hidden="true" className="flex flex-col gap-3">
        {SKELETON_WIDTHS.map(w => (
          <div key={w} className="box-border flex min-h-38.75 flex-col gap-2.5 rounded-2xl border border-border bg-card pt-3.5 pr-3.5 pb-3 pl-4.5">
            <Skeleton className="h-2.5 w-18 animate-none rounded-sm" />
            <Skeleton className={`h-3.5 animate-none rounded-sm bg-fill-hover ${w}`} />
            <Skeleton className="h-2.5 w-31/50 animate-none rounded-sm" />
            <div className="flex-1" />
            <Skeleton className="h-4.5 w-21 animate-none rounded-sm bg-fill-hover" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** What the morning check found: one list, urgent first, then newest. Ask Inhouse asks about the finding's own facts. */
function FindingCards({ findings }: { findings: Problem[] }) {
  const phone = useUi(s => s.phone)
  const { openProblem, ask, setAside } = useUi.getState()
  const tap = phone ? TAP : undefined
  const ids = findings.map(p => p.id)
  return (
    <div className={cn(COLUMN, 'flex flex-col', phone ? 'mt-5 gap-4' : 'mt-7 gap-3')}>
      {findings.map(p => {
        const urgent = isUrgent(p.sev)
        const amount = hasAmount(p.cost) ? fmtMoney(p.cost, display()) : null
        const open = () => openProblem(p.id, ids)
        const askAbout = () => void ask(askAboutFinding(p, amount))
        return (
          // The title is the card's one link: its ::after stretches over the card, and the card's other buttons sit above it.
          <article key={p.id} data-finding={p.id} className="today-card relative flex cursor-pointer flex-col rounded-2xl bg-card shadow-card transition focus-within:shadow-float hover:shadow-float" aria-label={p.title}>
            <div className={cn('flex flex-col', phone ? 'flex-1 pt-4 pr-4 pl-5.5' : 'pt-3.5 pr-3.5 pb-3 pl-4.5')}>
              <div className={cn('flex items-center gap-2', phone ? 'min-h-7' : 'min-h-6')}>
                {urgent && <Badge variant="destructive" size={phone ? 'lg' : undefined}>Urgent</Badge>}
                <span className="flex-1 text-sm font-medium text-foreground-3">{p.area}</span>
                {p.logos.length > 0 && (
                  <span className="mr-1 flex flex-none">
                    {p.logos.map(l => <LogoTile key={l} k={l} size="sm" round className="-mr-1.25 last:mr-0" />)}
                  </span>
                )}
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <IconButton icon="more_horiz" label={`More actions for ${p.title}`} tip={false} size={18} variant="ghost" box="icon-sm" className={cn('relative z-raised -my-1.5 -mr-1', tap)} />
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
              {phone ? (
                <>
                  {/* The phone keeps its stacked card: title, sub, then the amount and its note (decision 0031). */}
                  <button type="button" onClick={open}
                    className="mt-3 mr-1.5 block cursor-pointer rounded-xs text-left text-xl leading-snug font-semibold tracking-card after:absolute after:inset-0 after:rounded-2xl">{p.title}</button>
                  <div className="mt-1.5 mr-1.5 text-base text-pretty text-foreground-3">{p.sub}</div>
                  <div className="min-h-3.5 flex-1" />
                  <div className="flex flex-wrap items-baseline gap-x-2 pb-4">
                    {amount && <span className="text-2xl leading-none font-semibold tracking-stat tabular-nums">{amount}</span>}
                    <span className="text-sm text-pretty text-muted-foreground">{p.costNote}</span>
                  </div>
                </>
              ) : (
                <div className="mt-1.5 mr-1.5 flex items-baseline gap-6">
                  <div className="min-w-0 flex-1">
                    <button type="button" onClick={open}
                      className="block cursor-pointer rounded-xs text-left text-lg leading-card font-semibold tracking-card after:absolute after:inset-0 after:rounded-2xl">{p.title}</button>
                    <div className="mt-0.5 text-base text-pretty text-foreground-3">{p.sub}</div>
                  </div>
                  <div className="flex max-w-40 flex-none flex-col items-end text-right">
                    {/* A card with no money at stake (an item the check couldn't put a value on) shows no amount. */}
                    {amount && <span className="text-xl leading-card font-semibold tracking-stat tabular-nums">{amount}</span>}
                    <span className="mt-0.5 text-sm text-pretty text-muted-foreground">{p.costNote}</span>
                  </div>
                </div>
              )}
            </div>
            <div className={cn('flex gap-3 bg-muted', phone ? 'mx-2 mb-2 flex-col rounded-xl p-3.5' : 'mx-1.5 mb-1.5 items-center rounded-lg py-2 pr-2 pl-3')}>
              {/* No text is cut: a suggestion that wraps makes the footer taller. */}
              <div className={cn('flex min-w-0 flex-1 gap-1.5 text-sm text-foreground-3', phone ? 'items-start' : 'items-center')}>
                <Icon name="lightbulb" size={15} weight={400} />
                <span className="min-w-0 flex-1 text-pretty">Suggested: {p.next}</span>
              </div>
              {/* Ink marks the cards that can't wait (the Urgent ones): the rest take the outline button, so the page says where to start. */}
              <Button variant={urgent ? 'primary' : 'outline'} className={cn('relative z-raised', phone && 'self-start', tap)} aria-label={`Ask Inhouse about ${p.title}`} onClick={askAbout}>Ask Inhouse</Button>
            </div>
          </article>
        )
      })}
    </div>
  )
}

/** Day one: connect the store, its first check, and (for an admin) the team. Hide setup tucks it under the greeting. */
export function Checklist({ steps, connects, onHide }: { steps: SetupStep[]; connects: boolean; onHide: () => void }) {
  const ctx = useCtx()
  const { openSettings, openTool } = useUi.getState()
  const current = steps.find(s => s.state !== 'done')?.key
  const storeName = ctx.data.tools.details[STORE]?.name ?? 'Shopify'
  // Whoever may connect tools does it on the store's Tools page; anyone else is told who can.
  const action = (s: SetupStep): ReactNode => {
    if (s.key === 'store' && s.state === 'todo') return connects ? <Button onClick={() => openTool(STORE)}>Connect {storeName}</Button> : null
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
              {s.key === 'store' && s.state === 'todo' && !connects && <span data-setup-note className="mt-0.5 block text-sm text-foreground-2">Ask an admin to connect {storeName}.</span>}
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
            <Icon name={change >= 0 ? 'arrow_upward' : 'arrow_downward'} size={14} /><span className="sr-only">{change >= 0 ? 'Up' : 'Down'}</span>{pct(change)}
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
        actions={<span data-as-of className={cn('text-sm', daysBefore(summary.asOf, now, d) >= 1 ? 'text-warning-text' : 'text-muted-foreground')}>As of {whenText(summary.asOf, now, d)}</span>} />
      <div className="rounded-2xl border border-border bg-card shadow-card">
        {rows.map((r, i) => (
          <div key={r.key} data-figure={r.key} className={cn('flex flex-col items-stretch sm:flex-row', i > 0 && 'border-t border-divider')}>
            <div className="flex flex-none flex-col justify-center py-4.5 pr-4 pl-5 sm:w-59">
              <span className="text-sm text-foreground-3">{r.label}</span>
              <span data-figure-value className="mt-2.5 text-2xl leading-none font-semibold tracking-stat tabular-nums">{r.value}</span>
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
