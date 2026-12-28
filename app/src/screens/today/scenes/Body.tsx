// Today with no finding cards (TodayScene.dc.html): the page's centre shows one scene, picked by `sceneOf` from the
// page's kind, the status card that matters most, a running check and the cards set aside today, and the header's right
// shows the scene's figure and ring. Loaded on demand by ../TodayScenes.tsx, so a day with cards never downloads it.
import { useState, type ComponentProps } from 'react'
import { PROBLEM_KEYS } from '../../../../shared/contract/today-kinds'
import { daysBefore, fmtClock, fmtTime } from '../../../lib/format'
import { vendorTools } from '../../../state/derive'
import type { Problem } from '../../../agent/types'
import { useCtx, useUi } from '../../../state/store'
import { checkStatus, lastFullCheck, listWords, morningCheck, nextText, STORE, type CheckCause } from '../../../state/today'
import { checkClock, minutesIn, offTools, skippedTools, toolName, toolNotices } from '../../../state/today-day'
import { checkDay, checkingTools, receiptGroups, receiptRows, stillAsk, stoppedAt, worthALook } from '../../../state/today-scene'
import { LIST_WORDS } from '../lists'
import { runCheck, runFix, viewRoutine as openRoutine } from '../fix'
import { lastFullOf, nextCheckLabel, storeNameOf, useSceneMeter } from '../use-scene'
import { SceneMeterView } from './Meter'
import { gateOf } from '../../list-gate'
import type { SceneProps } from '../TodayScenes'
import { Checking, GhostStage } from './Checking'
import { Clear } from './Clear'
import { First } from './First'
import { Handled } from './Handled'
import { LoadFailed } from './LoadFailed'
import { KeepList, OpenCardRow, StopCard, StopLayout, ToolQuestionRow, type StopAction, type StopRow } from './Stop'

/** The page's middle: the day's handled cards as a list, or the scene. One component for both, so the list is already in
 *  hand after the loading scene and the switch above it never draws over an empty panel first. */
export function SceneMiddle({ list, scene }: { list: ComponentProps<typeof Handled>; scene?: undefined } | { list?: undefined; scene: SceneProps }) {
  return list ? <Handled {...list} /> : <SceneBody {...scene} />
}

/** What the scene puts on the header's right: its figure, what it counts and the 52px ring; nothing for the load error. */
export function SceneSide(p: SceneProps) {
  const meter = useSceneMeter(p)
  return meter && <SceneMeterView meter={meter} />
}

