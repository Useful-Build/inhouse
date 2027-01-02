// Today's finding cards on a computer: a 3D ring of slab cards (the front one facing the person, the rest round a cylinder
// behind it), the dock of actions under it and one line that counts or offers Undo. To do and Handled today are the same
// ring: a handled card wears a stamp in its band's place, and its dock brings it back. Built from the approved board: 400 x 388 cards, 40° apart on a 590px radius, under one 1800px perspective; a narrow page draws the ring smaller round a front card that
// keeps its size (index.css). A side card is
// dimmed by a veil in the page's colour, never by opacity (that flattens the 3D scene). Only the front card is exposed to
// a screen reader and the keyboard; a side card is one click to bring to the front.
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { AgentData, Problem } from '../../agent'
import { citedFound, factsOf, foundView, sourceRef } from '../../../shared/today-cards'
import { daysBefore, fmtNearDay, fmtTime, type Display } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { useCtx, useUi } from '../../state/store'
import { bandOfCard, listWords, MORNING_CHECK } from '../../state/today'
import { checkClock, freshnessOf, STATE_WORD, toolName, type HandledCard } from '../../state/today-day'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { CardFace, Icon, LogoTile } from '../../ui'
import { cn } from '@/lib/utils'
import { prefersReducedMotion } from '../chat/reveal'
import { fitCardLines } from './card-lines'
import { HANDLED_VEIL, leadOf, nearestAngle, offsetOf, spreadOf, STEP, veilOf } from './ring'
import { useRingDrag, type Ring } from './ring-state'
import { BAND_LOOK, STATE_LOOK } from './bands'
import { SMALL_LABEL } from './small-label'
import { NoteHouse } from './NoteHouse'
import { ToolLogos } from './ToolLogos'
import { DockButton, DockDivider, PutOff, type DockAction } from './dock'
import { CardRoom } from './StockChart'

/** The pointer's tilt on the front card: ±3.5° round Y and ±2.5° round X, with the sheen where the pointer is. */
interface Tilt { x: number; y: number; sheenX: number; sheenY: number }

