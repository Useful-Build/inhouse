// Today's finding cards on a computer: a 3D ring of slab cards (the front one facing the person, the rest round a cylinder
// behind it), the dock of actions under it and one line that counts, offers Undo or says a question went. Built from the
// approved board (Final): 400 x 388 cards, 40° apart on a 590px radius, under one 1800px perspective. A side card is
// dimmed by a veil in the page's colour, never by opacity (that flattens the 3D scene). Only the front card is exposed to
// a screen reader and the keyboard; a side card is one click to bring to the front.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { Problem } from '../../agent'
import { factsOf } from '../../../shared/today-cards'
import { fmtMoney, fmtTime, hasAmount } from '../../lib/format'
import { display } from '../../state/display'
import { bandOfCard } from '../../state/today'
import { CardFace, Icon, LogoTile } from '../../ui'
import { cn } from '@/lib/utils'
import { prefersReducedMotion } from '../chat/reveal'
import { nearestAngle, offsetOf, RADIUS, STEP, veilOf } from './ring'
import { useRingDrag, type Ring } from './ring-state'
import { BAND_LOOK } from './bands'

export type DockAction = 'done' | 'snoozed' | 'dismissed'
/** What the line under the ring says once a question went from Today's composer (its chat starts in the background). */
export const SENT_HINT = 'Asked. The answer opens in a new chat.'

/** The pointer's tilt on the front card: ±3.5° round Y and ±2.5° round X, with the sheen where the pointer is. */
interface Tilt { x: number; y: number; sheenX: number; sheenY: number }

export function TodayRing({ ring, cards, composing, picked, onAsk, onAct, last, onUndo, sent }: {
  ring: Ring
  /** The live cards, in the ring's order (`ring.ids`). */
  cards: Problem[]
  /** The composer is open: the ring makes room and the line under it folds away. */
  composing: boolean
  /** The card attached to the composer, if any. */
  picked: string | null
  onAsk: (p: Problem) => void
  onAct: (kind: DockAction) => void
  /** The last action, for its Undo ("Done: <title>."). */
  last: string | null
  onUndo: () => void
  /** A question about a card was sent from the composer. */
  sent: boolean
}) {
  const n = cards.length
  const front = cards[ring.front]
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
  const asked = front !== undefined && picked === front.id

  return (
    <>
      <div className={cn('origin-top today-lift', composing && '-mb-8.5 -translate-y-3.5 scale-94')}>
        <div ref={stage} tabIndex={0} role="group" aria-label="Findings ring. Use the left and right arrow keys to turn it." data-ring-stage onKeyDown={onKey} {...pointer}
          className={cn('group/stage relative h-115 touch-pan-y orbit-stage select-none focus-visible:outline-none', ring.dragging ? 'cursor-grabbing' : 'cursor-grab')}>
          <div aria-hidden="true" className="pointer-events-none absolute top-98 left-1/2 h-19 w-230 -translate-x-1/2 orbit-floor" />
          <div className={cn('absolute inset-x-0 top-6.5 mx-auto h-97 w-100 transform-3d', !ring.dragging && 'orbit-turn')}
            style={{ transform: `translateZ(${-RADIUS}px) rotateY(${-ring.pos * STEP + ring.drag}deg)` }}>
            {placed.map(({ p, d, angle }) => {
              const isFront = d === 0
              const lean = isFront && hot && tilt ? ` rotateX(${tilt.y}deg) rotateY(${tilt.x}deg)` : ''
              const turned = isFront && ring.flipped ? ' rotateY(180deg)' : ''
              return (
                <article key={p.id} data-finding={p.id} data-front={isFront || undefined} aria-label={isFront ? p.title : undefined} aria-hidden={isFront ? undefined : true}
                  onPointerMove={isFront ? onTilt : undefined} onPointerLeave={isFront ? () => setTilt(null) : undefined}
                  className={cn('absolute inset-0 transform-3d', isFront && hot ? 'orbit-tilt' : 'orbit-move')}
                  style={{ transform: `rotateY(${angle}deg) translateZ(${RADIUS}px)${lean}${turned}` }}>
                  <CardFront p={p} isFront={isFront} side={!isFront && Math.abs(d) <= 2} veil={veilOf(d * STEP + ring.drag)} flipped={ring.flipped}
                    sheen={isFront && hot ? tilt : null} onFlip={ring.flip} onFocus={() => ring.goTo(p.id)} />
                  {isFront && <CardBack p={p} flipped={ring.flipped} onFlip={ring.flip} />}
                </article>
              )
            })}
          </div>
        </div>

        <div className="flex items-center justify-center gap-3">
          <DockArrow label="Turn back" icon="chevron_left" disabled={n < 2} onClick={() => ring.turn(-1)} />
          <div role="toolbar" aria-label="Card actions" className="flex items-center gap-1 rounded-full bg-ring-dock p-1.5 shadow-slab backdrop-blur-md">
            <DockButton onClick={() => onAct('snoozed')}><Icon name="dark_mode" size={15} />Tomorrow</DockButton>
            <DockButton onClick={() => onAct('dismissed')} className="text-foreground-3">Not a problem</DockButton>
            <DockButton onClick={() => onAct('done')}><Icon name="check" size={16} />Done</DockButton>
            <span aria-hidden="true" className="mx-1 h-6 w-px bg-border-strong" />
            <button type="button" data-ring-ask onClick={() => front && onAsk(front)}
              className={cn('flex h-10.5 items-center gap-1.75 rounded-full px-4.5 font-semibold transition hover:opacity-86',
                asked ? 'bg-brand-tint text-brand-text' : 'bg-primary text-primary-foreground')}>
              {asked ? 'In the composer' : 'Ask Inhouse'}
            </button>
          </div>
          <DockArrow label="Turn on" icon="chevron_right" disabled={n < 2} onClick={() => ring.turn(1)} />
        </div>
      </div>
      <div aria-live="polite" data-ring-hint inert={composing || undefined} className={cn('flex items-center justify-center gap-2.5 overflow-hidden text-sm text-muted-foreground today-fold', composing ? 'h-0 opacity-0' : 'h-8 opacity-100')}>
        {last !== null ? (
          <>
            <span className="animate-step-in motion-reduce:animate-none">{last}</span>
            <button type="button" onClick={onUndo} className="p-1 font-semibold text-foreground-2 transition-colors hover:text-foreground">Undo</button>
          </>
        ) : <span>{sent ? SENT_HINT : `${ring.front + 1} of ${n}. Drag to spin, or use the arrow keys.`}</span>}
      </div>
    </>
  )
}