/** The page's middle with no finding cards: the board's 1032px column, 44px in from the sides. */
function SceneBody(p: SceneProps) {
  const { scene, failing, connects, admin, steps, summary, now, d } = p
  const ctx = useCtx()
  const status = checkStatus(ctx)
  const { progress, receipt, leftOut = [], picks, durationMs } = ctx.data.todayScene
  const { go, openTool } = useUi.getState()
  const routine = morningCheck(ctx)
  const storeName = storeNameOf(ctx)
  const scene_ = { 'data-scene': scene, 'data-today-scene': p.kind, className: '@container mx-auto box-border w-full max-w-280 px-11 py-2' }

  // The day's handled cards have their own list (Today.tsx).
  if (scene === 'handled') return null
  // The check whose word the page shows, by its scheduled time.
  const lastAt = ctx.data.todayCheck.lastAt ?? routine?.last?.at ?? null
  if (scene === 'error') {
    const list = failing ?? 'problems'
    const gate = gateOf(ctx.data, list)
    return <div {...scene_}><LoadFailed what={LIST_WORDS[list] ?? "today's cards"} error={gate.error} onRetry={gate.onRetry} /></div>
  }
  if (scene === 'loading') return <div {...scene_}><p role="status" data-list-loading className="sr-only">Loading</p><GhostStage /></div>
  if (scene === 'checking') {
    return progress && (
      <div {...scene_}>
        <Checking tools={checkingTools(ctx, admin)} found={progress.found} title={`The ${checkClock(ctx, progress.startedAt, d)} check`} until={lastAt && checkDay(ctx, lastAt, now, d)} />
      </div>
    )
  }
  if (scene === 'clear') {
    const groups = receipt && receiptGroups(receiptRows(receipt, leftOut)).map(g => ({ ...g, name: toolName(ctx, g.tool) }))
    return (
      <div {...scene_}>
        <Clear groups={groups} title={lastAt ? `The ${checkClock(ctx, lastAt, d)} check` : 'The store check'} took={durationMs ? `Took ${Math.max(1, Math.round(durationMs / 60_000))} min` : null}
          notices={toolNotices(ctx, d, admin)} off={offTools(ctx)} onFix={runFix}
          next={routine && routine.next.ms > now ? nextCheckLabel(ctx, now, d) : null} nextWhen={routine && routine.next.ms > now ? nextText(routine.next, now, d) : null} summary={summary}
          leads={worthALook(picks, 3, !!summary?.sales?.previous)} onAsk={p.onCompose} now={now} d={d} />
      </div>
    )
  }
  if (scene === 'first') {
    return <div {...scene_}><First steps={steps} connects={connects} storeName={storeName} nextLabel={nextCheckLabel(ctx, now, d)} setupHidden={p.setupHidden} onHideSetup={p.onHideSetup} onShowSetup={p.onShowSetup} onAsk={p.onCompose} /></div>
  }

  const viewRoutine: StopAction = { label: 'View routine', go: openRoutine }
  const openTools: StopAction = { label: 'Open Tools', go: () => go('apps') }
  const lastFull = lastFullOf(ctx, now, d)
  const lastRow: StopRow[] = lastFull ? [{ k: 'Last full check', v: lastFull, tone: 'plain' }] : []

  if (scene === 'failed') {
    // Keyed by the status card: a re-run that fails again brings a new card, and with it Run the check now.
    return <Failed key={status?.problem.id ?? 'failed'} {...p} cause={status?.cause ?? 'failed'} card={status?.problem ?? null} lastRow={lastRow} viewRoutine={viewRoutine} scene_={scene_} />
  }

  // Paused: the store isn't connected (a status card, or an established brand whose store was disconnected), or the
  // check is off.
  const off = status?.cause === 'off'
  const others = stillAsk(ctx, { withStore: off })
  const working = vendorTools(ctx).readable.filter(t => t.vendor !== STORE).map(t => t.name)
  const rows: StopRow[] = [
    { k: 'Paused', v: `${PROBLEM_KEYS.length} morning checks`, tone: 'warning' },
    ...(!off && working.length > 0 ? [{ k: 'Still working', v: working.length > 3 ? `${working.slice(0, 3).join(', ')} and ${working.length - 3} more` : listWords(working), tone: 'success' as const }] : []),
    ...lastRow,
  ]
  const reconnect: StopAction = { label: `Reconnect ${storeName}`, go: () => openTool(STORE) }
  const side = others.length > 0 && (
    <KeepList title="YOU CAN STILL ASK" when={null} note={off ? 'These tools can still be read.' : 'These tools are still connected.'}>
      {others.map(q => <ToolQuestionRow key={q.tool} tool={q.tool} question={q.question} onAsk={p.onCompose} />)}
    </KeepList>
  )
  return (
    <div {...scene_} data-cause={off ? 'off' : 'notConnected'}>
      <StopLayout side={side || null} card={off
        ? <StopCard scene="paused" tag="CHECKS PAUSED" area="Routines" title={(status?.problem.title ?? 'The store check is off').replace(/\.$/, '')}
            sub={status?.problem.sub ?? "Today's list may be out of date."} rows={rows} main={routine ? viewRoutine : null} second={null} />
        : <StopCard scene="paused" tag="CHECKS PAUSED" area="Tools" title={`I can't read your store until ${storeName} is back`}
            sub={ctx.data.tools.connection[STORE]?.status === 'disconnected'
              ? `The ${storeName} login expired. Reconnect to run today's check.`
              : "The connection was removed from Tools. Reconnecting takes a minute, and today's check runs right after."} rows={rows}
            main={connects ? reconnect : openTools} second={connects ? openTools : null} />
      } />
    </div>
  )
}

