// Today: the greeting, the line to Approvals and the check's freshness, the morning check's findings or the state with
// none, and the composer. Never a draft and never an Approve button: what waits for a yes waits in Approvals.
//
// On a computer (the approved board, Final): the header (date, greeting, status row, and on the right what the state
// puts there), the middle (the switch between To do and Handled today over the ring of cards and its dock, the list of the
// day's handled cards once none is left, or a scene), and the composer docked at the foot in every state. The composer is the same element whatever the middle shows, so a card set aside or a list arriving never
// remounts it or drops its focus. While it's open the middle makes room (it lifts and shrinks a little).
//
// The phone keeps its stacked layout (decision 0031, phone frozen): greeting, composer, then the findings as a list.
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { agent, demo, type Instant, type Problem } from '../agent'
import { Composer } from '../components/Composer'
import { fmtLongDay, fmtMoney, hasAmount, partOfDay } from '../lib/format'
import { display, nowOf } from '../state/display'
import { FIRST_DAY_LISTS, flags, listState, todayListsRead } from '../state/derive'
import { useCtx, useUi } from '../state/store'
import { logFailure } from '../state/store-helpers'
import { useClearDoneSetup, useSetupHidden, setSetupHidden } from '../state/setup-hidden'
import {
  approvalsLine, askAboutFinding, BAND_ORDER, bandOfCard, checkLine, checkStatus, findingFacts, findingQuestion, nextCheckName, nextText, sceneOf, setupOpen, setupSteps, stepsLeft,
  todayFindings, todayHead, todayKind, type CheckLine, type TodayKind,
} from '../state/today'
import { checkDots, checkedLine, checkingLine, checkTimes, clearButSkipped, dayCards, STATE_WORD, toolNotices, toolRowsSayIt, type HandledCard } from '../state/today-day'
import { cardClicks, leaveList, rulesGone, setCardAside, takeRuleBack, undoable, useTodayVisit } from '../state/today-visit'
import type { AttachedCard } from '../state/store-types'
import { mac } from '../shell/nav'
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
import { headerStake } from './today/ring'
import { useRing } from './today/ring-state'
import { useTodayFit } from './today/fit'
import { BAND_LOOK } from './today/bands'
import { bringBackWithRule } from './today/bring-back'
import { CardsSide, TodayHeader, type BandDotsRow, type HeaderStatus } from './today/TodayHeader'
import { CardDock, HandledDock, TodayRing } from './today/TodayRing'
import type { DockAction } from './today/dock'
import type { WhyAnswer } from './today/NotAProblem'
import { TodaySwitch } from './today/TodaySwitch'
import { tabId, VIEW_PANEL, type TodayView } from './today/view'
import { TodayHandledList, TodayScene, TodaySceneSide, type SceneProps } from './today/TodayScenes'
import { runFix } from './today/fix'
import { LastWeekLine } from './today/LastWeekLine'
import { useLastWeek } from './today/last-week'
import { sceneHead } from './today/scene-head'

const LeftOut = lazy(() => import('./today/LeftOut').then(m => ({ default: m.LeftOut })))
const WhyWindow = lazy(() => import('./today/NotAProblem').then(m => ({ default: m.WhyWindow })))
const WhySide = lazy(() => import('./today/NotAProblem').then(m => ({ default: m.WhySide })))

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
  const back = useTodayVisit(s => s.back)
  const asked = useTodayVisit(s => s.asked)
  const waiting = useWaiting(ctx)
  const cards = dayCards(ctx, now, d, back, asked)
  const findings = cards.live
  const steps = setupSteps(ctx, { admin })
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
  const line = checkLine(ctx, now, d)
  const approvals = approvalsLine(waiting.count, waiting.forYou)
  const head = todayHead(ctx, { kind, cards: findings.length, now, d, setupHidden, partOfDay: partOfDay(now, d), waiting: waiting.count, waitingReady: waiting.ready })
  // What the team's rules left out of the shown check: on Today whatever else it shows.
  const { leftOut = [] } = ctx.data.todayScene
  const left = leftOut.length > 0 ? <Suspense fallback={null}><LeftOut all={leftOut} /></Suspense> : null
  const week = useLastWeek(ready && kind !== 'setup', me, now, d)
  return { ctx, d, now, me, week, admin, setupHidden, connects, waiting, cards, findings, steps, failing, kind, summary, line, approvals, head, left }
}

