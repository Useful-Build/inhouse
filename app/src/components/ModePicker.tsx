// The mode picker in the message box: its button, and the one small switch the button opens. Fast, Smart and Expert sit
// side by side in the order of what they cost, with the picked one's line under them. Only the modes that are on are
// there; with one left there's nothing to pick, so its name stands alone.
import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import type { ComponentProps, KeyboardEvent } from 'react'
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import type { ThinkingMode } from '../agent/types'
import { Icon } from '../ui'
import { modePill } from './mode-pill'
import type { ModePill } from './mode-pill'

interface Props {
  /** The modes the team can use, strongest first (at least one). */
  modes: readonly ThinkingMode[]
  sel: string
  onPick: (id: string) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Where the button sits in the message box that opens; none in a task's own box, whose row places it. */
  place?: string
  menu: Pick<ComponentProps<typeof PopoverContent>, 'side' | 'collisionPadding' | 'onCloseAutoFocus'>
}

export function ModePicker({ modes, sel, onPick, open, onOpenChange, place, menu }: Props) {
  const label = modes.find(m => m.id === sel)?.label ?? ''
  const look = cn('flex flex-none items-center rounded-full text-sm whitespace-nowrap', place !== undefined
    ? cn('absolute h-8.5 gap-0.75 pr-2 pl-2.5 text-foreground-3 composer-morph', place)
    : 'h-8 gap-1 pr-2 pl-3 text-foreground-2')
  if (modes.length < 2) return <span data-composer-model className={look}><span className="sr-only">Model: </span>{label}</span>
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Model: ${label}`} data-composer-model className={cn(look, 'hover:bg-accent', open && 'bg-accent')}>
          {label}{place !== undefined ? <Icon name="expand_more" size={13} /> : <Icon name="expand_more" size={17} className="text-muted-foreground" />}
        </button>
      </PopoverTrigger>
      {/* Its right edge ends just inside the message box's own. */}
      <PopoverContent {...menu} align="end" alignOffset={-85} sideOffset={10} aria-label="Model"
        className="w-auto max-w-menu-mode rounded-composer-open px-1.75 pt-2 pb-2.5"
        onOpenAutoFocus={e => {
          if (!(e.currentTarget instanceof HTMLElement)) return
          const picked = e.currentTarget.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
          if (!picked) return
          e.preventDefault()
          picked.focus({ preventScroll: true })
        }}>
        <ModeSwitch modes={[...modes].reverse()} sel={sel} onPick={onPick} onDone={() => onOpenChange(false)} />
      </PopoverContent>
    </Popover>
  )
}

const WORD = 'flex h-full w-19.5 items-center justify-center'

/** The switch: drag the pill, press a word, or use the arrow keys, Home and End. Each picks at once; Enter closes. */
function ModeSwitch({ modes, sel, onPick, onDone }: { modes: readonly ThinkingMode[]; sel: string; onPick: (id: string) => void; onDone: () => void }) {
  const track = useRef<HTMLDivElement>(null), pill = useRef<HTMLSpanElement>(null), ink = useRef<HTMLSpanElement>(null), canvas = useRef<HTMLCanvasElement>(null)
  const moving = useRef<ModePill | null>(null)
  const line = useId()
  const picked = Math.max(0, modes.findIndex(m => m.id === sel))
  const latest = useRef({ modes, onPick })
  useEffect(() => { latest.current = { modes, onPick } })

  // Built again only when the words themselves change (an Admin turned one off while it was open).
  const words = modes.map(m => m.label).join('\n')
  useLayoutEffect(() => {
    if (!track.current || !pill.current || !ink.current || !canvas.current) return
    const made = modePill({ track: track.current, pill: pill.current, ink: ink.current, canvas: canvas.current }, words.split('\n'), picked,
      i => { const now = latest.current; now.onPick(now.modes[i]!.id) })
    moving.current = made
    return () => { made.stop(); moving.current = null }
  }, [words])
  useLayoutEffect(() => { moving.current?.go(picked) }, [picked])

  // Before the radios' own keys: theirs pick a moment after the press and only for the arrows, and do nothing on Enter.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const last = modes.length - 1
    const to = { ArrowRight: picked + 1, ArrowDown: picked + 1, ArrowLeft: picked - 1, ArrowUp: picked - 1, Home: 0, End: last }[e.key]
    if (to === undefined && e.key !== 'Enter') return
    e.preventDefault()
    if (to === undefined) { onDone(); return }
    const i = Math.max(0, Math.min(last, to))
    track.current?.querySelectorAll<HTMLElement>('[role="radio"]')[i]?.focus()
    onPick(modes[i]!.id)
  }

  return (
    <div className="flex flex-col items-center">
      <RadioGroupPrimitive.Root ref={track} data-mode-switch aria-label="Model" value={sel} onValueChange={onPick} onKeyDownCapture={onKey}
        className="relative flex h-8.5 cursor-pointer touch-none rounded-full bg-mode-track px-0.75 text-notice font-strong text-muted-foreground select-none has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring data-dragging:cursor-grabbing">
        {modes.map(m => (
          // A finger gets 44px of height to hit, 5px past the track each way.
          <RadioGroupPrimitive.Item key={m.id} value={m.id} aria-describedby={`${line}-${m.id}`}
            className={cn(WORD, 'relative cursor-pointer rounded-full transition-colors outline-none after:absolute after:inset-x-0 after:-inset-y-1.25 hover:text-foreground')}>
            {m.label}
          </RadioGroupPrimitive.Item>
        ))}
        {/* Real words in the picked colour ride inside the pill and stay still as it moves, so it uncovers them. */}
        <span ref={pill} aria-hidden="true" data-mode-pill className="pointer-events-none absolute top-0.75 left-0.75 h-7 w-19.5 overflow-hidden rounded-full bg-mode-pill shadow-mode-pill">
          <span ref={ink} className="absolute inset-y-0 left-0 flex text-foreground">
            {modes.map(m => <span key={m.id} className={cn(WORD, 'flex-none')}>{m.label}</span>)}
          </span>
        </span>
        <canvas ref={canvas} hidden aria-hidden="true" data-mode-glass className="pointer-events-none absolute -top-5 -left-5 max-w-none opacity-0" />
      </RadioGroupPrimitive.Root>
      <div className="grid px-2 pt-2.25 pb-px text-center text-chip text-muted-foreground">
        {modes.map(m => (
          <span key={m.id} id={`${line}-${m.id}`} aria-hidden={m.id !== sel || undefined}
            className={cn('col-start-1 row-start-1 transition-opacity motion-reduce:transition-none', m.id === sel ? 'duration-200 delay-90' : 'opacity-0 duration-90')}>
            {m.sub}
          </span>
        ))}
      </div>
    </div>
  )
}
