// Models: the task models and the image models, each as one table: which is the default, which model a task mode runs on, how hard it thinks or how good its
// pictures are, and whether it may be used at all. An image model's row also says what a picture costs.
import { useState } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../../agent'
import { Button, Switch, Window } from '../../ui'
import { useEscape } from '../../ui/fields'
import { RadioDot, RadioGroup, RadioOption } from '../../ui/radio'
import { savedMode } from '../../../shared/modes'
import type { Row } from './content'
import { CARD, ROW_TEXT, ROW_TITLE, RowSelect, SavedMark, type Ask } from './SettingRow'
import { sayWhenSaved } from './saved'
import { tell } from './write'

// By the table's own width, which the expanded sidebar narrows too: with too little room for the columns, the price, the
// model and the level go under the name.
const GRID = 'grid grid-cols-models-narrow items-center gap-x-4.5 px-5'
const UNDER = 'col-start-2 @xl:col-start-auto'
const HEAD = cn(GRID, 'pt-3.25 pb-0.75 text-xs whitespace-nowrap text-muted-foreground')
const LINE = cn(GRID, 'min-h-16.5 border-t border-divider py-3 first:border-t-0')

type ModelRow = Row & { mode: NonNullable<Row['mode']> }
interface Kind {
  name: string
  columns: string
  /** The column of each model's own level, and what a model without one says there. */
  level: string
  setting: string
  /** What the default's setting stores for a model. */
  saves: (m: ModelRow) => string
  /** The default moves to one of these first, when they're on. */
  next: readonly string[]
}
const KINDS: Record<'task' | 'image', Kind> = {
  // The everyday model, then the quick one.
  task: { name: 'task model', columns: '@xl:grid-cols-models', level: 'Thinking', setting: 'g:mode', saves: m => savedMode({ id: m.mode.id, label: m.title }), next: ['Smart', 'Fast'] },
  image: { name: 'image model', columns: '@xl:grid-cols-image-models', level: 'Quality', setting: 'im:default', saves: m => m.mode.id, next: [] },
}
const LAST_ONE = 'One model has to stay on'

const makeDefault = (kind: Kind, m: ModelRow): Promise<void> => agent.setSetting(kind.setting, kind.saves(m))
const turn = (row: ModelRow, on: boolean): Promise<void> => agent.setSetting(row.mode.switchKey, on ? 'on' : 'off')

export function ModelTable({ of, rows, onAsk }: { of: 'task' | 'image'; rows: readonly Row[]; onAsk: (a: Ask) => void }) {
  const kind = KINDS[of]
  const models = rows.filter((r): r is ModelRow => r.mode !== undefined)
  const on = models.filter(m => m.mode.on)
  const current = models.find(m => m.mode.isDefault)
  const [leaving, setLeaving] = useState<ModelRow | null>(null)
  const pick = (title: string) => {
    const write = makeDefault(kind, models.find(m => m.title === title)!)
    tell(write, rows.find(r => r.key === kind.setting))
    sayWhenSaved(`default:${title}`, write)
  }
  const flip = (m: ModelRow) => {
    if (m.mode.on && m.mode.isDefault) { setLeaving(m); return }
    tell(turn(m, !m.mode.on), m)
  }
  return (
    <>
      <RadioGroup value={current?.title ?? ''} onValueChange={pick} aria-label={`Default ${kind.name}`} data-setting={rows.find(r => r.key === kind.setting)?.title} className={cn(CARD, '@container gap-0')}>
        <div aria-hidden="true" className={cn(HEAD, kind.columns)}><span>Default</span><span />{of === 'image' && <span className="hidden text-right @xl:block">Per image</span>}{of === 'task' && <span className="hidden pl-3 @xl:block">Model</span>}<span className="hidden pl-3 @xl:block">{kind.level}</span><span className="text-right">On</span></div>
        {models.map(m => (
          <div key={m.mode.id} data-setting={m.title} data-model={m.mode.id} className={cn(LINE, kind.columns)}>
            {/* A model nobody can use can't be the default, and has no level to set. */}
            {m.mode.on ? <RadioDot value={m.title} label={`Make ${m.title} the default`} /> : <span />}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className={cn(ROW_TITLE, !m.mode.on && 'font-normal text-foreground-3')}>{m.title}{!(m.mode.model && m.mode.on) && <span className="ml-1.75 font-normal text-muted-foreground">{m.also}</span>}</span>
                <SavedMark of={`default:${m.title}`} />
              </div>
              <div className={ROW_TEXT}>{m.desc}</div>
            </div>
            {m.mode.price !== undefined && <span data-price className={cn(UNDER, 'mt-0.5 text-sm whitespace-nowrap tabular-nums @xl:mt-0 @xl:text-right', m.mode.on ? 'text-foreground-2' : 'text-foreground-3')}>{m.mode.price}</span>}
            {m.mode.model && (!m.mode.on ? <span className="hidden @xl:block" /> : (
              <div className={cn(UNDER, 'mt-2 @xl:mt-0')}>
                <RowSelect row={m.mode.model} label={`Model for ${m.title}`} minWidth={0} className="w-full" onAsk={onAsk} />
              </div>
            ))}
            {!m.mode.on ? <span /> : (
              <div className={cn(UNDER, 'mt-2 @xl:mt-0')}>
                {m.key ? <RowSelect row={m} label={`${kind.level} for ${m.title}`} minWidth={0} className="w-full" onAsk={onAsk} /> : <span className="text-sm text-muted-foreground @xl:pl-3">Standard</span>}
              </div>
            )}
            <div className="col-start-3 row-start-1 flex @xl:col-start-auto @xl:row-start-auto">
              <Switch on={m.mode.on} label={m.title} reason={m.mode.on && on.length === 1 ? LAST_ONE : undefined} onChange={() => flip(m)} />
            </div>
          </div>
        ))}
      </RadioGroup>
      {leaving && <ReplaceDefault kind={kind} leaving={leaving} rest={on.filter(m => m.mode.id !== leaving.mode.id)} onClose={() => setLeaving(null)} />}
    </>
  )
}

/** Turning the default off needs the model that takes over, so it's asked for in the same breath. */
function ReplaceDefault({ kind, leaving, rest, onClose }: { kind: Kind; leaving: ModelRow; rest: readonly ModelRow[]; onClose: () => void }) {
  const [next, setNext] = useState((kind.next.map(n => rest.find(m => m.title === n)).find(m => m !== undefined) ?? rest[0]!).title)
  useEscape(onClose)
  const title = `Turn off ${leaving.title}?`
  const go = () => {
    // The new default first: a brand is never left with a default nobody can use.
    tell(makeDefault(kind, rest.find(m => m.title === next)!).then(() => turn(leaving, false)), leaving)
    onClose()
  }
  return (
    <Window onClose={onClose} label={title} size="sm" layer="confirm" initialFocus="[data-state=checked]">
      <div className="px-5.5 pt-5.5 pb-5">
        <h2 className="text-xl font-semibold tracking-stat">{title}</h2>
        <p className="mt-2 mb-4 text-base leading-prose text-foreground-3">{`It's the default ${kind.name}. Choose the one that takes over.`}</p>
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
