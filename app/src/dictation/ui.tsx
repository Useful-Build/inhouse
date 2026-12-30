// What dictation draws in the composer: the layer over the field, the line in the pill, the note beside the tools, the
// timer, the mic's face and the row over the field. It loads on the first press of the mic, with everything behind it.
import './dictation.css'
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type UIEvent } from 'react'
import { Button, Icon, IconButton } from '../ui'
import { InputGroupAddon } from '@/components/ui/input-group'
import { cn } from '@/lib/utils'
import { DICTATION_MODEL_SIZE } from '../../shared/dictation/model'
import type { DictationControl } from './control'
import { waterLine } from './rules'
import type { DictationView, SetupStep } from './view'

export { DictationControl } from './control'

const FULL_MS = 180
const LOADING_MS = 260
const SWELL_MS = 300
/** The download is most of the way. The rest is the model loading. */
const DOWNLOADED = 0.94
/** A little over the top, so the swell never shows at the end. */
const FULL = 1.06

/** `className` and `style` put it exactly over the field. */
export function Layer({ control, box, open, className, style }: { control: DictationControl; box: HTMLElement | null; open: boolean; className?: string; style?: CSSProperties }) {
  const ink = useRef<HTMLDivElement>(null)
  // While the box opens, the words already wrap as they will in the open field: its width less its own sides and the field's.
  useLayoutEffect(() => {
    const el = ink.current
    if (!el || !box || !open) return
    const fit = () => { el.style.width = `${box.clientWidth - 36}px` }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(box)
    return () => { watch.disconnect(); el.style.width = '' }
  }, [box, open])
  useLayoutEffect(() => { control.setInk(ink.current); return () => control.setInk(null) }, [control])
  const onScroll = (e: UIEvent<HTMLDivElement>) => { e.currentTarget.toggleAttribute('data-scrolled', e.currentTarget.scrollTop > 2) }
  return <div aria-hidden="true" data-dictation-view className={cn('dictation-view', className)} style={style} onScroll={onScroll}><div ref={ink} className="dictation-ink" /></div>
}

/** What was last here, so it can fade out with its words. */
function useLast<T>(now: T | null): T | null {
  const last = useRef<T | null>(null)
  useEffect(() => { if (now !== null) last.current = now }, [now])
  return now ?? last.current
}

export function Slot({ view, onDismiss }: { view: DictationView; onDismiss: () => void }) {
  const on = view.slot !== null
  const slot = useLast(view.slot)
  if (!slot) return null
  const problem = slot.kind === 'problem' ? slot.problem : null
  const words = slot.kind === 'problem' ? slot.problem.text : slot.text
  return (
    <div className="dictation-slot" data-on={on || undefined} data-composer-rest-note={on || undefined} data-traced={slot.kind === 'hint' && slot.traced || undefined}
      data-kind={problem === null ? 'hint' : problem.plain ? 'plain' : 'error'}>
      <span role={problem && !problem.plain ? 'alert' : undefined}><span key={words} className="dictation-words">{words}</span></span>
      {problem && <IconButton icon="close" label="Dismiss" tip={false} size={14} box="icon-sm" onClick={onDismiss} className="-my-1 flex-none" />}
    </div>
  )
}

export function Foot({ text }: { text: string | null }) {
  const words = useLast(text)
  return <div className="dictation-foot" data-on={text !== null || undefined}><span key={words} className="dictation-words">{words}</span></div>
}

export function Timer({ view }: { view: DictationView }) {
  return <div role="timer" aria-label="Recording time" className="dictation-timer" data-last={view.lastTen !== null || undefined}>{view.timer}</div>
}

/** The mic, the check it turns into, and the ring round them: the download, or the last 10 seconds. */
export function MicFace({ view, size, drawn }: { view: DictationView; size: number; drawn: boolean }) {
  const ring = view.lastTen !== null ? { kind: 'last', share: view.lastTen } : view.phase === 'recording' ? null : view.ring
  return (
    <>
      <svg className="dictation-ring" data-kind={ring?.kind} aria-hidden="true" viewBox="0 0 36 36">
        <circle cx="18" cy="18" r="16.5" />
        <circle cx="18" cy="18" r="16.5" pathLength={100} strokeDasharray={`${((ring?.share ?? 0) * 100).toFixed(2)} 100`} />
      </svg>
      <span className="dictation-face">
        {drawn ? <Icon name="composer_mic" size={size} weight={400} /> : <Icon name="mic" size={size} />}
        <Icon name="check" size={size} />
      </span>
    </>
  )
}

