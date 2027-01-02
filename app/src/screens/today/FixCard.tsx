// A Today card's fix, as the card's note and its dock (fix-look.ts says what; this draws it). Loaded once a card has
// something to say about one, outside Today's first load.
import { agent } from '../../agent'
import type { Problem } from '../../agent'
import { reorderAction } from '../../../shared/reorder'
import type { TodayFixed } from '../../../shared/contract/today'
import { memberFor } from '../../state/derive'
import { useAgentData, useCtx, useUi } from '../../state/store'
import { toolName } from '../../state/today-day'
import { Avatar, Icon } from '../../ui'
import { cn } from '@/lib/utils'
import { WorkDots } from '../chat/WorkDots'
import { DockButton, DockDivider, DockMain, PutOff, type DockAction } from './dock'
import { NoteHouse } from './NoteHouse'
import { lookOf, stepLabel, type FixMain } from './fix-look'
import { startFix, useFixStarts } from './start-fix'

function useFix(p: Problem) {
  const ctx = useCtx()
  const { open, can } = ctx.data.todayFixes
  const fix = Object.hasOwn(open, p.id) ? open[p.id] : undefined
  const known = Object.hasOwn(can, p.id) ? can[p.id] : undefined
  const meId = ctx.data.meta.currentUser.id
  const nameOf = (id: string) => memberFor(ctx.data, id, '')?.name ?? 'A teammate'
  const look = lookOf({ fix, can: known && p.reorder ? { ...known, label: reorderAction(p.reorder) } : known, next: p.next, meId, name: fix ? nameOf(fix.by) : '', admin: agent.me()?.role === 'admin' })
  return { ctx, look, nameOf, by: fix?.by }
}

const NOTE = 'relative mt-2.5 flex gap-2.25 rounded-ring-note bg-muted px-3 py-2.5 text-sm leading-body text-foreground-2'
const TONE = { check_circle: 'text-brand', error: 'text-warning-text', lock: 'text-warning-text' } as const

/** The note under the card's number: where its fix stands, or why the last press didn't start one. `front`: read out as it changes. */
export function FixNote({ p, front }: { p: Problem; front: boolean }) {
  const { look, by } = useFix(p)
  const refused = useFixStarts(s => s.refused[p.id])
  if (refused !== undefined && look?.main?.kind === 'start') {
    return <div data-fix-note="refused" role={front ? 'alert' : undefined} className={NOTE}><Icon name="error" size={14} className="mt-0.5 flex-none text-warning-text" /><span>{refused}</span></div>
  }
  const icon = look?.mark ?? 'house'
  return (
    <div data-fix-note={icon} role={front ? 'status' : undefined} className={NOTE}>
      {icon === 'dots' ? <span className="-my-0.5 -ml-1 flex-none"><WorkDots state="thinking" /></span>
        : icon === 'person' && by !== undefined ? <span className="flex-none"><Avatar who={by} size={20} /></span>
          : icon === 'house' ? <NoteHouse />
            : <Icon name={icon} size={14} className={cn('mt-0.5 flex-none', icon !== 'person' && TONE[icon])} />}
      <span className="min-w-0">{look?.text ?? p.next}</span>
    </div>
  )
}

/** A finished fix's middle, where the problem's facts stood: what its changes came to, in the server's words, and who started it. */
export function FinishedFacts({ result, by }: { result: TodayFixed['result']; by: string }) {
  const data = useAgentData()
  return (
    <div data-fix-note="finished" className="relative mt-3.5 flex flex-col gap-2.5 border-y border-border py-3.5">
      <p className="m-0 text-today-lead leading-body font-medium text-foreground">{result.line}</p>
      <p className="m-0 flex items-center gap-2 text-sm text-foreground-3"><Avatar who={by} size={20} />Started by {memberFor(data, by, '')?.name ?? 'a teammate'}</p>
    </div>
  )
}

/** The dock of a card with a button or a fix: the quiet answers, then the main one. */
export function FixDock({ p, asked, why, onAct, onAsk }: { p: Problem; asked: boolean; why: boolean; onAct: (kind: DockAction) => void; onAsk: () => void }) {
  const { ctx, look, nameOf } = useFix(p)
  const going = useFixStarts(s => s.going[p.id] === true)
  const { openChat, openTool, go } = useUi.getState()
  const main = look?.main ?? null
  const press = (m: FixMain) => {
    switch (m.kind) {
      case 'start': void startFix(p.id, nameOf); return
      case 'open': openChat(m.taskId); return
      case 'approvals': go('approvals'); return
      case 'step': {
        if (m.step.key === 'allow') { go('app', { appKey: 'shopify', toolTab: 'permissions' }); return }
        // A tool connected by address keeps its own key: its page is found by the tool it is.
        const { details } = ctx.data.tools
        const key = Object.hasOwn(details, m.step.tool) ? m.step.tool : Object.keys(details).find(k => details[k]!.connection?.logo === m.step.tool)
        if (key === undefined) go('apps')
        else openTool(key)
      }
    }
  }
  // With a task of their own on it, that is where they ask.
  const own = main?.kind === 'open' || (look !== null && look.open !== null)
  const label = main === null ? null : main.kind === 'step' ? stepLabel(main.step, toolName(ctx, main.step.tool)) : main.label
  return (
    <>
      {look?.putOff === false
        ? <DockButton onClick={() => onAct('done')}><Icon name="check" size={16} />Done</DockButton>
        : <PutOff why={why} onAct={onAct} />}
      {!own && <DockButton ask onClick={onAsk} className={cn(asked && 'bg-brand-tint text-brand-text')}>{asked ? 'In the composer' : 'Ask Inhouse'}</DockButton>}
      {look && look.open !== null && <DockButton onClick={() => openChat(look.open!)}>Open task</DockButton>}
      {main && !why && (
        <>
          <DockDivider />
          <DockMain onClick={() => press(main)} busy={going}>{going ? 'Starting' : label}</DockMain>
        </>
      )}
    </>
  )
}