export function TodayRing({ ring, cards, handled = null, composing, flash, traces, why = null, onHow = ring.flip, dock, hint }: {
  ring: Ring
  /** The cards, in the ring's order (`ring.ids`). */
  cards: Problem[]
  /** Handled today: how each card was handled, in the same order. */
  handled?: HandledCard[] | null
  /** The composer is open: the ring makes room and the line under it folds away. */
  composing: boolean
  /** A card an Undo just brought back: its edge lights up once. */
  flash: string | null
  /** This person may read the check's steps. */
  traces: boolean
  /** The front card's back while it asks why it isn't a problem; null for how it was found. */
  why?: ReactNode
  /** The front card's How I found this was pressed. */
  onHow?: () => void
  /** The front card's actions, between the two arrows. */
  dock: ReactNode
  /** The line under the dock. */
  hint: ReactNode
}) {
  const n = cards.length
  const [tilt, setTilt] = useState<Tilt | null>(null)
  // Each card's last angle, so a card that wraps round takes the nearest equal angle and goes round the back. Kept as the
  // previous render's answer: when a card's angle moves, it's stored before the browser paints.
  const [angles, setAngles] = useState<ReadonlyMap<string, number>>(() => new Map())
  const placed = cards.map((p, i) => {
    const d = offsetOf(i, ring.front, n)
    return { p, d, angle: nearestAngle((ring.pos + d) * STEP, angles.get(p.id)) }
  })
  if (placed.some(c => angles.get(c.p.id) !== c.angle)) setAngles(new Map([...angles, ...placed.map(c => [c.p.id, c.angle] as const)]))

  // A flip by keyboard: focus goes to the front card's button on the side now showing (the other side's is out of reach).
  // Only for a flip of the same card from inside it: a turn also unflips, and focus on the stage stays there.
  const stage = useRef<HTMLDivElement>(null)
  const before = useRef({ id: ring.frontId, flipped: ring.flipped })
  useEffect(() => {
    const was = before.current
    before.current = { id: ring.frontId, flipped: ring.flipped }
    if (was.flipped === ring.flipped || was.id !== ring.frontId) return
    const el = stage.current
    if (!el || el === document.activeElement || !el.contains(document.activeElement)) return
    el.querySelector<HTMLElement>(ring.flipped ? '[data-front] [data-ring-back] [data-ring-flip]' : '[data-front] [data-ring-front-face] [data-ring-flip]')?.focus()
  }, [ring.flipped, ring.frontId])

  const pointer = useRingDrag(ring)
  // A drag takes over from the tilt: once it ends, the card settles from flat, not from a tilt left over from before it.
  if (ring.dragging && tilt) setTilt(null)
  const hot = tilt !== null && !ring.dragging && !ring.flipped
  const onTilt = (e: PointerEvent<HTMLElement>) => {
    if (ring.dragging || ring.flipped || prefersReducedMotion()) return
    const r = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height
    setTilt({ x: (x - 0.5) * 7, y: (0.5 - y) * 5, sheenX: Math.round(x * 100), sheenY: Math.round(y * 100) })
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'ArrowLeft') { e.preventDefault(); ring.turn(-1) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); ring.turn(1) }
  }

  return (
    <>
      <div data-today-ring data-composing={composing || undefined} className="origin-top today-lift">
        <div ref={stage} tabIndex={0} role="group" aria-label={`${handled ? 'Handled cards' : 'Findings'} ring. Use the left and right arrow keys to turn it.`} data-ring-stage onKeyDown={onKey} {...pointer}
          className={cn('group/stage relative h-113 touch-pan-y orbit-stage select-none focus-visible:outline-none', ring.dragging ? 'cursor-grabbing' : 'cursor-grab')}>
          <div aria-hidden="true" className="pointer-events-none absolute top-98 left-1/2 h-19 w-230 -translate-x-1/2 orbit-floor" />
          <div className={cn('absolute inset-x-0 top-6.5 mx-auto h-97 w-100 orbit-ring transform-3d', !ring.dragging && 'orbit-turn')}
            style={{ '--ring-turn': `${-ring.pos * STEP + ring.drag}deg` } as CSSProperties}>
            {placed.map(({ p, d, angle }, i) => {
              const isFront = d === 0
              const lean = isFront && hot && tilt ? tilt : { x: isFront && ring.flipped ? 180 : 0, y: 0 }
              return (
                <article key={p.id} data-finding={p.id} data-front={isFront || undefined} aria-label={isFront ? p.title : undefined} aria-hidden={isFront ? undefined : true}
                  onPointerMove={isFront ? onTilt : undefined} onPointerLeave={isFront ? () => setTilt(null) : undefined}
                  className={cn('absolute inset-0 orbit-card transform-3d', isFront && hot ? 'orbit-tilt' : 'orbit-move')}
                  style={{ '--card-angle': `${angle}deg`, '--card-spread': spreadOf(d + ring.drag / STEP), '--card-lean-x': `${lean.y}deg`, '--card-lean-y': `${lean.x}deg` } as CSSProperties}>
                  <CardFront p={p} handled={handled?.[i] ?? null} flash={flash === p.id} isFront={isFront} side={!isFront && Math.abs(d) <= 2} veil={veilOf(d * STEP + ring.drag, handled && !isFront ? HANDLED_VEIL : 0)} flipped={ring.flipped}
                    sheen={isFront && hot ? tilt : null} onFlip={onHow} onFocus={() => ring.goTo(p.id)} />
                  {isFront && (why === null ? <CardBack p={p} traces={traces} flipped={ring.flipped} onFlip={ring.flip} /> : <BackFace flipped={ring.flipped} data-ring-why>{why}</BackFace>)}
                </article>
              )
            })}
          </div>
        </div>

        <div className="flex items-center justify-center gap-3">
          <DockArrow label="Turn back" icon="chevron_left" disabled={n < 2} onClick={() => ring.turn(-1)} />
          <div role="toolbar" aria-label="Card actions" className="flex items-center gap-1 rounded-full bg-ring-dock p-1.5 shadow-slab backdrop-blur-md">
            {dock}
          </div>
          <DockArrow label="Turn on" icon="chevron_right" disabled={n < 2} onClick={() => ring.turn(1)} />
        </div>
      </div>
      <div aria-live="polite" data-ring-hint inert={composing || undefined} className={cn('flex items-center justify-center gap-2.5 overflow-hidden text-sm text-muted-foreground today-fold', composing ? 'h-0 opacity-0' : 'h-8 opacity-100')}>
        {hint}
      </div>
    </>
  )
}

