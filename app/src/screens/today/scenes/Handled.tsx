// All handled: every card of today's check was set aside today. The tallies (Done, Back tomorrow, Not a problem), one
// row per card with Undo, and how many come back tomorrow. Undo puts the card back on Today: the product lists it at
// once (the ring takes the scene's place); while a card isn't listed yet (the demo's sample rows) its row says it's back,
// with Redo.
import { useEffect, useRef } from 'react'
import { agent } from '../../../agent'
import { fmtMoney, fmtTime, hasAmount, type Display } from '../../../lib/format'
import { tallies, type HandledReason, type HandledRow } from '../../../state/today-scene'
import { Icon } from '../../../ui'
import { cn } from '@/lib/utils'
import { useUndone } from '../use-scene'
import { Lead, SceneTitle, Slab } from './parts'

const WORD: Record<HandledReason, { word: string; tone: string }> = {
  done: { word: 'Done', tone: 'text-success' },
  snoozed: { word: 'Back tomorrow', tone: 'text-warning-text' },
  dismissed: { word: 'Not a problem', tone: 'text-muted-foreground' },
}

const fail = (what: string) => (e: unknown) => console.warn(`Inhouse: could not ${what}.`, e)

export function Handled({ rows, nextAt, d }: { rows: HandledRow[]; nextAt: string | null; d: Display }) {
  const undone = useUndone(s => s.ids)
  const setUndone = useUndone(s => s.set)
  // Each row's latest click: a slower answer to an earlier click can't undo a newer one.
  const seq = useRef<Record<string, number>>({})
  useEffect(() => () => useUndone.getState().clear(), [])
  const left = rows.filter(r => !undone[r.item.id])
  const n = tallies(left.map(r => r.reason))
  const last = rows.reduce<HandledRow | null>((a, r) => (a === null || r.at.ms > a.at.ms ? r : a), null)
  const toggle = (r: HandledRow) => {
    const id = r.item.id
    const off = !undone[id]
    const mine = (seq.current[id] ?? 0) + 1
    seq.current[id] = mine
    setUndone(id, off)
    // A refused write puts the row back as it was, unless a newer click has changed it since.
    agent.setAside(id, off ? null : r.reason).catch((e: unknown) => {
      fail(off ? 'bring the card back' : 'set the card aside again')(e)
      if (seq.current[id] === mine) setUndone(id, !off)
    })
  }
  const back = n.snoozed
  const at = nextAt
  return (
    <Slab label="What you handled today" data-scene-card="handled" className="mx-auto max-w-190 px-6.5 pt-6 pb-4.5">
      <div className="flex items-center gap-4">
        <span aria-hidden="true" className="grid size-13 flex-none place-items-center rounded-full bg-brand-tint text-brand-text"><Icon name="check" size={24} weight={500} /></span>
        <div className="min-w-0 flex-1">
          <SceneTitle>You worked through all {rows.length} {rows.length === 1 ? 'card' : 'cards'}</SceneTitle>
          {last && <Lead className="mt-1">Last one at {fmtTime(last.at, d)}. Activity keeps the full record.</Lead>}
        </div>
      </div>
      <div className="mt-4.5 grid grid-cols-3 gap-2">
        {(['done', 'snoozed', 'dismissed'] as const).map(k => (
          <div key={k} data-tally={k} className="rounded-ring-note bg-muted px-3.5 py-3">
            <div className="text-today-heading font-semibold tabular-nums">{n[k]}</div>
            <div className="mt-0.5 text-note text-muted-foreground">{WORD[k].word}</div>
          </div>
        ))}
      </div>
      <ul className="m-0 mt-3.5 list-none border-t border-border p-0">
        {rows.map(r => {
          const off = !!undone[r.item.id]
          return (
            <li key={r.item.id} data-handled={r.item.id} data-reason={off ? 'back' : r.reason} className={cn('flex h-11 items-center gap-3 border-b border-border', off && 'opacity-60')}>
              <span className={cn('w-27 flex-none text-note font-medium', off ? 'text-brand-text' : WORD[r.reason].tone)}>{off ? 'Back on Today' : WORD[r.reason].word}</span>
              <span className="ellipsis min-w-0 flex-1 text-base">{r.item.title}</span>
              <span className="flex-none text-sm text-muted-foreground tabular-nums">{hasAmount(r.item.cost) ? fmtMoney(r.item.cost, d, { cents: 'always' }) : 'Not priced'}</span>
              <button type="button" onClick={() => toggle(r)} aria-label={`${off ? 'Redo' : 'Undo'}: ${r.item.title}`}
                className="h-7 w-16 flex-none rounded-full text-center text-note font-semibold text-foreground-2 transition-colors hover:bg-accent">{off ? 'Redo' : 'Undo'}</button>
            </li>
          )
        })}
      </ul>
      <div className="mt-3.5 flex items-center gap-3 text-sm text-muted-foreground">
        <Icon name="dark_mode" size={15} />
        <span>{back > 0 ? `${back} ${back === 1 ? 'card comes' : 'cards come'} back ${at ? `at ${at} ` : ''}tomorrow, with anything new.` : `Tomorrow starts fresh${at ? ` at ${at}` : ''}.`}</span>
      </div>
    </Slab>
  )
}
