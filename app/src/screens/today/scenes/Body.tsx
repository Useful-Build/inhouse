// Today with no finding cards (TodayScene.dc.html): the page's centre shows one scene, picked by `sceneOf` from the
// page's kind, the status card that matters most, a running check and the cards set aside today, and the header's right
// shows the scene's figure and ring. Loaded on demand by ../TodayScenes.tsx, so a day with cards never downloads it.
import { useState } from 'react'
import { agent } from '../../../agent'
import type { ResourceKey } from '../../../agent/types'
import { PROBLEM_KEYS } from '../../../../shared/contract/today-kinds'
import { daysBefore, fmtClock, fmtNearDay, fmtTime } from '../../../lib/format'
import { vendorTools } from '../../../state/derive'
import type { Problem } from '../../../agent/types'
import { useCtx, useUi } from '../../../state/store'
import { MORNING_CHECK, morningCheck, nextText, STORE, type CheckCause } from '../../../state/today'
import { listWords, stillAsk, worthALook } from '../../../state/today-scene'
import { cap1, lastFullOf, nextCheckLabel, storeNameOf, useScene, useSceneMeter } from '../use-scene'
import { SceneMeterView } from './Meter'
import { gateOf } from '../../list-gate'
import type { SceneProps } from '../TodayScenes'
import { Checking, GhostStage } from './Checking'
import { Clear } from './Clear'
import { First } from './First'
import { Handled } from './Handled'
import { LoadFailed } from './LoadFailed'
import { KeepList, OpenCardRow, StopCard, StopLayout, ToolQuestionRow, type StopAction, type StopRow } from './Stop'

/** What each of Today's lists holds, for its error. */
const LIST_WORDS: Partial<Record<ResourceKey, string>> = { problems: "today's cards", tools: 'your tools', routines: 'your routines' }

/** What the scene puts on the header's right: its figure, what it counts and the 52px ring; nothing for the load error. */
export function SceneSide(p: SceneProps) {
  const meter = useSceneMeter(p.kind)
  return meter && <SceneMeterView meter={meter} />
}

/** The page's middle with no finding cards: the board's 1032px column, 44px in from the sides. */
export function SceneBody(p: SceneProps) {
  const { kind, failing, connects, steps, summary, now, d } = p
  const { ctx, status, handled, progress, scene } = useScene(kind)
  const { go, openTool } = useUi.getState()
  const routine = morningCheck(ctx)
  const storeName = storeNameOf(ctx)
  const scene_ = { 'data-scene': scene ?? undefined, 'data-today-scene': p.kind, className: '@container mx-auto box-border w-full max-w-280 px-11 py-2' }

  if (scene === null) return null
  if (scene === 'error') {
    const list = failing ?? 'problems'
    const gate = gateOf(ctx.data, list)
    return <div {...scene_}><LoadFailed what={LIST_WORDS[list] ?? "today's cards"} error={gate.error} onRetry={gate.onRetry} /></div>
  }
  if (scene === 'loading') return <div {...scene_}><p role="status" data-list-loading className="sr-only">Loading</p><GhostStage /></div>
  if (scene === 'checking') return progress && <div {...scene_}><Checking progress={progress} /></div>
  if (scene === 'clear') {
    return (
      <div {...scene_}>
        <Clear receipt={ctx.data.todayScene.receipt} checkAt={routine ? fmtClock(routine.time, d) : null} next={routine && routine.next.ms > now ? nextCheckLabel(ctx, now, d) : null} nextWhen={routine && routine.next.ms > now ? nextText(routine.next, now, d) : null} summary={summary}
          leads={worthALook(ctx.data.todayScene.picks)} storeName={storeName} onAsk={p.onCompose} now={now} d={d} />
      </div>
    )
  }
  if (scene === 'handled') return <div {...scene_}><Handled rows={handled} nextAt={routine && routine.next.ms > now ? fmtTime(routine.next, d) : null} d={d} /></div>
  if (scene === 'first') {
    return <div {...scene_}><First steps={steps} connects={connects} storeName={storeName} nextLabel={nextCheckLabel(ctx, now, d)} setupHidden={p.setupHidden} onHideSetup={p.onHideSetup} onShowSetup={p.onShowSetup} onAsk={p.onCompose} /></div>
  }

  const viewRoutine: StopAction = { label: 'View routine', go: () => go('routines') }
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
            sub="The connection was removed from Tools. Reconnecting takes a minute, and today's check runs right after." rows={rows}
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
    // Shown once the run is taken; a refused run has the agent's own notice instead (as Routines' Run now). Today reads
    // again at once, so the running check takes this card's place.
    agent.runRoutine(MORNING_CHECK).then(() => {
      void agent.refresh('problems')
      useUi.getState().showToast('The morning check is running now', { icon: 'play_arrow', ms: 4000 })
    }, () => setRunning(false))
  }
  const previous = ctx.data.todayScene.previous
  const asOf = ctx.data.todaySummary?.asOf ?? null
  const ago = asOf === null ? null : daysBefore(asOf, now, d)
  const fromYesterday = ago === 1
  const rows: StopRow[] = [
    cause === 'incomplete'
      ? { k: 'Not read', v: ctx.data.todayScene.skippedTool ? cap1(ctx.data.tools.details[ctx.data.todayScene.skippedTool]?.name ?? ctx.data.todayScene.skippedTool) : 'Part of your store', tone: 'warning' }
      : cause === 'notRun' ? { k: 'Was due', v: routine ? fmtClock(routine.time, d) : 'This morning', tone: 'warning' }
        : { k: 'Stopped', v: card ? fmtTime(card.draftedAt, d) : 'This morning', tone: 'warning' },
    ...lastRow,
  ]
  const side = previous.length > 0 && (
    <KeepList title={fromYesterday ? 'STILL OPEN FROM YESTERDAY' : 'STILL OPEN FROM YOUR LAST CHECK'}
      when={asOf === null ? null : ago === 0 ? 'As of today' : fromYesterday ? 'As of yesterday' : `As of ${fmtNearDay(asOf, now, d)}`}
      note={fromYesterday ? "Yesterday's cards still count until a full check says otherwise." : 'These cards still count until a full check says otherwise.'}>
      {previous.map(c => <OpenCardRow key={c.id} p={c} d={d} question={`About ${fromYesterday ? "yesterday's" : 'an earlier'} card "${c.title.replace(/\.$/, '')}": where does it stand now?`} onAsk={p.onCompose} />)}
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