// What a card's fix says and offers loads with the first card that has one (FixCard.tsx), outside Today's first load. Until
// then the card keeps its suggestion and the dock its height.
const loadFix = () => import('./FixCard')
const FixNote = lazy(() => loadFix().then(m => ({ default: m.FixNote })))
const FinishedFacts = lazy(() => loadFix().then(m => ({ default: m.FinishedFacts })))
// The sum on the back of a card to reorder.
const ReorderSum = lazy(() => import('./ReorderSum').then(m => ({ default: m.ReorderSum })))
const FixDock = lazy(() => loadFix().then(m => ({ default: m.FixDock })))

/** Whether the server said anything about this card's fix: one open, or what its button can do. */
const hasFix = (fixes: AgentData['todayFixes'], id: string): boolean => Object.hasOwn(fixes.open, id) || Object.hasOwn(fixes.can, id)

/** The front card's dock: with a button or a fix, that one's; else the plain one. */
export function CardDock({ p, ...dock }: { p: Problem; asked: boolean; why: boolean; onAct: (kind: DockAction) => void; onAsk: () => void }) {
  return hasFix(useCtx().data.todayFixes, p.id) ? <Suspense fallback={<span className="h-10.5 w-100" />}><FixDock p={p} {...dock} /></Suspense> : <TodoDock {...dock} />
}

/** The dock for a card to do: Tomorrow, Not a problem, Done, and Ask Inhouse (`asked`: it's in the composer now), which steps out while the card asks why (`why`). */
function TodoDock({ asked, why, onAct, onAsk }: { asked: boolean; why: boolean; onAct: (kind: DockAction) => void; onAsk: () => void }) {
  return (
    <>
      <PutOff why={why} onAct={onAct} />
      {!why && <><DockDivider />
      <button type="button" data-ring-ask onClick={onAsk}
        className={cn('flex h-10.5 items-center gap-1.75 rounded-full px-4.5 font-semibold transition hover:opacity-86',
          asked ? 'bg-brand-tint text-brand-text' : 'bg-primary text-primary-foreground')}>
        {asked ? 'In the composer' : 'Ask Inhouse'}
      </button></>}
    </>
  )
}

/** The dock for a handled card: how and when, its task when it was asked about, and the way back. */
export function HandledDock({ card, onBack }: { card: HandledCard; onBack: () => void }) {
  const { chatId } = card
  return (
    <>
      <span data-dock-note className="pr-2.5 pl-3 text-sm whitespace-nowrap text-muted-foreground">{card.state === 'snoozed' ? 'Snoozed' : STATE_WORD[card.state]} at {fmtTime(card.at, display())}</span>
      {chatId !== null && <DockButton onClick={() => useUi.getState().openChat(chatId)}>Open task</DockButton>}
      {!card.result && <button type="button" data-ring-back-to-do onClick={onBack} className="flex h-10.5 items-center gap-1.75 rounded-full bg-primary px-4.5 font-semibold whitespace-nowrap text-primary-foreground transition hover:opacity-86">
        <Icon name="undo" size={15} />Bring back to To do
      </button>}
    </>
  )
}

/** A card's mark when a later check found it, or moved it to Now. */
function FreshChip({ kind, time }: { kind: 'new' | 'up'; time: string }) {
  const tip = kind === 'new' ? `New since the ${time} check` : `Moved to Now at the ${time} check`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span data-fresh={kind} className={cn('inline-flex h-5.5 flex-none items-center gap-1.25 rounded-sm px-2 text-xs font-semibold whitespace-nowrap', kind === 'new' ? 'bg-brand-tint text-brand-text' : 'bg-destructive-tint text-destructive-text')}>
          <span aria-hidden="true" className="size-1.25 rounded-full bg-current" />{kind === 'new' ? 'New' : 'Moved Up'}<span className="sr-only">. {tip}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The card's detail is the one thing that gives way when the card is full (a long title, a value on two or three lines):
 * card-lines.ts shares the lines, again whenever the card's sizes change.
 */
function wholeLines(el: HTMLParagraphElement | null) {
  if (!el || typeof ResizeObserver === 'undefined') return
  const watch = new ResizeObserver(() => fitCardLines(el, el.parentElement?.querySelectorAll<HTMLElement>('[data-fact-value]') ?? [], el.parentElement?.querySelector<HTMLElement>('[data-card-chart]')))
  watch.observe(el)
  // The spare room under the facts grows when a title or a value gets shorter, which leaves the detail's own size as it was.
  const room = el.parentElement?.querySelector('[data-card-room]')
  if (room) watch.observe(room)
  return () => watch.disconnect()
}

/** A fact's value on up to three lines, two on a card with no room for the third; one still cut off says itself in full on hover. */
function FactValue({ value, warn }: { value: string; warn: boolean }) {
  const el = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <Tooltip open={open} onOpenChange={next => setOpen(next && el.current !== null && el.current.scrollHeight > el.current.clientHeight)}>
      <TooltipTrigger asChild>
        <div ref={el} data-fact-value className={cn('mt-0.75 line-clamp-3 text-base font-medium tracking-stat wrap-break-word tabular-nums', warn && 'text-warning-text')}>{value}</div>
      </TooltipTrigger>
      <TooltipContent>{value}</TooltipContent>
    </Tooltip>
  )
}