// ---------- on a computer ----------

/** How often Today reads again while a check runs, so its sources move on their own. */
const CHECK_POLL_MS = 4000
/** The same while the agent works on a fix: its cards tell Today by themselves, but one that stops without any tells nobody. */
const FIX_POLL_MS = 10_000

/**
 * While a check runs (`progress` isn't null) or the agent works on a fix, Today reads its list again every few seconds while
 * the tab is shown, until that ends or the page goes. Null: nothing to wait for. The demo has nothing to read.
 */
function useProblemsPoll(everyMs: number | null) {
  useEffect(() => {
    if (everyMs === null || demo) return
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void agent.refresh('problems')
    }, everyMs)
    return () => window.clearInterval(id)
  }, [everyMs])
}

/** How soon after a check is due Today looks for it, how often, and how many times. */
const DUE_WAIT_MS = 15_000
const DUE_POLL_MS = 30_000
const DUE_TRIES = 20

/**
 * A page left open past the next check's time reads again until that check shows (as running, or as the new last one),
 * so the cards never stay those of the check before. It gives up after a while: a check that never starts has its own
 * status card, which the next ordinary read brings.
 */
function useReadWhenDue(next: Instant | null) {
  const due = next?.ms ?? null
  useEffect(() => {
    if (due === null || demo) return
    let tries = 0
    let id = window.setTimeout(function look() {
      if (document.visibilityState === 'visible') void agent.refresh('problems')
      tries += 1
      if (tries < DUE_TRIES) id = window.setTimeout(look, DUE_POLL_MS)
    }, Math.max(0, due - Date.now()) + DUE_WAIT_MS)
    return () => window.clearTimeout(id)
  }, [due])
}

