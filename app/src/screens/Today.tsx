// Today: the greeting, the line to Approvals and the check's freshness, the morning check's findings or the state with
// none, and the composer. Never a draft and never an Approve button: what waits for a yes waits in Approvals.
//
// On a computer (the approved board, Final): the header (date, greeting, status row, and on the right what the state
// puts there), the middle (the ring of finding cards and its dock, or a scene), and the composer docked at the foot in
// every state. The composer is the same element whatever the middle shows, so a card set aside or a list arriving never
// remounts it or drops its focus. While it's open the middle makes room (it lifts and shrinks a little).
//
// The phone keeps its stacked layout (decision 0031, phone frozen): greeting, composer, then the findings as a list.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { agent, demo, type Problem } from '../agent'
import { Composer } from '../components/Composer'
import { fmtLongDay, fmtMoney, hasAmount, partOfDay } from '../lib/format'
import { display, nowOf } from '../state/display'
import { FIRST_DAY_LISTS, flags, listState, todayListsRead } from '../state/derive'
import { logFailure } from '../state/store-helpers'
import { useCtx, useUi } from '../state/store'
import { useClearDoneSetup, useSetupHidden, setSetupHidden } from '../state/setup-hidden'
import {
  approvalsLine, askAboutFinding, BAND_ORDER, bandOfCard, checkLine, checkStatus, findingFacts, findingQuestion, HANDLED_WORD, handledToday, MORNING_CHECK, sceneOf, setupOpen, setupSteps, skippedNotice, stepsLeft,
  todayCards, todayFindings, todayHead, todayKind, type CheckLine, type HandledReason, type TodayKind,
} from '../state/today'
import { useWaiting } from '../shell/asks-count'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { escapeClosesMenuOnly } from '../ui/dialogs'
import { Button, Icon, IconButton, LogoTile, MenuItem } from '../ui'
import { TAP } from '../ui/fields'
import { ListGate } from '../ui/list-state'
import { isUrgent } from '../ui/severity'
import { gateOf } from './list-gate'
import { prefersReducedMotion } from './chat/reveal'
import { COLUMN, FinishSetup, NoCardsContent } from './today/NoCards'
import { LIST_WORDS } from './today/lists'
import { stakeNote, stakeOf } from './today/ring'
import { useRing } from './today/ring-state'
import { BAND_LOOK } from './today/bands'
import { CardsSide, TodayHeader, type BandDotsRow, type HeaderStatus } from './today/TodayHeader'
import { SENT_HINT, TodayRing, type DockAction } from './today/TodayRing'
import { TodayScene, TodaySceneSide, type SceneProps } from './today/TodayScenes'
import { sceneHead } from './today/scene-head'

export function Today() {
  const phone = useUi(s => s.phone)
  return phone ? <PhoneToday /> : <DeskToday />
}

/** What Today shows, worked out the same on a computer and a phone. */
function useTodayView() {
  const ctx = useCtx()
  const d = display()
  const now = nowOf()
  const f = flags(ctx)
  const me = ctx.data.meta.currentUser.id
  const setupHidden = useSetupHidden(me)
  const admin = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.invite === true)
  // Whoever may connect a tool on Tools (the same answer Tools reads) gets Connect on the store step.
  const connects = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.editTechnical === true)
  const waiting = useWaiting(ctx)
  const cards = todayCards(ctx)
  const findings = cards.live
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
  return { ctx, d, now, me, setupHidden, connects, waiting, cards, findings, steps, failing, kind, summary, line, approvals, head }
}

/** A status card's fix: run the check again, open the routine, or open Tools. */
function runFix(fix: NonNullable<CheckLine['fix']>) {
  const { go, showToast } = useUi.getState()
  // Shown once the run is taken; a refused run has the agent's own notice instead (as Routines' Run now).
  // Today reads again at once, so the running check shows.
  if (fix.kind === 'run') {
    agent.runRoutine(MORNING_CHECK).then(() => {
      void agent.refresh('problems')
      showToast('The morning check is running now', { icon: 'play_arrow', ms: 4000 })
    }, () => {})
  }
  else go(fix.kind === 'tools' ? 'apps' : 'routines')
}

// ---------- on a computer ----------

/** How often Today reads again while a check runs, so its sources move on their own. */
const CHECK_POLL_MS = 4000

/**
 * While a check runs (`progress` isn't null), Today reads its list again every few seconds while the tab is shown, until
 * the check ends or the page goes. The demo has nothing to read.
 */
function usePollWhileChecking(checking: boolean) {
  useEffect(() => {
    if (!checking || demo) return
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void agent.refresh('problems')
    }, CHECK_POLL_MS)
    return () => window.clearInterval(id)
  }, [checking])
}