/** A card's front: band, area, tool, "How I found this", the title, detail and facts, the amount and its clock, the suggestion. */
function CardFront({ p, isFront, side, veil, flipped, sheen, onFlip, onFocus }: {
  p: Problem; isFront: boolean; side: boolean; veil: number; flipped: boolean; sheen: Tilt | null; onFlip: () => void; onFocus: () => void
}) {
  const d = display()
  const band = BAND_LOOK[bandOfCard(p)]
  const facts = p.facts ?? factsOf(p.found) ?? []
  const amount = hasAmount(p.cost) ? fmtMoney(p.cost, d, { cents: 'always' }) : null
  const sheenStyle = { '--sheen-x': `${sheen?.sheenX ?? 50}%`, '--sheen-y': `${sheen?.sheenY ?? 0}%`, opacity: sheen ? 1 : 0 } as CSSProperties
  return (
    <CardFace data-ring-front-face inert={(isFront && flipped) || undefined} aria-hidden={(isFront && flipped) || undefined}
      className={cn('absolute inset-0 flex flex-col overflow-hidden rounded-slab pt-5.5 pr-5.5 pb-5 pl-6 backface-hidden', isFront && 'group-focus-visible/stage:shadow-ring-front')}>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 orbit-sheen orbit-fade" style={sheenStyle} />
      <div className="relative flex items-center gap-2">
        <span className={cn('inline-flex h-5.5 items-center rounded-sm px-2 text-2xs font-semibold tracking-band', band.chip)}>{band.label}</span>
        <span className="flex-1 text-sm font-medium text-foreground-3">{p.area}</span>
        {p.logos[0] && <LogoTile k={p.logos[0]} size="sm" />}
        <button type="button" data-ring-flip tabIndex={isFront ? undefined : -1} onClick={onFlip}
          className="-mr-2 flex h-7.5 items-center gap-1.5 rounded-full px-2.5 text-note font-medium text-foreground-3 transition-colors hover:bg-fill">
          <Icon name="info" size={14} />How I found this
        </button>
      </div>
      <h2 className="relative m-0 mt-3.5 text-today-heading leading-ring-title font-semibold tracking-stat">{p.title}</h2>
      <p className="relative m-0 mt-1.5 line-clamp-3 text-today-lead leading-body text-foreground-3">{p.sub}</p>
      {facts.length > 0 && (
        <div className="relative mt-4 grid grid-cols-3 border-y border-border">
          {facts.map((f, j) => (
            <div key={f.label} className={cn('min-w-0 py-2.75 pr-2.5', j > 0 && 'pl-3', j < 2 && 'border-r border-border')}>
              <div className="truncate text-xs text-muted-foreground">{f.label}</div>
              <div className="mt-1 truncate text-base font-medium tracking-stat tabular-nums">{f.value}</div>
            </div>
          ))}
        </div>
      )}
      <div className="min-h-3 flex-1" />
      <div className="relative flex items-baseline justify-between gap-2.5">
        <span className={cn('text-today-display font-semibold tracking-stat tabular-nums', amount ? 'text-foreground' : 'text-muted-foreground')}>{amount ?? 'Not priced'}</span>
        {p.due && (
          <span className={cn('inline-flex items-center gap-1.5 text-note font-medium', band === BAND_LOOK.now ? 'text-warning-text' : 'text-muted-foreground')}>
            <Icon name="schedule" size={13} />{p.due}
          </span>
        )}
      </div>
      <div className="relative mt-2.5 flex gap-2.25 rounded-ring-note bg-muted px-3 py-2.5 text-sm leading-body text-foreground-2">
        <Icon name="spark" size={14} className="mt-0.5 flex-none text-brand" /><span>{p.next}</span>
      </div>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-today-wall orbit-veil" style={{ opacity: veil }} />
      {side && <button type="button" tabIndex={-1} aria-label={`Turn to: ${p.title}`} onClick={onFocus} className="absolute inset-0 cursor-pointer" />}
    </CardFace>
  )
}

