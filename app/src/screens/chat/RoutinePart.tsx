// The chat's `routine` part: the routine the agent made or changed, with its on/off switch. The switch is the routine's
// own (route 53), read from the routines list by id, so it matches the Routines page whenever the person flips it there.
import { agent } from '../../agent'
import { flags } from '../../state/derive'
import { useCtx, useUi } from '../../state/store'
import type { RoutineCard } from '../../agent/types'
import { Icon, Switch } from '../../ui'
import { cn } from '@/lib/utils'
import { RoutineInstruction } from '../routine-instruction'
import { routineCardView } from './routine-card'

const OPEN_LINK = 'flex flex-none items-center gap-0.5 text-base text-foreground-3 hover:text-foreground'

export function RoutinePart({ card }: { card: RoutineCard }) {
  const ctx = useCtx()
  const go = useUi(s => s.go)
  const { S, agent: st, data } = ctx
  // `routinesExtra` is the demo's alone: the agent there was told the person's own request (`what`).
  const live = [...data.routines, ...st.routinesExtra.map(r => ({ ...r, instruction: r.what }))].find(r => r.id === card.id)
  const key = `r:${card.id}`
  const v = routineCardView(card, { live, on: st.toggles[key], deleted: st.routinesDeleted[card.id] === true, paused: flags(ctx).pausedEff })
  return (
    <div data-routine-card={v.status} className="box-border w-prose-measure max-w-full rounded-2xl border border-divider bg-muted px-4 py-3.5">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className={cn('flex size-10 flex-none items-center justify-center rounded-full text-primary-foreground', S === 2 ? 'bg-brand' : 'bg-primary')}>
          <Icon name="event_repeat" size={21} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm text-muted-foreground">{v.kicker}</div>
          <div className="text-md font-strong tracking-card wrap-anywhere">{v.name}</div>
        </div>
        <button type="button" onClick={() => go('routines', { routineOpen: card.id })} aria-label={`Open routine: ${v.name}`} className={OPEN_LINK}>
          Open<Icon name="chevron_right" size={18} />
        </button>
      </div>
      {v.what !== null && v.what !== '' && <p data-routine-what className="mt-2.5 line-clamp-3 text-sm text-foreground-3 wrap-anywhere">{v.what}</p>}
      <div className="mt-3.5 flex items-center gap-2">
        <span className="inline-flex h-7.5 items-center gap-1.5 rounded-lg bg-fill px-2.75 text-sm font-medium">
          <Icon name="schedule" size={16} />{v.when}
        </span>
        {v.toggle && (
          <span className="ml-auto">
            <Switch on={v.toggle.on} label={`${v.name} on or off`}
              onChange={v.toggle.allowed ? () => { agent.setToggle(key, v.toggle!.turnsTo).catch((e: unknown) => console.warn('Inhouse: the change was not saved.', e)) } : undefined} />
          </span>
        )}
      </div>
      {v.status === 'deleted' && <div className="mt-3 text-sm text-muted-foreground">Deleted</div>}
      {v.line && <div className="mt-3 text-sm text-muted-foreground">{v.line}</div>}
      {card.note !== '' && <div className="mt-0.5 text-sm text-muted-foreground">{card.note}</div>}
      {/* Last, so opening it never moves the switch. */}
      {v.instruction !== null && <RoutineInstruction name={v.name} text={v.instruction} className="mt-3 -mb-1.5 border-t border-divider pt-1.5" />}
    </div>
  )
}