function DeskToday() {
  const v = useTodayView()
  const { ctx, d, now, kind, cards } = v
  usePollWhileChecking(ctx.data.todayScene.progress !== null)
  const ring = useRing(cards.live.map(p => p.id))
  // The composer is open: the middle makes room.
  const [composing, setComposing] = useState(false)
  // The card attached to the composer by its Ask Inhouse: its short question fills the field for the person to edit and
  // send, and its facts go with it as the question's quote.
  const [about, setAbout] = useState<{ id: string; title: string; quote: string } | null>(null)
  // The last card set aside from the dock, for its Undo; and whether a question just went from the ring, held to the cards
  // it went from, so the ring coming back from a scene or with other cards counts its cards again.
  const [last, setLast] = useState<{ id: string; kind: HandledReason; title: string } | null>(null)
  const liveKey = cards.live.map(p => p.id).join(' ')
  const [sentFor, setSentFor] = useState<string | null>(null)
  const sent = sentFor === liveKey
  const { setComposerText } = useUi.getState()
  // Hide setup and Finish setup: focus goes to the way back (Finish setup), or to Hide setup again.
  // The page redraws at once (flushSync), so the button to focus is already there.
  const toggleSetup = (hide: boolean) => {
    flushSync(() => setSetupHidden(v.me, hide))
    document.querySelector<HTMLElement>(hide ? '[data-finish-setup]' : '[data-hide-setup]')?.focus()
  }

  const ask = (p: Problem) => {
    if (about?.id === p.id) {
      setAbout(null)
      setComposerText('')
      return
    }
    setAbout({ id: p.id, title: p.title, quote: findingFacts(p, hasAmount(p.cost) ? fmtMoney(p.cost, d, { cents: 'always' }) : null) })
    setComposerText(findingQuestion(p), { focus: true })
  }
  const act = (kind: DockAction) => {
    const p = cards.live[ring.front]
    if (!p || ring.remove() === null) return
    // A refused write puts the card back in the ring; its "Done: ... Undo" line goes with it.
    agent.setAside(p.id, kind).catch(e => {
      logFailure('could not set the problem aside')(e)
      setLast(cur => (cur?.id === p.id ? null : cur))
    })
    setLast({ id: p.id, kind, title: p.title })
    setSentFor(null)
    if (about?.id === p.id) { setAbout(null); setComposerText('') }
  }
  // A card that is live again (brought back elsewhere, or a reset) has nothing to undo.
  const undoable = last && !cards.live.some(c => c.id === last.id) ? last : null
  const undo = () => {
    if (!undoable) return
    agent.setAside(undoable.id, null).catch(logFailure('could not bring the problem back'))
    ring.bringBack(undoable.id)
    setLast(null)
  }

  const composer = (
    // A send starts its chat in the background: Today stays, and the line under the ring says where the answer goes.
    <Composer variant="today" showToolsLabel docked flex={{
      about: about?.title ?? null,
      quote: about?.quote ?? null,
      onClearAbout: () => setAbout(null),
      onOpen: setComposing,
      // The ring's line says it; a scene has no such line, so a toast does.
      onSend: () => {
        if (kind !== 'cards') { useUi.getState().showToast(SENT_HINT, { icon: 'check', ms: 4000 }); return }
        setSentFor(liveKey)
        setLast(null)
      },
      stay: true,
    }} />
  )

  // With cards: the money, the progress and the band dots; a scene puts its own there.
  const scene: SceneProps | null = kind === 'cards' ? null : {
    kind, failing: v.failing, steps: v.steps, connects: v.connects, setupHidden: v.setupHidden, summary: v.summary, now, d,
    onHideSetup: () => toggleSetup(true), onShowSetup: () => toggleSetup(false),
    onCompose: q => setComposerText(q, { focus: true }),
  }
  let status: HeaderStatus | null
  let side: ReactNode
  let headline = v.head.headline
  if (scene) {
    const name = sceneOf({ kind: scene.kind, cause: checkStatus(ctx)?.cause ?? null, checking: ctx.data.todayScene.progress !== null, handled: handledToday(ctx, now, d).length })
    const head = name && sceneHead(ctx, { scene: name, head: v.head, line: v.line, now, d })
    status = head ? head.status : null
    if (head) headline = head.headline
    side = <TodaySceneSide {...scene} />
  } else {
    const skipped = skippedNotice(ctx, d)
    const notice = skipped ?? (v.line?.amber ? { text: v.line.text, fix: v.line.fix } : null)
    status = notice
      ? { kind: 'notice', text: notice.text, fix: notice.fix ? { label: notice.fix.label, onClick: () => runFix(notice.fix!) } : null }
      : v.line ? { kind: 'line', text: v.line.text, tone: 'brand' } : null
    const stake = stakeOf(cards.live.map(p => p.cost))
    const frontId = ring.frontId
    const handled = new Map(cards.handled.map(h => [h.item.id, h.reason]))
    const all = [...cards.live, ...cards.handled.map(h => h.item)]
    const bands: BandDotsRow[] = BAND_ORDER.flatMap(b => {
      const inBand = all.filter(p => bandOfCard(p) === b)
      if (!inBand.length) return []
      return [{
        label: BAND_LOOK[b].label, text: BAND_LOOK[b].text,
        dots: inBand.map(p => {
          const why = handled.get(p.id)
          return { id: p.id, label: why ? `${p.title}, ${HANDLED_WORD[why].toLowerCase()}` : p.title, state: why ? 'handled' : p.id === frontId ? 'front' : 'live', onPick: () => ring.goTo(p.id) } as const
        }),
      }]
    })
    side = <CardsSide stake={stake.total ? fmtMoney(stake.total, d, { cents: 'always' }) : 'Not priced'} note={stakeNote(stake)} done={cards.handled.length} total={all.length} bands={bands} />
  }

  return (
    // The middle scrolls on its own when a state is taller than the room it has, so the composer never leaves the foot.
    <div data-today-frame className="flex min-h-0 flex-1 basis-0 flex-col overflow-hidden leading-today">
      <TodayHeader date={fmtLongDay(now, d)} greeting={v.head.greeting} headline={headline} status={status} approvals={v.approvals} right={side} />
      <div data-today-middle className="relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pb-1">
        <div className="my-auto w-full">
          {kind === 'cards' && v.failing && <div className={cn(COLUMN, 'mb-3')}><ListGate {...gateOf(ctx.data, v.failing)} what={LIST_WORDS[v.failing]} /></div>}
          {scene ? (
            <div className={cn('origin-top today-lift', composing && '-translate-y-3 scale-96')}><TodayScene {...scene} /></div>
          ) : (
            <TodayRing ring={ring} cards={cards.live} composing={composing} picked={about?.id ?? null} onAsk={ask} onAct={act}
              last={undoable && `${HANDLED_WORD[undoable.kind]}: ${undoable.title}.`} onUndo={undo} sent={sent} />
          )}
        </div>
      </div>
      {/* Toasts stack above the composer (data-bottom-dock). */}
      <div data-bottom-dock className="relative flex-none px-8 pt-0.5 pb-5.5">
        <div className={COLUMN}>{composer}</div>
      </div>
    </div>
  )
}