/** A key pressed while typing, or in a dialog, isn't the page's. */
const busyKey = (e: globalThis.KeyboardEvent) => e.defaultPrevented
  || (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input, textarea, select') !== null))
  || document.querySelector('[role="dialog"], [role="alertdialog"]') !== null

/** "done", "back tomorrow", "asked Inhouse": a card's state inside a sentence. */
const stateInLine = (h: HandledCard) => STATE_WORD[h.state].charAt(0).toLowerCase() + STATE_WORD[h.state].slice(1)

/** Attaches a card to Today's composer, or takes it off; kept in the store beside the draft so a reload restores both. */
const setAbout = (about: AttachedCard | null) => useUi.getState().patch({ todayAbout: about })
/** A card's chip words and the facts its send quotes. */
const attached = (p: Problem, d: ReturnType<typeof display>) => ({ id: p.id, title: p.title, quote: findingFacts(p, hasAmount(p.cost) ? fmtMoney(p.cost, d, { cents: 'always' }) : null) })

function DeskToday() {
  const v = useTodayView()
  const { ctx, d, now, kind, cards } = v
  const { live, handled } = cards
  const progress = ctx.data.todayScene.progress
  const times = checkTimes(ctx)
  const fixing = Object.values(ctx.data.todayFixes.open).some(f => f.state === 'working')
  useProblemsPoll(progress !== null ? CHECK_POLL_MS : fixing ? FIX_POLL_MS : null)
  useReadWhenDue(progress === null ? times.next : null)
  const acts = useTodayVisit(s => s.acts)
  const back = useTodayVisit(s => s.back)
  const staying = useTodayVisit(s => s.stay)
  const rules = useTodayVisit(s => s.rules)
  const todoRing = useRing(live.map(p => p.id))
  const handledRing = useRing(handled.map(h => h.item.id))
  const [picked, setView] = useState<TodayView>('todo')
  // With nothing handled there is only To do.
  if (picked === 'handled' && handled.length === 0) setView('todo')
  const view: TodayView = handled.length === 0 ? 'todo' : picked
  // The card an Undo just brought back.
  const [flash, setFlash] = useState<string | null>(null)
  // The card whose back asks why it isn't a problem, in place of how it was found.
  const [why, setWhy] = useState<string | null>(null)
  // The composer is open: the middle makes room.
  const [composerOpen, setComposerOpen] = useState(false)
  const composing = useHeldWhilePressed(composerOpen)
  // The first view under the switch is in. A list or scene loads on demand, and a switch drawn ahead of it would jump.
  const [drawn, setDrawn] = useState(false)
  const onDrawn = useCallback(() => setDrawn(true), [])
  // The card attached to the composer by its Ask Inhouse lives beside Today's draft, so leaving Today, coming back or
  // reloading keeps its chip, question and facts.
  const about = useUi(s => s.todayAbout)
  const { setComposerText } = useUi.getState()
  // A card that is no longer to do (handled elsewhere, or gone) leaves the composer: its auto-filled question goes
  // with it while unedited, while words the person changed stay as an ordinary draft.
  const aboutLive = about === null || live.some(p => p.id === about.id)
  // A card restored from the product's saved session kept no title or facts: they come back from the live card.
  const restored = about !== null && about.title === '' ? live.find(p => p.id === about.id) : undefined
  useEffect(() => {
    if (about && restored) setAbout({ ...attached(restored, d), task: about.task, question: about.question })
  }, [about, restored, d])
  // A restored card dropped while Today couldn't load, to attach again once it does.
  const dropped = useRef<AttachedCard | null>(null)
  useEffect(() => {
    if (kind === 'loading') return
    // Today couldn't load: a card restored without its words can't get them back, so its question stays as a plain draft.
    if (kind === 'error') {
      if (about?.title === '') { dropped.current = about; setAbout(null) }
      return
    }
    const kept = dropped.current
    dropped.current = null
    // Only while the question is as it was: one sent or rewritten since is no longer about the card.
    if (kept && !about && useUi.getState().todayDraft === kept.question) { setAbout(kept); return }
    if (!about || aboutLive) return
    setAbout(null)
    if (useUi.getState().todayDraft === about.question) setComposerText('')
  }, [about, aboutLive, kind, setComposerText])
  // Hide setup and Finish setup: focus goes to the way back (Finish setup), or to Hide setup again.
  // The page redraws at once (flushSync), so the button to focus is already there.
  const toggleSetup = (hide: boolean) => {
    flushSync(() => setSetupHidden(v.me, hide))
    document.querySelector<HTMLElement>(hide ? '[data-finish-setup]' : '[data-hide-setup]')?.focus()
  }

  const sceneName = sceneOf({ kind, cause: checkStatus(ctx)?.cause ?? null, checking: progress !== null, handled: handled.length, skippedOnly: clearButSkipped(ctx) })
  // Undoing from the day's list keeps it until "Show it", unless a card that wasn't brought back is to do (a new find).
  const list = view === 'todo' && (sceneName === 'handled' || (staying && live.length > 0 && live.every(p => back[p.id] !== undefined)))
  const shown = view === 'handled' ? 'handled' : list ? 'list' : kind === 'cards' ? 'todo' : 'scene'

  // The button just pressed can leave with its card: focus then stays on the cards, never lost to the top of the page.
  const panel = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  useEffect(() => {
    if (!pressed.current) return
    pressed.current = false
    if (document.activeElement === null || document.activeElement === document.body) panel.current?.focus({ preventScroll: true })
  }, [shown, live.length, handled.length])

  const show = (next: TodayView) => { setView(next); setFlash(null) }
  const ask = (p: Problem) => {
    if (about?.id === p.id) {
      setAbout(null)
      setComposerText('')
      return
    }
    const question = findingQuestion(p)
    setAbout({ ...attached(p, d), task: useUi.getState().chatId, question })
    setComposerText(question, { focus: true })
  }
  // The card left the composer: sent, or taken off. Only a send marks it asked (with the task it just opened); taking
  // the chip off only drops it, even if another task was visited since attaching it.
  const leftComposer = (sent: boolean) => {
    setAbout(null)
    if (!sent) return
    const { chatId } = useUi.getState()
    if (about && chatId !== null && chatId !== about.task && live.some(p => p.id === about.id)) setCardAside(about.id, 'asked', { asked: { chatId, by: v.me } })
  }
  const asking = why !== null && why === todoRing.frontId && todoRing.flipped
  const act = (how: DockAction, answer?: WhyAnswer) => {
    const p = live[todoRing.front]
    if (!p) return
    // Not a problem asks why first, and turns the card back when it's pressed again. A card no rule can be made from goes at once.
    if (how === 'dismissed' && answer === undefined && p.leaveOut) {
      setWhy(p.id)
      if (asking || !todoRing.flipped) todoRing.flip()
      return
    }
    if (todoRing.remove() === null) return
    pressed.current = true
    setFlash(null)
    setCardAside(p.id, how, answer)
    if (about?.id === p.id) {
      setAbout(null)
      if (useUi.getState().todayDraft === about.question) setComposerText('')
    }
  }
  // A rule can save slowly, and by then the person may have handled the card or turned to another: the answer goes to
  // the page as it is now, and only while its card is still the one in front and unhandled. Else its rule goes again.
  const latest = useRef<{ frontId: string | null; act: typeof act } | null>(null)
  useLayoutEffect(() => {
    latest.current = { frontId: todoRing.frontId, act }
    return () => { latest.current = null }
  })
  const holdAnswer = (id: string) => () => {
    const clicks = cardClicks(id)
    return (answer: WhyAnswer) => {
      const page = latest.current
      if (page?.frontId === id && cardClicks(id) === clicks) return page.act('dismissed', answer)
      if (!answer.rule?.added) return
      void takeRuleBack(answer.rule.id, e => {
        logFailure('could not take the rule back')(e)
        useUi.getState().showToast("The rule was saved after you moved on, and couldn't be removed. You can remove it from the check's rules.", { icon: 'error', tier: 'error' })
      })
    }
  }
  const undos = undoable(acts, handled)
  const undo = () => {
    const [latest] = undos
    if (!latest) return
    pressed.current = true
    bringBackWithRule(latest, list)
    todoRing.bringBack(latest.item.id)
    setFlash(latest.item.id)
  }
  const bringBack = () => {
    const card = handled[handledRing.front]
    if (!card || handledRing.remove() === null) return
    pressed.current = true
    bringBackWithRule(card, false)
    todoRing.bringBack(card.item.id)
    setFlash(null)
  }
  // Undo from the keyboard, wherever focus is on the page. The listener reads the newest `undo` through a ref.
  const undoNow = useRef(undo)
  useEffect(() => { undoNow.current = undo })
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(mac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || busyKey(e)) return
      e.preventDefault()
      undoNow.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const composer = (
    // A send opens the task it starts, as New Task's does.
    <Composer variant="today" showToolsLabel docked flex={{
      about: about?.title ?? null,
      quote: about?.quote ?? null,
      onClearAbout: leftComposer,
      onOpen: setComposerOpen,
    }} />
  )

  // With cards: the money, the progress and the band dots; a scene puts its own there.
  const scene: SceneProps | null = kind === 'cards' || sceneName === null ? null : {
    kind, scene: sceneName, failing: v.failing, steps: v.steps, connects: v.connects, admin: v.admin, setupHidden: v.setupHidden, summary: v.summary, now, d,
    onHideSetup: () => toggleSetup(true), onShowSetup: () => toggleSetup(false),
    onCompose: q => setComposerText(q, { focus: true }),
  }
  const tools = toolNotices(ctx, d, v.admin)
  // The clear day says it in its own card, and a stopped or running check in its rows.
  const notices = shown === 'todo' || shown === 'list' || (shown === 'handled' && (kind === 'cards' || sceneName === 'handled')) ? tools : []
  const checked = checkedLine(ctx, now, d)
  const running = checkingLine(ctx, d)
  const dots = checkDots(ctx, now, d)
  let status: HeaderStatus | null
  let { headline } = v.head
  if (scene) {
    const head = sceneHead(ctx, { scene: scene.scene, head: v.head, now, d, admin: v.admin })
    ;({ status, headline } = head)
  } else {
    // A running check replaces an earlier check's line while cards stay open, matching the Checking scene.
    status = running
      ? { kind: 'line', text: running, tone: 'brand', checks: dots }
      : v.line?.amber && !(notices.length > 0 && toolRowsSayIt(ctx))
        ? { kind: 'notice', text: v.line.text, fix: v.line.fix ? { label: v.line.fix.label, onClick: () => runFix(v.line!.fix!) } : null }
        : checked ? { kind: 'line', text: checked, tone: 'brand', checks: dots } : null
  }
  let side: ReactNode
  if (scene && shown === 'scene') side = <TodaySceneSide {...scene} />
  else {
    const stake = headerStake(live, handled.map(h => h.item))
    const how = new Map(handled.map(h => [h.item.id, h]))
    const all = [...live, ...handled.map(h => h.item)]
    const bands: BandDotsRow[] = BAND_ORDER.flatMap(b => {
      const inBand = all.filter(p => bandOfCard(p) === b)
      if (!inBand.length) return []
      return [{
        label: BAND_LOOK[b].label, text: BAND_LOOK[b].text,
        dots: inBand.map(p => {
          const h = how.get(p.id)
          return h
            ? { id: p.id, label: `${p.title}, ${stateInLine(h)}. Open Handled today`, state: 'handled', onPick: () => { show('handled'); handledRing.goTo(p.id) } } as const
            : { id: p.id, label: p.title, state: shown === 'todo' && p.id === todoRing.frontId ? 'front' : 'live', onPick: () => { show('todo'); leaveList(); todoRing.goTo(p.id) } } as const
        }),
      }]
    })
    side = <CardsSide stake={stake && { total: fmtMoney(stake.total, d, { cents: 'always' }), note: stake.note }} done={handled.length} total={all.length} bands={bands} />
  }

  const front = live[todoRing.front]
  const whyAbout = front && why === front.id ? front.leaveOut : null
  const { open, can } = ctx.data.todayFixes
  // The front card's button starts the agent on a change: the line under it says who decides.
  const offers = front !== undefined && !Object.hasOwn(open, front.id) && can[front.id]?.mode === 'agent'
  const frontHandled = handled[handledRing.front]
  const switchShown = shown !== 'scene' || (handled.length > 0 && sceneName !== 'error' && sceneName !== 'loading' && sceneName !== 'first')
  // Lists and scenes keep their readable size and scroll inside the panel below the switch; the ring fits by scale.
  const panelScrolls = shown === 'list' || shown === 'scene'
  // A view with no switch (the loading scene) doesn't count: the switch still waits for the first view it labels.
  if (!switchShown && drawn) setDrawn(false)
  const ruleSaved = undos[0] !== undefined && rules[undos[0].item.id] !== undefined
  const undoLine = undos[0] && <UndoLine last={undos[0]} count={undos.length} follows={ruleSaved ? nextCheckName(times.next, now, d) : null} onUndo={undo} />
  const frameRef = useTodayFit(shown, composing, kind === 'cards' && v.failing !== null)
  return (
    // The middle is the scroll container for a fitted ring below its floor; lists and scenes scroll inside their panel.
    <div ref={frameRef} data-today-frame className="flex min-h-0 flex-1 basis-0 flex-col overflow-hidden leading-today">
      <TodayHeader date={fmtLongDay(now, d)} greeting={v.head.greeting} headline={headline} status={status} approvals={v.approvals} week={v.week} right={side} notices={notices} onFix={runFix} />
      <div data-today-middle className={cn('relative flex min-h-0 flex-1 flex-col overflow-x-hidden pb-1', panelScrolls ? 'overflow-y-hidden' : 'overflow-y-auto')}>
        <div className={cn('my-auto w-full', panelScrolls && 'flex max-h-full min-h-0 flex-col')}>
          {kind === 'cards' && v.failing && <div className={cn(COLUMN, 'mb-3')}><ListGate {...gateOf(ctx.data, v.failing)} what={LIST_WORDS[v.failing]} /></div>}
          {/* The switch labels the cards under it, so the lift moves switch and panel together and the gap between them never changes. */}
          <div data-today-lift className={cn('origin-top today-lift', panelScrolls && 'flex min-h-0 flex-col', composing && (panelScrolls ? 'today-lift-page' : 'today-lift-ring'))}>
            {switchShown && drawn && <TodaySwitch view={view} todo={live.length} handled={handled.length} onView={show} />}
            <div ref={panel} tabIndex={-1} data-today-view={shown} className={cn('outline-none', panelScrolls && 'min-h-0 overflow-x-hidden overflow-y-auto')} {...(switchShown ? { id: VIEW_PANEL, role: 'tabpanel', 'aria-labelledby': tabId(view) } : {})}>
              {/* Inside the panel, so the switch stays and the panel can take focus while a list's code is still loading. */}
              <Suspense fallback={null}>
                {shown === 'handled' ? (
                  <TodayRing key="handled" ring={handledRing} cards={handled.map(h => h.item)} handled={handled} composing={composing} flash={null} traces={v.admin}
                    dock={frontHandled && <HandledDock card={frontHandled} onBack={bringBack} />}
                    hint={<><span className="flex-none">{`${handledRing.front + 1} of ${handled.length} handled.${frontHandled?.result ? '' : ' Bring any of them back to To do.'}`}</span>{v.left}</>} />
                ) : shown === 'todo' ? (
                  <TodayRing key="todo" ring={todoRing} cards={live} composing={composing} flash={flash} traces={v.admin}
                    why={whyAbout && <Suspense fallback={null}><WhySide key={front!.id} about={whyAbout} open={asking} rulesGone={rulesGone} onAnswer={a => act('dismissed', a)} holdAnswer={holdAnswer(front!.id)}
                      onBack={() => { todoRing.flip(); panel.current?.querySelector<HTMLElement>('[role=toolbar] [aria-pressed]')?.focus() }} /></Suspense>}
                    onHow={() => { setWhy(null); todoRing.flip() }}
                    dock={front && <CardDock p={front} asked={about?.id === front.id} why={asking} onAct={act} onAsk={() => ask(front)} />}
                    hint={<>{undoLine ?? <span className="flex-none">{`${todoRing.front + 1} of ${live.length}. ${offers ? 'Nothing changes until you approve it.' : 'Drag to spin, or use the arrow keys.'}`}</span>}{v.left}</>} />
                ) : (
                  <div className={cn('origin-top today-lift', composing && 'scale-96')}>
                    {shown === 'list'
                      ? <TodayHandledList handled={handled} back={live.flatMap(p => back[p.id] ?? [])} next={times.next !== null && times.next.ms > now ? nextText(times.next, now, d) : null} d={d} onShow={() => { pressed.current = true; leaveList() }} />
                      : scene && <TodayScene {...scene} />}
                  </div>
                )}
                <Drawn on={switchShown ? onDrawn : null} />
              </Suspense>
            </div>
            {/* The ring says it on its own line; a list or a scene has none. So the last card's saved rule is said here, also when a running check or a failed read takes the cards' place. */}
            {panelScrolls && ruleSaved
              ? <div data-list-hint role="status" className="flex h-8 flex-none items-center justify-center gap-2.5 px-11 text-sm text-muted-foreground">{undoLine}{v.left}</div>
              : panelScrolls && v.left && <div className="flex h-8 flex-none items-center justify-center px-11 text-sm">{v.left}</div>}
          </div>
        </div>
      </div>
      {/* Toasts stack above the composer (data-bottom-dock). */}
      <div data-bottom-dock className="relative flex-none px-8 pt-0.5">
        <div className={COLUMN}>{composer}</div>
      </div>
    </div>
  )
}

/**
 * `open` as the page draws it: a close that comes with a pointer press (the field's blur) waits for the release and the
 * click it makes, so what is being pressed doesn't move out from under the pointer.
 */
function useHeldWhilePressed(open: boolean): boolean {
  const [held, setHeld] = useState(open)
  const down = useRef(false)
  const latest = useRef(open)
  if (open && !held) setHeld(true)
  useEffect(() => {
    latest.current = open
    if (!down.current) setHeld(open)
  }, [open])
  useEffect(() => {
    let timer: number | undefined
    const press = () => { down.current = true }
    const release = () => { down.current = false; timer = window.setTimeout(() => setHeld(latest.current)) }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
    }
  }, [])
  return open || held
}

