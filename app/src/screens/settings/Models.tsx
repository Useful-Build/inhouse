// Models: the three modes as cards and the image models as a list. Each says which is the default, what it runs on or costs,
// and whether it may be used at all.
import { useState, type CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { agent } from '../../agent'
import { Button, Icon, Switch, Window } from '../../ui'
import { useEscape } from '../../ui/fields'
import { RadioGroup, RadioTick } from '../../ui/radio'
import { savedMode } from '../../../shared/modes'
import type { Row } from './content'
import { ModeFace } from './ModeFace'
import { ModeMenu } from './ModeMenu'
import { CARD, ROW_TEXT, ROW_TITLE, RowSelect, SavedMark, type Ask } from './SettingRow'
import { sayWhenSaved } from './saved'
import { tell } from './write'

type ModelRow = Row & { mode: NonNullable<Row['mode']> }
interface Kind {
  setting: string
  /** What the default's setting stores for a model. */
  saves: (m: ModelRow) => string
  /** The default moves to one of these first, when they're on. */
  next: readonly string[]
}
const MODE: Kind = { setting: 'g:mode', saves: m => savedMode({ id: m.mode.id, label: m.title }), next: ['Smart', 'Fast'] }
const IMAGE: Kind = { setting: 'im:default', saves: m => m.mode.id, next: [] }
const LAST_ONE = 'One model has to stay on'

const makeDefault = (kind: Kind, m: ModelRow): Promise<void> => agent.setSetting(kind.setting, kind.saves(m))
const turn = (row: ModelRow, on: boolean): Promise<void> => agent.setSetting(row.mode.switchKey, on ? 'on' : 'off')

/** What both lists do with their rows: move the default, and switch a model, asking first for the one that takes over from the default. */
function useModels(kind: Kind, rows: readonly Row[]) {
  const models = rows.filter((r): r is ModelRow => r.mode !== undefined)
  const on = models.filter(m => m.mode.on)
  const defaultRow = rows.find(r => r.key === kind.setting)
  const [leaving, setLeaving] = useState<ModelRow | null>(null)
  const pick = (m: ModelRow) => {
    const write = makeDefault(kind, m)
    tell(write, defaultRow)
    sayWhenSaved(kind.setting, write)
  }
  const switchOf = (m: ModelRow) => (
    <Switch on={m.mode.on} label={m.title} reason={m.mode.on && on.length === 1 ? LAST_ONE : undefined} onChange={() => {
      if (m.mode.on && m.mode.isDefault) setLeaving(m)
      else tell(turn(m, !m.mode.on), m)
    }} />
  )
  const question = leaving && <ReplaceDefault kind={kind} leaving={leaving} defaultRow={defaultRow} rest={on.filter(m => m.mode.id !== leaving.mode.id)} onClose={() => setLeaving(null)} />
  return { models, defaultRow, pick, switchOf, question }
}

/** The modes, as cards in the message box's order. A ring marks the default and slides to the next one. */
export function ModeCards({ rows }: { rows: readonly Row[] }) {
  // The list comes strongest first.
  const { models: cards, defaultRow, pick, switchOf, question } = useModels(MODE, rows.toReversed())
  const at = cards.findIndex(m => m.mode.isDefault)
  return (
    <div className="@container">
      <div role="group" aria-label="Task models" data-setting={defaultRow?.title} className="mode-cards rounded-2xl">
        {at >= 0 && <span aria-hidden="true" data-default-ring={at} className="mode-ring" style={{ '--at': at } as CSSProperties} />}
        {cards.map(m => {
          const { on, isDefault, model } = m.mode
          return (
            <div key={m.mode.id} data-setting={m.title} data-model={m.mode.id} className={cn(CARD, 'flex flex-col px-4 pt-4 pb-3', !on && 'bg-transparent')}>
              <div className="flex items-start justify-between"><ModeFace mode={m.mode.id} off={!on} />{switchOf(m)}</div>
              <h3 className={cn('mt-3.25 text-xl font-semibold tracking-section', !on && 'text-foreground-3')}>{m.title}</h3>
              <p className="mt-0.5 mb-3.5 min-h-10 text-sm text-pretty text-foreground-3">{m.desc}</p>
              {on ? (
                <>
                  <ModeMenu level={m} model={model!} />
                  {/* One button for both states, so the keyboard keeps its place when this becomes the default. */}
                  <Button variant="soft" size="lg" aria-label={`Make default: ${m.title}`} aria-pressed={isDefault} onClick={() => { if (!isDefault) pick(m) }}
                    className={cn('mt-2 w-full text-sm', isDefault && 'cursor-default bg-transparent font-semibold hover:bg-transparent')}>
                    {isDefault ? <><Icon name="check" size={16} />Default</> : 'Make default'}
                  </Button>
                </>
              ) : <p className="mt-auto mb-3 text-sm text-muted-foreground">Off. Nobody can pick it.</p>}
            </div>
          )
        })}
      </div>
      {question}
    </div>
  )
}

const LINE = 'flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-divider px-4.5 py-2.25 min-h-15 first:border-t-0 @xl:flex-nowrap'
/** A price on the page: the line over the list says what it is for, so "about" goes. */
const shownPrice = (m: ModelRow) => (m.mode.price ?? '').replace('about ', '')

/** A model's quality and what it costs, which its name says too: a screen reader hears no other price on the row. */
function QualitySelect({ row, price, onAsk }: { row: ModelRow; price: string; onAsk: (a: Ask) => void }) {
  const quality = row.labels?.[row.value] ?? row.value
  return (
    <RowSelect row={row} label={`Quality for ${row.title}`} display={`${quality} ${price}`} minWidth={0} onAsk={onAsk} down
      drawn={<><span className="text-muted-foreground">{quality}</span> <span data-price className="ml-0.5 tabular-nums">{price}</span></>} />
  )
}

/** The image models, under the one that is the default. */
export function ImageModels({ rows, onAsk }: { rows: readonly Row[]; onAsk: (a: Ask) => void }) {
  const { models, defaultRow, pick, switchOf, question } = useModels(IMAGE, rows)
  return (
    <div className="@container">
      <div className={CARD}>
        {defaultRow && (
          <div data-setting={defaultRow.title} className={LINE}>
            <div className="min-w-0 flex-1">
              <div className={ROW_TITLE}>Default</div>
              <div className={ROW_TEXT}>The one Inhouse starts with.</div>
            </div>
            <SavedMark of={defaultRow.key} />
            <RowSelect row={defaultRow} onAsk={onAsk} />
          </div>
        )}
        {models.map(m => (
          <div key={m.mode.id} data-setting={m.title} data-model={m.mode.id} className={cn(LINE, 'group/image transition-colors last:rounded-b-2xl hover:bg-muted')}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2">
                <span className={cn(ROW_TITLE, !m.mode.on && 'font-normal text-foreground-3')}>{m.title}</span>
                {m.mode.isDefault && <Badge variant="secondary">Default</Badge>}
              </div>
              <div className={ROW_TEXT}>{m.desc}</div>
            </div>
            {/* With too little room the price goes under the words, and the switch stays beside them. */}
            <div className="order-last flex basis-full items-center justify-end gap-3.5 @xl:order-none @xl:basis-auto">
              {m.mode.on && !m.mode.isDefault && (
                <Button variant="ghost" size="sm" aria-label={`Make default: ${m.title}`} className="opacity-0 transition group-hover/image:opacity-100 hover:bg-fill-hover focus-visible:opacity-100"
                  onClick={e => {
                    pick(m)
                    // This button goes once the row is the default: the keyboard stays in the row, on its switch.
                    e.currentTarget.closest('[data-model]')?.querySelector<HTMLElement>('[role=switch]')?.focus()
                  }}>Make default</Button>
              )}
              {m.key && m.mode.on
                ? <QualitySelect row={m} price={shownPrice(m)} onAsk={onAsk} />
                : <span data-price className={cn('pr-7.5 text-sm whitespace-nowrap tabular-nums', m.mode.on ? 'text-foreground-2' : 'text-foreground-3')}>{shownPrice(m)}</span>}
            </div>
            {switchOf(m)}
          </div>
        ))}
      </div>
      {question}
    </div>
  )
}

/** Turning the default off needs the model that takes over, so it's asked for in the same breath. */
function ReplaceDefault({ kind, leaving, defaultRow, rest, onClose }: { kind: Kind; leaving: ModelRow; defaultRow: Row | undefined; rest: readonly ModelRow[]; onClose: () => void }) {
  const [next, setNext] = useState((kind.next.map(n => rest.find(m => m.title === n)).find(m => m !== undefined) ?? rest[0]!).title)
  useEscape(onClose)
  const title = `Turn off ${leaving.title}?`
  const go = () => {
    // The new default first: a brand is never left with a default nobody can use. Each write says its own setting's words
    // when it was stale.
    tell(makeDefault(kind, rest.find(m => m.title === next)!).then(() => { tell(turn(leaving, false), leaving) }), defaultRow)
    onClose()
  }
  return (
    <Window onClose={onClose} label={title} size="sm" layer="confirm" initialFocus="[data-state=checked]">
      <div className="p-5.5">
        <h2 className="text-xl font-semibold tracking-stat">{title}</h2>
        <p className="mt-1.5 mb-3.5 text-base leading-prose text-foreground-3">It's the default. Choose the one that takes over.</p>
        <RadioGroup value={next} onValueChange={setNext} aria-label="New default" className={cn(CARD, 'gap-0')}>
          {rest.map(m => <RadioTick key={m.mode.id} value={m.title} title={m.title} text={m.mode.use ?? m.also} />)}
        </RadioGroup>
        <div className="mt-4.5 flex justify-end gap-2">
          <Button variant="outline" size="lg" onClick={onClose}>Cancel</Button>
          <Button size="lg" onClick={go}>Turn it off</Button>
        </div>
      </div>
    </Window>
  )
}