/** A card's front: its band (or how it was handled), what's new about it, its area and tools, the title, detail and facts, the number it leads with and its clock, the suggestion. */
function CardFront({ p, handled, flash, isFront, side, veil, flipped, sheen, onFlip, onFocus }: {
  p: Problem; handled: HandledCard | null; flash: boolean; isFront: boolean; side: boolean; veil: number; flipped: boolean; sheen: Tilt | null; onFlip: () => void; onFocus: () => void
}) {
  const d = display()
  const ctx = useCtx()
  const band = BAND_LOOK[bandOfCard(p)]
  const mark = handled ? { label: STATE_LOOK[handled.state].stamp, look: SMALL_LABEL } : { label: band.label, look: cn('rounded-sm px-2 text-xs font-semibold', band.chip) }
  const fresh = freshnessOf(ctx, p.id, d)
  const isNew = fresh?.kind === 'new'
  const clock = isNew ? `Found at ${fresh.time}` : p.due
  const facts = p.facts ?? factsOf(p.found) ?? []
  const lead = leadOf(p, d)
  const note = (
    <div className="relative mt-2.5 flex gap-2.25 rounded-ring-note bg-muted px-3 py-2.5 text-sm leading-body text-foreground-2">
      <NoteHouse /><span>{p.next}</span>
    </div>
  )
  const sheenStyle = { '--sheen-x': `${sheen?.sheenX ?? 50}%`, '--sheen-y': `${sheen?.sheenY ?? 0}%`, opacity: sheen ? 1 : 0 } as CSSProperties
  return (
    <CardFace data-ring-front-face inert={(isFront && flipped) || undefined} aria-hidden={(isFront && flipped) || undefined}
      className={cn('absolute inset-0 flex flex-col overflow-hidden rounded-slab pt-5.5 pr-5.5 pb-5 pl-6 backface-hidden', isFront && 'group-focus-visible/stage:shadow-ring-front', flash && 'today-flash')}>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 orbit-sheen orbit-fade" style={sheenStyle} />
      <div className="relative flex items-center gap-1.75">
        <span data-band-chip className={cn('inline-flex h-5.5 flex-none items-center whitespace-nowrap', mark.look)}>{mark.label}</span>
        {/* A handled card's stamp says where it stands: what was new about it no longer matters. */}
        {fresh && !handled && <FreshChip {...fresh} />}
        <span className="ellipsis min-w-0 flex-1 text-sm font-medium text-foreground-3">{p.area}</span>
        {/* The tools sit on the button that shows them, and nowhere else on the card. */}
        {(p.sources.length > 0 || p.found.length > 0 || p.rule) && <button type="button" data-ring-flip tabIndex={isFront ? undefined : -1} onClick={onFlip}
          aria-label={p.logos.length > 0 ? `How I found this, from ${listWords(p.logos.map(k => toolName(ctx, k)))}` : undefined}
          className="-mr-2 flex h-7.5 flex-none items-center gap-1.75 rounded-full pr-2.25 pl-1.5 text-note font-medium whitespace-nowrap text-foreground-3 transition-colors hover:bg-fill">
          <ToolLogos tools={p.logos} />How I found this
        </button>}
      </div>
      <h2 className="relative m-0 mt-3.5 card-chart:mt-2.5 text-today-heading leading-ring-title font-semibold tracking-stat">{p.title}</h2>
      {handled?.result ? <Suspense fallback={null}><FinishedFacts result={handled.result} by={handled.by} /></Suspense>
        : <p ref={wholeLines} data-card-detail className="relative m-0 mt-1.5 card-chart:mt-1 line-clamp-3 text-today-lead leading-body text-foreground-3">{p.sub}</p>}
      {facts.length > 0 && (
        <div className="relative mt-3.5 card-chart:mt-2.5 grid grid-cols-3 border-y border-border">
          {facts.map((f, j) => (
            // The two rows are the strip's own: the label row is as tall as the longest label, and the values line up.
            <div key={f.label} className={cn('row-span-2 grid min-w-0 grid-rows-subgrid gap-0 py-2.5 pr-2.5 card-chart:py-1.5', j > 0 && 'pl-3', j < 2 && 'border-r border-border')}>
              <div data-fact-label className="line-clamp-2 text-xs leading-tight text-muted-foreground">{f.label}</div>
              <FactValue value={f.value} warn={p.reorder !== undefined && f.tone === 'bad'} />
            </div>
          ))}
        </div>
      )}
      {handled?.result ? <div data-card-room className="min-h-2 flex-1" /> : <CardRoom p={p} />}
      <div className="relative flex items-baseline justify-between gap-2.5">
        {/* One line of text, so a screen reader hears the number with its words; words too long to fit beside the clock go under the number whole. */}
        {lead && (
          <p data-card-lead className="m-0 min-w-0 text-today-lead font-medium text-foreground-3">
            <span className="text-today-display leading-none font-semibold tracking-stat text-foreground tabular-nums">{lead.figure}</span>{' '}<span className="inline-block">{lead.words}</span>
          </p>
        )}
        {clock && (
          <span data-clock className={cn('ml-auto inline-flex flex-none items-center gap-1.5 text-note font-medium whitespace-nowrap', isNew ? 'text-brand-text' : band === BAND_LOOK.now ? 'text-warning-text' : 'text-muted-foreground')}>
            <Icon name="schedule" size={13} />{clock}
          </span>
        )}
      </div>
      {!handled?.result && <Suspense fallback={note}>{!handled && hasFix(ctx.data.todayFixes, p.id) ? <FixNote p={p} front={isFront} /> : note}</Suspense>}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-today-wall orbit-veil" style={{ opacity: veil }} />
      {side && <button type="button" tabIndex={-1} aria-label={`Turn to: ${p.title}`} onClick={onFocus} className="absolute inset-0 cursor-pointer" />}
    </CardFace>
  )
}

