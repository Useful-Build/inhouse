// The card fan's empty room while New Task's tools are read or its chunk loads (and in the shell's frame on a reload):
// the label row's height (30px, Shuffle's, whether or not a set has it), the five card places on their soft floor and
// the hint line's height, so the cards land where the slots were and nothing above them moves. No store: the frame draws before the member is known.

export const CARD_W = 202
/** The board's spacing between card centres; a narrow window closes it up (PickFan measures the page). */
export const GAP = 206
const DROP = 12
const TILT = 1.8

/** A card's place at rest, `d` cards from the middle one (`translateY(|d| x 12px) rotate(d x 1.8deg)`). */
export const restAt = (d: number, gap: number) => `translateX(${d * gap}px) translateY(${Math.abs(d) * DROP}px) rotate(${d * TILT}deg)`
/** Its place while dragged: under the pointer, tilted with the drag and a little larger (reduced motion: no tilt or growth). */
export const dragAt = (d: number, gap: number, dx: number, dy: number, still: boolean) => still
  ? `translateX(${d * gap + dx}px) translateY(${Math.abs(d) * DROP + dy}px) rotate(${d * TILT}deg)`
  : `translateX(${d * gap + dx}px) translateY(${Math.abs(d) * DROP + dy}px) rotate(${Math.max(-12, Math.min(12, dx * 0.05))}deg) scale(1.06)`

/** The fan's box: 288px, 4px under the label row, with the floor 236px down. Cards sit 14px down, centred. */
export const FAN_BOX = 'relative mt-1 h-72 w-full'
export const FAN_FLOOR = 'absolute inset-x-1/25 top-59 h-14 rounded-full bg-pick-floor'
export const FAN_PLACE = 'absolute top-3.5 left-1/2 -ml-25.25 h-58 w-50.5'
export const FAN_HINT = 'mt-1.5 h-4.5 text-chip text-muted-foreground'

export function FanSlots({ gap = GAP }: { gap?: number }) {
  return (
    <div aria-hidden="true" data-fan-slots className="flex w-full flex-col items-center">
      <div className="flex min-h-7.5 w-full items-center text-sm">{' '}</div>
      <div className={FAN_BOX}>
        <div className={FAN_FLOOR} />
        {[-2, -1, 0, 1, 2].map(d => <div key={d} data-pick-slot className={`${FAN_PLACE} rounded-pick bg-fill/60`} style={{ transform: restAt(d, gap) }} />)}
      </div>
      <div className={FAN_HINT} />
    </div>
  )
}
