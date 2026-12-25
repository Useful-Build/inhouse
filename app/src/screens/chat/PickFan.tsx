// New Task's ideas on a computer: the label row (what the set is, Shuffle), five cards fanned out under the composer and
// the hint line. A card puts its question in the composer (a click, Enter or Space, or a drag up onto the box); it never
// sends by itself. Connect and Fix cards open Tools instead. Every size, offset and timing is the approved board's
// (NewTaskFinal): 202 x 232 cards 206px apart, each `translateY(|d| x 12px) rotate(d x 1.8deg)` from the middle one.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { PickCard, PickIcon } from '../../../shared/contract/picks'
import { TOOL_NAMES, type StarterTool } from '../../../shared/picks'
import { cn } from '@/lib/utils'
import { CardFace, Icon } from '../../ui'
import { PickLogos, pausedOf } from './pick-tool'
import { filledAfter, hintOf, setCount, type FanHeld, type Filled } from './fan-words'
import { toolDetail, toolState } from '../../state/derive'
import { useCtx, useUi } from '../../state/store'
import type { Ideas } from '../../state/new-task-ideas'
import { setsOf } from '../../state/new-task-sets'
import { prefersReducedMotion } from './reveal'
import { CARD_W, FAN_BOX, FAN_FLOOR, FAN_HINT, FAN_PLACE, FanSlots, GAP, dragAt, restAt } from './fan-slots'

/** A card dragged this far up sits over the composer: it lights up, and a drop there fills it. */
const ARM_Y = -110
/** Shuffle deals the next set one card after another, this many ms apart. */
const DEAL_STAGGER = 60
/** A press that moves less than this is a click, not a drag. */
const DRAG_START = 6

// The board's own line drawings, drawn by the Icon (DRAWN_ICONS): a topic card's tile by its topic, the routine's clock.
const TILE: Readonly<Record<PickIcon | 'repeat', string>> = {
  list: 'pick_list', user: 'pick_user', spark: 'pick_sparkle', pen: 'pick_pen', trend: 'pick_trend', box: 'pick_box',
  truck: 'pick_truck', return: 'pick_return', people: 'pick_people', repeat: 'pick_repeat',
}
/** The board strokes its 13px marks at 2 units: the Icon's stroke for that size at this weight. */
const MARK_WEIGHT = 450

const navigates = (c: PickCard) => c.kind === 'connect' || c.kind === 'fix'

/** How long the answer takes, as the card's foot says it. */
export function timeOf(c: PickCard, name: (tool: string) => string, paused: (tool: string) => boolean): string {
  if (c.kind === 'routine') return c.schedule ?? ''
  if (c.kind === 'connect') return `Connect ${name(c.tool ?? '')}`
  if (c.kind === 'fix') return c.tool !== null && paused(c.tool) ? 'Resume' : 'Reconnect'
  return c.minutes === null ? '' : c.minutes === 0 ? 'Under a minute' : `About ${c.minutes} min`
}

type Phase = 'rest' | 'gather' | 'in' | 'deal'
type Drag = { i: number; dx: number; dy: number }