/** "Read 214 orders since Nov 1": what a source's line says was read, as a sentence. */
const readLine = (text: string): string => (/^\d/.test(text) ? `Read ${text}` : text.charAt(0).toUpperCase() + text.slice(1))

/** When the card was first found, by its check's time today, else by its day. */
const firstFound = (at: Problem['draftedAt'], clock: string, d: Display): string => {
  const days = daysBefore(at, nowOf(), d)
  return days === 0 ? `First found at the ${clock} check.` : days === 1 ? 'First found yesterday.' : `First found ${fmtNearDay(at, nowOf(), d)}.`
}

/**
 * The back's middle. A long one fades at the bottom while there's more below (`scroll-fade-b`), and takes a tab stop so
 * the keys can scroll it; one that fits has neither.
 */
function BackScroll({ children }: { children: ReactNode }) {
  const [over, setOver] = useState(false)
  const watch = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return
    const sizes = new ResizeObserver(() => setOver(el.scrollHeight > el.clientHeight))
    sizes.observe(el)
    for (const child of el.children) sizes.observe(child)
    return () => sizes.disconnect()
  }, [])
  return (
    <div ref={watch} data-back-scroll tabIndex={over ? 0 : undefined} role={over ? 'group' : undefined} aria-label={over ? 'What I found' : undefined}
      className="-mx-2 mt-2 min-h-0 flex-1 scroll-fade-b overflow-y-auto overscroll-contain px-2 pb-1 focus-visible:-outline-offset-2">
      {children}
    </div>
  )
}