/**
 * A check that stopped, in its own component so "Checking now" goes with it: the scene moves on to checking once the run
 * starts, and a re-run that fails again comes back with Run the check now.
 */
function Failed(p: SceneProps & { cause: CheckCause; card: Problem | null; lastRow: StopRow[]; viewRoutine: StopAction; scene_: Record<string, string | undefined> }) {
  const { cause, card, lastRow, viewRoutine, scene_, now, d } = p
  const ctx = useCtx()
  const [running, setRunning] = useState(false)
  const routine = morningCheck(ctx)
  const canRun = routine !== undefined && routine.canManage !== false
  const run = () => {
    if (running) return
    setRunning(true)
    // The running check takes this card's place. The agent says why a run was refused.
    runCheck().catch(() => setRunning(false))
  }
  const previous = ctx.data.todayScene.previous
  const asOf = lastFullCheck(ctx)
  const from = asOf && checkDay(ctx, asOf, now, d)
  const fromYesterday = asOf !== null && daysBefore(asOf, now, d) === 1
  const got = cause === 'failed' ? stoppedAt(ctx) : null
  const names = (tools: readonly string[]) => listWords(tools.map(t => toolName(ctx, t)))
  const stoppedIn = card && minutesIn(ctx, card.draftedAt, d)
  const unread = skippedTools(ctx).map(t => t.tool)
  const rows: StopRow[] = [
    cause === 'incomplete'
      ? { k: 'Not read', v: unread.length > 0 ? names(unread) : 'Part of your store', tone: 'warning', tools: unread, dim: true }
      : cause === 'notRun' ? { k: 'Was due', v: routine ? fmtClock(routine.time, d) : 'This morning', tone: 'warning' }
        : { k: 'Stopped', v: card ? `${fmtTime(card.draftedAt, d)}${stoppedIn ? `, ${stoppedIn} ${stoppedIn === 1 ? 'minute' : 'minutes'} in` : ''}` : 'This morning', tone: got ? 'plain' : 'warning' },
    ...(got?.failed ? [{ k: 'What failed', v: got.failed.text, tone: 'warning' as const, tools: [got.failed.tool] }] : []),
    ...(got && got.read.length > 0 ? [{ k: 'Read before it stopped', v: names(got.read), tone: 'plain' as const, tools: got.read }] : []),
    ...(got && got.notRead.length > 0 ? [{ k: 'Not read', v: names(got.notRead), tone: 'quiet' as const, tools: got.notRead, dim: true }] : []),
    // With how far it got, the header already says when the last full check was.
    ...(got ? [] : lastRow),
  ]
  const side = previous.length > 0 && (
    <KeepList title={from ? `STILL OPEN FROM ${from.toUpperCase()}` : 'STILL OPEN FROM YOUR LAST CHECK'} when={`${previous.length} ${previous.length === 1 ? 'card' : 'cards'}`}
      note="These still count until a full check says otherwise.">
      {previous.map(c => <OpenCardRow key={c.id} p={c} question={`About ${fromYesterday ? "yesterday's" : 'an earlier'} card "${c.title.replace(/\.$/, '')}": where does it stand now?`} onAsk={p.onCompose} />)}
    </KeepList>
  )
  return (
    <div {...scene_} data-cause={cause}>
      <StopLayout side={side || null} card={
        <StopCard scene="failed" tag={cause === 'incomplete' ? 'PARTLY CHECKED' : cause === 'notRun' ? 'NOT CHECKED' : 'CHECK STOPPED'} area="Morning check"
          title={(card?.title ?? "Today's check didn't finish").replace(/\.$/, '')} sub={card?.sub ?? 'Nothing from that run was saved.'} rows={rows}
          main={canRun ? { label: running ? 'Checking now' : 'Run the check now', go: run, busy: running } : routine ? viewRoutine : null} second={canRun ? viewRoutine : null} />
      } />
    </div>
  )
}