/** The front card's back: where it was found, the rule that found it, what the check saw, and that nothing was changed. */
function CardBack({ p, flipped, onFlip }: { p: Problem; flipped: boolean; onFlip: () => void }) {
  const d = display()
  const source = p.sources[0]
  const read = source?.text ? source.text.charAt(0).toUpperCase() + source.text.slice(1) : null
  return (
    <CardFace data-ring-back inert={!flipped || undefined} aria-hidden={!flipped || undefined}
      className="absolute inset-0 flex rotate-y-180 flex-col overflow-hidden rounded-slab pt-5.5 pr-5.5 pb-5 pl-6 backface-hidden group-focus-visible/stage:shadow-ring-front">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-caps font-semibold tracking-label-wide text-muted-foreground">HOW I FOUND THIS</span>
        <button type="button" data-ring-flip onClick={onFlip} className="-mr-2 h-7.5 rounded-full px-2.5 text-note font-medium text-foreground-3 transition-colors hover:bg-fill">Back to the card</button>
      </div>
      {source && (
        <div className="mt-3.5 flex items-center gap-2.5">
          {(source.logo ?? p.logos[0]) && <LogoTile k={(source.logo ?? p.logos[0])!} size="source" />}
          <div className="min-w-0">
            <div className="text-md font-semibold">{source.name}</div>
            {read && <div className="text-note text-muted-foreground">{read}</div>}
          </div>
        </div>
      )}
      {p.rule && (
        <div className="mt-3.5 rounded-xl border border-border px-3 py-2.5 text-sm leading-body text-foreground-2">
          <span className="text-muted-foreground">The rule:</span> {p.rule}
        </div>
      )}
      {/* Many rows scroll here, so the footer always shows. */}
      <dl className="m-0 mt-2 min-h-0 overflow-y-auto">
        {p.found.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 border-b border-border px-0.5 py-2.25 text-sm">
            <dt className="text-foreground-3">{k}</dt><dd className="m-0 font-medium tracking-stat tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex-1" />
      <div className="text-xs text-muted-foreground">Checked {fmtTime(p.draftedAt, d)}. Read only, nothing was changed.</div>
    </CardFace>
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

function DockButton({ onClick, className, children }: { onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick}
      className={cn('flex h-10.5 items-center gap-1.75 rounded-full px-3.5 font-medium transition-colors hover:bg-fill', className)}>
      {children}
    </button>
  )
}