// ---------- on a phone (frozen) ----------

/**
 * The phone's Today: the greeting and its status row, the composer under it, then the findings as a list or the no-card
 * content. The parts keep the docked order in the page (greeting, cards, composer), so Tab and a screen reader follow
 * it; CSS order shows the composer under the greeting.
 */
function PhoneToday() {
  const v = useTodayView()
  const { ctx, kind } = v
  // Hide setup shortens the page: ease the parts from where they were (not under reduced motion), then put focus on the
  // way back ("Finish setup") or on Hide setup again.
  const scroller = useRef<HTMLDivElement>(null)
  const before = useRef<number | null>(null)
  const parts = () => [...(scroller.current?.querySelectorAll<HTMLElement>('[data-today-part]') ?? [])]
  const toggleSetup = (hide: boolean) => {
    before.current = parts()[0]?.getBoundingClientRect().top ?? null
    setSetupHidden(v.me, hide)
  }
  useLayoutEffect(() => {
    const from = before.current
    if (from === null) return
    before.current = null
    document.querySelector<HTMLElement>(v.setupHidden ? '[data-finish-setup]' : '[data-hide-setup]')?.focus()
    const all = parts()
    const dy = from - (all[0]?.getBoundingClientRect().top ?? from)
    if (Math.abs(dy) <= 1 || prefersReducedMotion()) return
    for (const el of all) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  }, [v.setupHidden])

  const box = 'mx-auto box-border w-full max-w-page-wide flex-none px-(--app-pad-x)'
  return (
    <div ref={scroller} className="flex flex-col">
      <div aria-hidden="true" className="order-1 h-today-top flex-none" />
      <div data-today-part className={cn(box, 'order-2')}>
        <div className="flex flex-col items-center text-center">
          <h1 className="px-3.5 text-hero leading-hero font-medium tracking-title text-pretty">
            {v.head.greeting}<span className="block text-muted-foreground">{v.head.headline}</span>
          </h1>
          {v.head.sub && <p data-today-sub className="m-0 mt-4 text-sm text-muted-foreground">{v.head.sub}</p>}
          {kind === 'setup' && v.setupHidden && <FinishSetup left={stepsLeft(v.steps)} onShow={() => toggleSetup(false)} />}
          <StatusRow kind={kind} approvals={v.approvals} line={v.line} ready={v.waiting.ready} />
        </div>
      </div>
      <div data-today-part className={cn(box, 'order-4 pb-14')}>
        {kind === 'cards' ? <>
          {/* Cards with a list that failed beside them (the tools, say): that list's own error with Retry, never a claim made from the unread list. */}
          {v.failing && <div className={cn(COLUMN, 'mt-7')}><ListGate {...gateOf(ctx.data, v.failing)} what={LIST_WORDS[v.failing]} /></div>}
          <FindingCards findings={todayFindings(ctx)} />
        </> : (
          <NoCardsContent kind={kind} failing={v.failing} steps={v.steps} connects={v.connects} setupHidden={v.setupHidden} onHide={() => toggleSetup(true)} summary={v.summary} now={v.now} d={v.d} />
        )}
      </div>
      <div data-today-part className="order-3 mt-6 flex-none px-(--app-pad-x)">
        <div className={COLUMN}><Composer variant="today" showToolsLabel={false} /></div>
      </div>
    </div>
  )
}