/** The far side of the front card, out of reach while the card faces the person. */
function BackFace({ flipped, children, ...data }: { flipped: boolean; children: ReactNode; 'data-ring-back'?: boolean; 'data-ring-why'?: boolean }) {
  return (
    <CardFace {...data} inert={!flipped || undefined} aria-hidden={!flipped || undefined}
      className="absolute inset-0 flex rotate-y-180 flex-col overflow-hidden rounded-slab pt-5 pr-5.5 pb-4.5 pl-6 backface-hidden group-focus-visible/stage:shadow-ring-front">
      {children}
    </CardFace>
  )
}

/** The front card's back: every source it read, the rule that found it, what the check saw, when, and the check's report. */
function CardBack({ p, traces, flipped, onFlip }: { p: Problem; traces: boolean; flipped: boolean; onFlip: () => void }) {
  const d = display()
  const ctx = useCtx()
  const fresh = freshnessOf(ctx, p.id, d)
  const { trace, runChatId } = p
  const found = foundView(p.found, p.sources)
  const cited = citedFound(p.found, p.sources)
  const act = 'inline-flex h-8.5 items-center gap-1.5 rounded-full px-3 text-sm transition-colors hover:bg-fill'
  return (
    <BackFace flipped={flipped} data-ring-back>
      <div className="flex items-center gap-2">
        <span className={cn('flex-1', SMALL_LABEL)}>How I found this</span>
        <button type="button" data-ring-flip onClick={onFlip} className="-mr-2 h-7.5 rounded-full px-2.5 text-note font-medium text-foreground-3 transition-colors hover:bg-fill">Back to the card</button>
      </div>
      {/* Many sources or rows scroll here, so the footer always shows. */}
      <BackScroll>
        {p.reorder ? <Suspense fallback={null}><ReorderSum reorder={p.reorder} /></Suspense> : (
          <>
            {p.sources.map((s, i) => {
              const label = s.name.includes(' · ') ? s.name : `${s.name} · ${p.area}`
              const ref = sourceRef(s, i, label, cited)
              return (
                <div key={`${s.n} ${s.name}`} data-source-row className="flex items-center gap-2.5 border-b border-border py-1.75">
                  {/* A source that can't say which tool it came from wears all of the card's. */}
                  {s.logo ? <LogoTile k={s.logo} size="source" /> : <ToolLogos tools={p.logos} />}
                  <div className="min-w-0 flex-1">
                    <div className="text-base font-semibold">{ref ? `${label} · ${ref}` : label}</div>
                    {s.text && <div className="text-note text-muted-foreground">{readLine(s.text)}</div>}
                  </div>
                </div>
              )
            })}
            {p.rule && (
              <div className="mt-2.5 rounded-xl border border-border px-3 py-2.25 text-sm leading-body text-foreground-2">
                <span className="text-muted-foreground">The rule:</span> {p.rule}
              </div>
            )}
            {'rows' in found
              ? found.rows.length > 0 && (
                <dl className="m-0 mt-1.5">
                  {found.rows.map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-3 border-b border-border px-0.5 py-2 text-sm">
                      <dt className="text-foreground-3">{k}</dt><dd className="m-0 font-medium tracking-stat tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
              )
              : found.text !== '' && <p className="m-0 mt-1.5 text-sm leading-body text-foreground-2">{found.text}</p>}
          </>
        )}
      </BackScroll>
      <p data-found-line className="m-0 mt-2.5 text-note leading-body text-muted-foreground">
        {firstFound(p.draftedAt, checkClock(ctx, p.draftedAt, d), d)}{fresh?.kind === 'up' && ` Moved to Now at the ${fresh.time} check.`} Read only, nothing was changed.
      </p>
      {(runChatId || (traces && trace)) && (
        <div className="mt-2.5 flex items-center gap-1.5">
          {runChatId && <a href={`#/routines/${MORNING_CHECK}/runs/${encodeURIComponent(runChatId)}`} className={cn(act, 'border border-input font-semibold text-foreground')}>Open check report<Icon name="arrow_forward" size={13} /></a>}
          {traces && trace && <button type="button" onClick={() => useUi.getState().openTrace(trace)} className={cn(act, 'font-medium text-foreground-3')}>Steps</button>}
        </div>
      )}
    </BackFace>
  )
}

function DockArrow({ label, icon, disabled, onClick }: { label: string; icon: string; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
      className="grid size-11 place-items-center rounded-full bg-ring-dock shadow-slab transition-colors hover:bg-fill disabled:pointer-events-none disabled:opacity-50">
      <Icon name={icon} size={16} />
    </button>
  )
}