export function PickFan({ ideas, held, onGlow, onTools }: {
  ideas: Ideas
  held: FanHeld
  /** A card is dragged over the composer (or no longer is): the box lights up to take it. */
  onGlow: (on: boolean) => void
  /** A Connect or Fix card: open Tools (at the tool's page for a fix). */
  onTools: (card: PickCard) => void
}) {
  const ctx = useCtx()
  const draft = useUi(s => s.chatDraft)
  const [deal, setDeal] = useState(0)
  const [phase, setPhase] = useState<Phase>('rest')
  const [hot, setHot] = useState(-1)
  const [dragging, setDrag] = useState<Drag | null>(null)
  const [focused, setFocused] = useState(-1)
  const [absorb, setAbsorb] = useState(-1)
  const [back, setBack] = useState(-1)
  const [kept, setFilled] = useState<Filled>(null)
  const [reduce] = useState(prefersReducedMotion)
  const [gap, setGap] = useState(GAP)
  const timers = useRef<number[]>([])
  const press = useRef<{ x: number; y: number; i: number; moved: boolean; dy: number } | null>(null)
  const dropped = useRef(false)
  const box = useRef<HTMLDivElement>(null)
  const ids = useId()

  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  const later = (ms: number, f: () => void) => {
    const id = window.setTimeout(() => { timers.current = timers.current.filter(t => t !== id); f() }, ms)
    timers.current.push(id)
  }

  // The fan is wider than the column: it spreads into the page's width, and closes up in a narrower window.
  useLayoutEffect(() => {
    const page = box.current?.closest('main')
    if (!page || typeof ResizeObserver === 'undefined') return
    const fit = () => setGap(Math.min(GAP, Math.max(110, (page.clientWidth - CARD_W - 48) / 4)))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(page)
    return () => ro.disconnect()
  }, [])

  const loading = ideas.kind === 'loading'
  // Held back or gone to loading mid-drag, the card goes home: no release will come to end it.
  const drag = held === null && !loading ? dragging : null
  const armed = drag !== null && drag.dy < ARM_Y
  // Leaving (the fan unmounts, or the drag ends any way at all) never leaves the composer lit.
  useEffect(() => { onGlow(armed); return () => onGlow(false) }, [armed, onGlow])

  const sets = setsOf(ideas.deal)
  const set = sets.length > 0 ? sets[deal % sets.length]! : []
  // Clearing the composer takes the card out of it, so the hint goes back to its first words.
  const filled = filledAfter(kept, draft)
  if (filled !== kept) setFilled(filled)
  const typed = draft.trim() !== '' && draft !== filled?.question
  const count = setCount(deal, sets.length)
  const opacity = held !== null ? 0.42 : typed ? 0.38 : 1
  // The hint says why the cards are held back, so it stays readable then; typing dims it with the cards.
  const hintOpacity = held === null && typed ? 0.38 : 1

  const fill = (c: PickCard) => {
    useUi.getState().setComposerText(c.question, { focus: true })
    setFilled({ question: c.question, routine: c.kind === 'routine' })
  }
  const act = (c: PickCard) => { if (navigates(c)) onTools(c); else fill(c) }

  const shuffle = () => {
    // One deal at a time: a second press mid-deal would let the first one's timers snap the new cards away.
    if (phase !== 'rest') return
    setHot(-1)
    if (reduce) { setDeal(d => d + 1); return }
    setPhase('gather')
    later(260, () => { setDeal(d => d + 1); setPhase('in') })
    later(300, () => setPhase('deal'))
    later(1100, () => setPhase('rest'))
  }

  const down = (i: number) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    press.current = { x: e.clientX, y: e.clientY, i, moved: false, dy: 0 }
    dropped.current = false
  }
  const move = (i: number, c: PickCard) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    const p = press.current
    if (navigates(c) || !p || p.i !== i) return
    // A press whose release never came here (capture lost, the fan held back meanwhile) is over.
    if ((e.buttons & 1) === 0) { press.current = null; return }
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    if (!p.moved && Math.hypot(dx, dy) < DRAG_START) return
    p.moved = true
    p.dy = dy
    setHot(-1)
    setDrag({ i, dx, dy })
  }
  const up = (i: number, c: PickCard) => () => {
    const p = press.current
    if (!p || p.i !== i) return
    press.current = null
    if (!p.moved) return
    // The click that follows this release is the drag's end, not a click on the card.
    dropped.current = true
    const over = p.dy < ARM_Y
    setDrag(null)
    if (!over) return
    if (reduce) { fill(c); return }
    setAbsorb(i)
    later(420, () => { setAbsorb(-1); setBack(i); fill(c) })
    later(470, () => setBack(-1))
  }
  const cancel = () => { press.current = null; setDrag(null) }

  // A tool to connect may not be in the agent's list yet: the shared table names the ones a card can offer.
  const name = (tool: string) => {
    if (Object.hasOwn(ctx.data.tools.details, tool)) return toolDetail(ctx.data, tool).name
    if (Object.hasOwn(TOOL_NAMES, tool)) return TOOL_NAMES[tool as StarterTool]
    throw new Error(`PickFan: no name for the tool "${tool}"`)
  }
  const isPaused = (tool: string) => pausedOf(ideas.deal, tool, toolState(ctx, tool))

  if (loading) return <div ref={box} className="w-full"><FanSlots gap={gap} /></div>

  return (
    <div ref={box} className="flex w-full flex-col items-center">
      <div data-pick-label inert={held !== null} className="relative flex min-h-7.5 w-full items-center gap-2 transition-opacity duration-300" style={{ opacity }}>
        <Icon name="pick_sparkle" size={13} weight={MARK_WEIGHT} className="text-brand" />
        <span className="text-sm font-semibold">{ideas.label}</span>
        <span className="text-sm text-muted-foreground">{ideas.note}</span>
        <span className="flex-1" />
        {count !== null && (
          <>
            {/* Which set shows, of how many: said when Shuffle deals the next one. */}
            <span data-pick-count aria-live="polite" className="text-xs text-muted-foreground tabular-nums">{count}</span>
            <button type="button" data-pick-shuffle onClick={shuffle} aria-label="Shuffle, show other ideas"
              className="inline-flex h-7.5 items-center gap-1.5 rounded-full px-2.75 text-chip font-medium text-foreground-3 transition-colors duration-200 hover:bg-fill hover:text-foreground">
              <Icon name="pick_shuffle" size={14} />
              Shuffle
            </button>
          </>
        )}
      </div>

      <div data-pick-fan inert={held !== null} className={cn(FAN_BOX, 'transition-opacity duration-300', held !== null && 'pointer-events-none')} style={{ opacity }}>
        <div aria-hidden="true" className={FAN_FLOOR} />
        {set.map((c, i) => {
          const d = i - (set.length - 1) / 2
          const nav = navigates(c)
          const isHot = hot === i && drag === null
          const dragged = drag?.i === i
          const start = `translateX(${d * 40}px) translateY(-200px) scale(.55)`
          let transform = restAt(d, gap)
          let op = 1
          let transition = reduce ? 'none' : 'transform .6s cubic-bezier(.2,.8,.2,1), opacity .4s'
          let z = 10 - Math.abs(Math.round(d))
          if (phase === 'gather') { transform = start; op = 0; transition = 'transform .26s ease-in, opacity .2s' }
          else if (phase === 'in' || back === i) { transform = start; op = 0; transition = 'none' }
          else if (absorb === i) { transform = `translateX(${d * 60}px) translateY(-230px) scale(.3)`; op = 0; transition = 'transform .42s cubic-bezier(.5,0,.75,0), opacity .42s'; z = 40 }
          else if (dragged) {
            transform = dragAt(d, gap, drag.dx, drag.dy, reduce)
            transition = 'none'
            z = 40
          } else if (isHot) {
            if (!reduce) transform = `translateX(${d * gap}px) translateY(-14px) rotate(0deg) scale(1.03)`
            z = 30
          }
          // A card reached by the keyboard sits over its neighbours, so its words and focus ring show whole.
          if (focused === i && z < 30) z = 30
          const lit = (dragged && armed) || isHot
          const routine = c.kind === 'routine'
          const brand = routine || c.kind === 'connect'
          const logo = (c.kind === 'lead' || nav) && c.tool !== null
          const tile = TILE[routine ? 'repeat' : c.icon ?? 'spark']
          return (
            <div key={i} data-pick-slot className={FAN_PLACE}
              style={{ transform, opacity: op, zIndex: z, transition, transitionDelay: `${phase === 'deal' ? i * DEAL_STAGGER : 0}ms` }}>
              <CardFace asChild lifted={dragged || isHot}>
                <button type="button" data-pick-card={c.kind} aria-describedby={`${ids}-${i}`}
                  onClick={(e: ReactMouseEvent) => {
                    // A drag's release clicks too; a keyboard press (detail 0) is always a press.
                    const fromDrop = dropped.current && e.detail !== 0
                    dropped.current = false
                    if (!fromDrop) act(c)
                  }}
                  onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setFocused(i) }}
                  onBlur={() => setFocused(f => (f === i ? -1 : f))}
                  onPointerDown={down(i)} onPointerMove={move(i, c)} onPointerUp={up(i, c)} onPointerCancel={cancel}
                  onPointerEnter={() => { if (drag === null) setHot(i) }} onPointerLeave={() => { if (drag === null) setHot(h => (h === i ? -1 : h)) }}
                  className={cn('absolute inset-0 flex touch-none flex-col overflow-hidden rounded-pick border-0 px-4 pt-4 pb-3.5 text-left transition-shadow duration-350 focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-brand',
                    nav ? 'cursor-pointer' : dragged ? 'cursor-grabbing' : 'cursor-grab')}>
                  {(brand || c.kind === 'fix') && <span aria-hidden="true" className={cn('pointer-events-none absolute inset-0', brand ? 'bg-pick-brand' : 'bg-pick-warning')} />}
                  {/* The card's name is its own words, "<tag>: <question>" (axe's label-in-name); the fact describes it, the rest is drawing.
                      The colon is inline and clear: a hidden one taken out of the flow would put a space before it in the name. */}
                  <span className="relative flex items-center gap-1.75">
                    {logo
                      ? <PickLogos card={c} details={ctx.data.tools.details} />
                      : (
                        <span aria-hidden="true" className={cn('grid size-5.5 flex-none place-items-center rounded-sm', routine ? 'bg-brand-tint text-brand-text' : 'bg-fill text-foreground-3')}>
                          <Icon name={tile} size={13} weight={MARK_WEIGHT} />
                        </span>
                      )}
                    <span data-pick-tag className={cn('flex-1 text-chip font-medium', brand ? 'text-brand-text' : c.kind === 'fix' ? 'text-warning-text' : 'text-foreground-3')}>{c.tag}<span className="opacity-0 select-none">:</span></span>
                    {!nav && <Icon name="pick_grip" size={14} className="text-faint" />}
                  </span>
                  <span data-pick-question className="relative mt-3 text-lg leading-pick font-semibold tracking-pick text-foreground">{c.question}</span>
                  <span aria-hidden="true" className="flex-1" />
                  <span id={`${ids}-${i}`} aria-hidden="true" className="relative text-chip leading-menu text-foreground-3">{c.fact}</span>
                  <span aria-hidden="true" className="relative mt-2.5 flex items-center border-t border-border pt-2.5 text-xs text-muted-foreground">
                    <span className={cn('flex-1', nav ? 'font-semibold text-foreground' : 'text-muted-foreground')}>{timeOf(c, name, isPaused)}</span>
                    <span className={cn('grid size-7 place-items-center rounded-full transition-colors duration-250', lit || nav ? 'bg-primary text-primary-foreground' : 'bg-fill text-foreground-3')}>
                      <Icon name={nav ? 'pick_right' : 'pick_up'} size={14} weight={MARK_WEIGHT} />
                    </span>
                  </span>
                </button>
              </CardFace>
            </div>
          )
        })}
      </div>

      <div data-pick-hint aria-live="polite" className={FAN_HINT} style={{ opacity: hintOpacity }}>{hintOf(held, filled)}</div>
    </div>
  )
}