export function Row({ control, view, onDismiss }: { control: DictationControl; view: DictationView; onDismiss: () => void }) {
  const { row } = view
  if (row === null) return null
  if (row.kind === 'setup') return <Setup control={control} view={view} step={row.step} />
  return (
    <InputGroupAddon align="block-start" className="dictation-row" data-dictation-row onClick={undefined}>
      {!row.problem.plain && <Icon name="error" size={16} className="dictation-error" />}
      <span role={row.problem.plain ? undefined : 'alert'}>{row.problem.text}</span>
      <IconButton icon="close" label="Dismiss" tip={false} size={16} box="icon-sm" onClick={onDismiss} className="flex-none" />
    </InputGroupAddon>
  )
}

/** One panel from the question to "Ready": the words and buttons change in place, and the mic fills as the model arrives. */
function Setup({ control, view, step }: { control: DictationControl; view: DictationView; step: SetupStep }) {
  const percent = Math.floor(view.share * 100)
  const then = view.waiting ? 'Then just start talking' : 'Keep typing'
  const words: Record<SetupStep, [title: string, text: string]> = {
    ask: ['Set up dictation', `${DICTATION_MODEL_SIZE}, one time. Your voice never leaves this computer.`],
    permission: ['Allow the microphone', 'Your browser is asking. The mic is only on while you dictate.'],
    down: ['Downloading dictation', `${percent}%${view.left === '' ? '' : `, ${view.left}`}. ${then}`],
    open: ['Almost ready', view.waiting ? then : 'Loading it for the first time'],
    go: ['Ready', 'Just start talking'],
    offline: ["Paused, you're offline", "It carries on by itself once you're back"],
    failed: ['The download stopped', `${percent}% is saved, so it won't start over`],
    full: ['Not enough space on this computer', `Dictation needs ${DICTATION_MODEL_SIZE}. Free some up, then try again.`],
  }
  const [title, text] = words[step]
  const stopped = step === 'failed' || step === 'full'
  const act = (label: string, run: () => void, look: 'main' | 'soft' | 'ghost', first = false): ReactNode =>
    <Button key={label} variant={look === 'main' ? 'primary' : 'ghost'} onClick={run} data-look={look} data-dictation-first={first || undefined}>{label}</Button>
  const cancel = () => control.cancelSetUp()
  const get = () => { void control.getModel() }
  return (
    <InputGroupAddon align="block-start" className="dictation-row dictation-setup" data-dictation-row data-step={step} onClick={undefined}>
      <Disc control={control} step={step} percent={percent} />
      <div>
        <b key={title}>{stopped && <Icon name="error" size={16} className="dictation-error" />}{title}</b>
        <p key={step}>{text}</p>
      </div>
      <div className="dictation-actions">
        {step === 'ask' && [act('Not now', () => control.notNow(), 'ghost'), act('Download and start', get, 'main', true)]}
        {stopped && [act('Cancel', cancel, 'ghost'), act('Try again', get, 'main', true)]}
        {(step === 'permission' || step === 'down' || step === 'open' || step === 'offline') && act('Cancel', cancel, 'soft', true)}
      </div>
    </InputGroupAddon>
  )
}

const calm = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

function Disc({ control, step, percent }: { control: DictationControl; step: SetupStep; percent: number }) {
  const disc = useRef<HTMLDivElement>(null)
  const now = useRef(step)
  useLayoutEffect(() => { now.current = step })
  // The level follows the bytes, a little behind, with a slow swell only while they arrive. Drawn outside React, frame by frame.
  useEffect(() => {
    let level = control.view().share * DOWNLOADED
    let swell = 0
    let last = performance.now()
    let frame = 0
    const draw = (at: number) => {
      const ms = Math.min(120, Math.max(0, at - last))
      last = at
      const loading = now.current === 'open'
      const goal = loading || now.current === 'go' ? FULL : control.view().share * DOWNLOADED
      // No room for it: nothing is kept, so the mic is empty.
      if (now.current === 'full') level = 0
      else level += (goal - level) * (1 - Math.exp(-ms / (loading ? LOADING_MS : FULL_MS)))
      swell += ((now.current === 'down' ? 1 : loading ? 0.6 : 0) - swell) * (1 - Math.exp(-ms / SWELL_MS))
      const line = waterLine(level, calm() ? 0 : swell, at / 1000)
      const box = disc.current?.closest('[data-composer]')
      for (const water of box?.querySelectorAll<HTMLElement>('.dictation-water') ?? []) water.style.clipPath = line
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [control])
  const measured = step !== 'ask' && step !== 'permission' && step !== 'full'
  return (
    <div ref={disc} data-mic-disc className="dictation-disc" data-still={step === 'offline' || step === 'failed' || undefined} data-full={step === 'go' || undefined}
      {...(measured ? { role: 'progressbar', 'aria-label': 'Downloading dictation', 'aria-valuenow': percent } : { 'aria-hidden': true })}>
      <span><Icon name="composer_mic" size={28} weight={400} /></span>
      <div className="dictation-water"><span><Icon name="composer_mic" size={28} weight={400} /></span></div>
      <span className="dictation-check"><Icon name="check" size={30} /></span>
    </div>
  )
}