/** Says its boundary's content is on the page. */
function Drawn({ on }: { on: (() => void) | null }) {
  useLayoutEffect(() => on?.(), [on])
  return null
}

/**
 * The last card handled on this visit, with Undo; with more than one, how many Undo can walk back through and its key.
 * `follows`: a rule was saved with it, and the check that follows it first ("The 11:30 AM check").
 */
function UndoLine({ last, count, follows, onUndo }: { last: HandledCard; count: number; follows: string | null; onUndo: () => void }) {
  return (
    <>
      <span key={last.item.id} className="ellipsis min-w-0 animate-step-in motion-reduce:animate-none">{follows === null ? `${STATE_WORD[last.state]}: ${last.item.title.replace(/\.$/, '')}.` : `Rule saved. ${follows} follows it.`}</span>
      {follows !== null && <button type="button" aria-haspopup="dialog" onClick={() => useUi.getState().openPop('rules')} className="flex-none p-1 font-semibold text-foreground-2 transition-colors hover:text-foreground">See the rules</button>}
      <button type="button" data-ring-undo onClick={onUndo} className="flex-none p-1 font-semibold text-foreground-2 transition-colors hover:text-foreground">Undo</button>
      {count > 1 && <span data-undo-count className="flex-none">{`· ${count} to undo, or press ${mac ? '⌘Z' : 'Ctrl+Z'}`}</span>}
    </>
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
          {v.week && <div className="mt-3 flex justify-center"><LastWeekLine week={v.week} /></div>}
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
        {v.left && <div className={cn(COLUMN, 'mt-5 flex justify-center text-sm')}>{v.left}</div>}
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
  const [why, askWhy] = useState<string | null>(null)
  const back = () => askWhy(null)
  const ids = findings.map(p => p.id)
  return (
    <div className={cn(COLUMN, 'mt-5 flex flex-col gap-4')}>
      {findings.map(p => {
        const urgent = isUrgent(p.sev)
        const amount = hasAmount(p.cost) ? fmtMoney(p.cost, display()) : null
        return (
          // The title is the card's one link: its ::after stretches over the card, and the card's other buttons sit above it.
          <article key={p.id} data-finding={p.id} className="today-card relative flex cursor-pointer flex-col rounded-2xl bg-card shadow-card transition focus-within:shadow-float hover:shadow-float" aria-label={p.title}>
            {why === p.id && p.leaveOut && <Suspense fallback={null}><WhyWindow id={p.id} about={p.leaveOut} onBack={back} onDone={back} /></Suspense>}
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
                    <MenuItem onSelect={() => p.leaveOut ? askWhy(p.id) : setAside(p.id, 'dismissed')}>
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
                onClick={() => void ask(...askAboutFinding(p, amount))}>Ask Inhouse</Button>
            </div>
          </article>
        )
      })}
    </div>
  )
}
