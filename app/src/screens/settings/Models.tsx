// Models: the task models as one table (which new tasks start on, how hard each thinks, whether the team can use it), and what
// the image models are for and cost.
import { useState } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { agent } from '../../agent'
import { Button, Switch, Window } from '../../ui'
import { useEscape } from '../../ui/fields'
import { RadioDot, RadioGroup, RadioOption } from '../../ui/radio'
import type { Row } from './content'
import { CARD, ROW_TEXT, ROW_TITLE, RowSelect, SavedMark, type Ask } from './SettingRow'
import { sayWhenSaved } from './saved'
import { tell } from './write'

const GRID = 'grid items-center gap-x-4.5 px-5'
const HEAD = cn(GRID, 'pt-3.25 pb-0.75 text-xs whitespace-nowrap text-muted-foreground')
const LINE = cn(GRID, 'min-h-16.5 border-t border-divider py-3 first:border-t-0')

type ModelRow = Row & { mode: NonNullable<Row['mode']> }
/** The default moves to one of these first, when they're on: the everyday model, then the quick one. */
const NEXT_BEST = ['Smart', 'Fast']
const LAST_ONE = 'One model has to stay on'

const makeDefault = (label: string): Promise<void> => agent.setSetting('g:mode', label)
const turn = (row: ModelRow, on: boolean): Promise<void> => agent.setSetting(row.mode.switchKey, on ? 'on' : 'off')

export function TaskModels({ rows, onAsk }: { rows: readonly Row[]; onAsk: (a: Ask) => void }) {
  const models = rows.filter((r): r is ModelRow => r.mode !== undefined)
  const on = models.filter(m => m.mode.on)
  const current = models.find(m => m.mode.isDefault)
  const [leaving, setLeaving] = useState<ModelRow | null>(null)
  const pick = (label: string) => {
    const write = makeDefault(label)
    tell(write)
    sayWhenSaved(`default:${label}`, write)
  }
  const flip = (m: ModelRow) => {
    if (m.mode.on && m.mode.isDefault) { setLeaving(m); return }
    tell(turn(m, !m.mode.on), m)
  }
  return (
    <>
      <RadioGroup value={current?.title ?? ''} onValueChange={pick} aria-label="Default task model" data-setting="Default model" className={cn(CARD, 'gap-0')}>
        <div aria-hidden="true" className={cn(HEAD, 'grid-cols-models')}><span>Default</span><span /><span className="pl-3">Thinking</span><span className="text-right">On</span></div>
        {models.map(m => (
          <div key={m.mode.id} data-setting={m.title} data-model={m.mode.id} className={cn(LINE, 'grid-cols-models')}>
            {/* A model nobody can use can't be the default, and has no thinking to set. */}
            {m.mode.on ? <RadioDot value={m.title} label={`Make ${m.title} the default`} /> : <span />}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className={cn(ROW_TITLE, !m.mode.on && 'font-normal text-foreground-3')}>{m.title}<span className="ml-1.75 font-normal text-muted-foreground">{m.also}</span></span>
                <SavedMark of={`default:${m.title}`} />
              </div>
              <div className={ROW_TEXT}>{m.desc}</div>
            </div>
            {m.mode.on ? <RowSelect row={m} label={`Thinking for ${m.title}`} minWidth={0} className="w-full" onAsk={onAsk} /> : <span />}
            <Switch on={m.mode.on} label={m.title} reason={m.mode.on && on.length === 1 ? LAST_ONE : undefined} onChange={() => flip(m)} />
          </div>
        ))}
      </RadioGroup>
      {leaving && <ReplaceDefault leaving={leaving} rest={on.filter(m => m.mode.id !== leaving.mode.id)} onClose={() => setLeaving(null)} />}
    </>
  )
}

/** Turning the default off needs the model that takes over, so it's asked for in the same breath. */
function ReplaceDefault({ leaving, rest, onClose }: { leaving: ModelRow; rest: readonly ModelRow[]; onClose: () => void }) {
  const [next, setNext] = useState((NEXT_BEST.map(n => rest.find(m => m.title === n)).find(m => m !== undefined) ?? rest[0]!).title)
  useEscape(onClose)
  const title = `Turn off ${leaving.title}?`
  const go = () => {
    // The new default first: a brand is never left with a default nobody can use.
    tell(makeDefault(next).then(() => turn(leaving, false)), leaving)
    onClose()
  }
  return (
    <Window onClose={onClose} label={title} size="sm" layer="confirm" initialFocus="[data-state=checked]">
      <div className="px-5.5 pt-5.5 pb-5">
        <h2 className="text-xl font-semibold tracking-stat">{title}</h2>
        <p className="mt-2 mb-4 text-base leading-prose text-foreground-3">It's the default task model. Choose the one that takes over.</p>
        <RadioGroup value={next} onValueChange={setNext} aria-label="New default" className={cn(CARD, 'gap-0 overflow-hidden')}>
          {rest.map(m => <RadioOption key={m.mode.id} value={m.title} title={m.title} text={m.also} className="border-t border-divider px-4 py-2.75 first:border-t-0" />)}
        </RadioGroup>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" size="lg" onClick={onClose}>Cancel</Button>
          <Button size="lg" onClick={go}>{`Turn off ${leaving.title}`}</Button>
        </div>
      </div>
    </Window>
  )
}

/** What each image model is for, who makes it and what a picture costs. Read only: the agent picks the one a job needs. */
export function ImageModels({ rows }: { rows: readonly Row[] }) {
  return (
    <div role="table" aria-label="Image models" className={CARD}>
      <div role="row" className={cn(HEAD, 'grid-cols-image-models')}><span role="columnheader">Model</span><span role="columnheader" className="text-right">Per image</span></div>
      {rows.map(m => (
        <div key={m.title} role="row" data-setting={m.title} className={cn(LINE, 'grid-cols-image-models')}>
          <div role="cell" className="min-w-0">
            <div className={cn(ROW_TITLE, 'flex flex-wrap items-center gap-x-2 gap-y-1')}><span>{m.title}<span className="ml-1.75 font-normal text-muted-foreground">{m.also}</span></span>{m.tag && <Badge variant="secondary">{m.tag}</Badge>}</div>
            <div className={ROW_TEXT}>{m.desc}</div>
          </div>
          <div role="cell" className="text-right text-sm whitespace-nowrap text-foreground-2 tabular-nums">{m.value}</div>
        </div>
      ))}
    </div>
  )
}