/** The Approvals line and the freshness line. The quiet day's own line says when it was checked. */
function StatusRow({ kind, approvals, line, ready }: { kind: TodayKind; approvals: string | null; line: CheckLine | null; ready: boolean }) {
  const go = useUi(s => s.go)
  const showLine = line !== null && kind !== 'setup' && kind !== 'loading' && kind !== 'error' && (line.amber || kind === 'cards')
  // Until Approvals' lists are read, the row keeps its height, so the line arriving doesn't push the page down. Not on
  // day one, where a line is rare.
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
  const fix = line.fix
  return (
    <div data-check-line="amber" className="inline-flex min-h-9.5 flex-wrap items-center justify-center gap-x-2.5 gap-y-1 rounded-xl bg-warning-tint py-1.5 pr-1.5 pl-3.5 text-sm text-warning-on-tint">
      <Icon name="error" size={18} />
      <span role="status" className="text-left">{line.text}</span>
      {fix && (
        <Button variant="surface" size="sm" onClick={() => runFix(fix)}>
          {fix.kind === 'run' && <Icon name="refresh" size={15} />}{fix.label}
        </Button>
      )}
    </div>
  )
}

/**
 * The phone's findings: one list, urgent first, then newest (decision 0031). Ask Inhouse sends a question about the
 * finding's own facts at once; the "···" menu holds Snooze until tomorrow and Not a problem.
 */
function FindingCards({ findings }: { findings: Problem[] }) {
  const { openProblem, ask, setAside } = useUi.getState()
  const ids = findings.map(p => p.id)
  return (
    <div className={cn(COLUMN, 'mt-5 flex flex-col gap-4')}>
      {findings.map(p => {
        const urgent = isUrgent(p.sev)
        const amount = hasAmount(p.cost) ? fmtMoney(p.cost, display()) : null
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
                    <IconButton icon="more_horiz" label={`More actions for ${p.title}`} tip={false} size={18} variant="ghost" box="icon-sm" className={cn('relative z-raised -my-1.5 -mr-1', TAP)} />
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
              <button type="button" onClick={() => openProblem(p.id, ids)}
                className="mt-3 mr-1.5 block cursor-pointer rounded-xs text-left text-xl leading-snug font-semibold tracking-card after:absolute after:inset-0 after:rounded-2xl">{p.title}</button>
              <div className="mt-1.5 mr-1.5 text-base text-pretty text-foreground-3">{p.sub}</div>
              <div className="min-h-3.5 flex-1" />
              <div className="flex flex-wrap items-baseline gap-x-2 pb-4">
                {amount && <span className="text-2xl leading-none font-semibold tracking-stat tabular-nums">{amount}</span>}
                <span className="text-sm text-pretty text-muted-foreground">{p.costNote}</span>
              </div>
            </div>
            <div className="mx-2 mb-2 flex flex-col gap-3 rounded-xl bg-muted p-3.5">
              {/* No text is cut: a suggestion that wraps makes the footer taller. */}
              <div className="flex min-w-0 flex-1 items-start gap-1.5 text-sm text-foreground-3">
                <Icon name="lightbulb" size={15} weight={400} />
                <span className="min-w-0 flex-1 text-pretty">Suggested: {p.next}</span>
              </div>
              {/* Ink marks the cards that can't wait (the Urgent ones): the rest take the outline button, so the page says where to start. */}
              <Button variant={urgent ? 'primary' : 'outline'} className={cn('relative z-raised self-start', TAP)} aria-label={`Ask Inhouse about ${p.title}`}
                onClick={() => void ask(askAboutFinding(p, amount))}>Ask Inhouse</Button>
            </div>
          </article>
        )
      })}
    </div>
  )
}
