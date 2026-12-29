// The helper rows: under the status line from the first helper's start until the answer's words come, and at the top of the
// steps row's list after. Each row: the helper's character (HelperFace.tsx), its name (the main agent's own words, shown
// only as text) and one line: its newest step while it works (its seconds at the right), then how it ended. One that didn't
// finish offers Try again, which only puts the words in the composer. A row opens to the helper's steps. A row that comes
// in while the list is open fades up (`animate-step-in`); with reduced motion nothing moves.
import { useEffect, useId, useState } from 'react'
import { useChunk } from '@/lib/lazy-route'
import { cn } from '@/lib/utils'
import { firstTool } from '../../../shared/steps-summary'
import type { AgentData } from '../../agent/types'
import { frames } from '../../state/frame-clock'
import { useCtx, useUi } from '../../state/store'
import { Icon } from '../../ui'
import { TraceTitle } from '../../ui/agent'
import { TAP_Y } from '../../ui/fields'
import { crewOf, type CrewKind } from './crew'
import { HelperFace, type FaceState } from './HelperFace'
import { helperLine, isWorking, type HelperInfo, type HelperStep } from './helpers'
import { pastWords } from './past-words'
import { stepLater, stepWords, toolOfCall, workSteps } from './step-data'
import { useChanges } from './WorkDots'

/** A helper's character: picked by the tool its first step called, posed by how it's going. */
export function crewFace(data: AgentData, h: HelperInfo): { kind: CrewKind | undefined; state: FaceState } {
  return { kind: crewOf(data, firstTool(h.steps.map(s => s.tool))), state: isWorking(h) ? (h.steps.length === 0 ? 'thinking' : 'working') : h.state === 'done' ? 'done' : 'stopped' }
}

/** The browser's clock, a tick each second while `on`: a working helper's seconds (on the frames' clock). */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [on])
  return now
}

/** "Try {name} again" in the composer, for the person to send. Words already there stay, above it. */
function tryAgain(name: string) {
  const { chatDraft, setComposerText } = useUi.getState()
  const words = `Try ${name} again`
  setComposerText(chatDraft.trim() === '' ? words : `${chatDraft.trimEnd()}\n${words}`, { focus: true })
}

export function HelperRows({ helpers, id, className }: { helpers: readonly HelperInfo[]; id?: string; className?: string }) {
  const now = useNow(helpers.some(isWorking))
  // The rows there when the list opened come in with it; only a helper that starts later fades up.
  const [first] = useState(() => new Set(helpers.map(h => h.id)))
  return (
    <ul id={id} data-helpers className={cn('grid gap-1', className)}>
      {helpers.map(h => <HelperRow key={h.id} h={h} now={now} late={!first.has(h.id)} />)}
    </ul>
  )
}

function HelperRow({ h, now, late }: { h: HelperInfo; now: number; late: boolean }) {
  const ctx = useCtx()
  useChunk(stepLater)
  const phone = useUi(s => s.phone)
  const [open, setOpen] = useState(false)
  const list = useId()
  // A step's words as the status line says them: the server's "Using one of your tools" names the tool its call went to.
  const words = (s: HelperStep) => stepWords(ctx.data, s.label, s.tool === undefined ? null : toolOfCall(ctx.data, s.tool), s.tool, s.failed === true ? 'failed' : undefined)
  // Finished, its list leaves out finding a tool; the step a helper was cut off on stays.
  const listed = h.state === 'working' ? h.steps : workSteps(h.steps)
  const steps = h.state === 'done' || listed.at(-1) === h.steps.at(-1) ? listed : [...listed, h.steps.at(-1)!]
  const line = helperLine(h, now, frames, words)
  const { n, was } = useChanges(line.text)
  const working = isWorking(h)
  const text = (
    <>
      <span className="flex min-w-0 items-center gap-1.75 leading-5.25">
        <span data-helper-name className={cn('ellipsis min-w-0 text-md', working ? 'font-medium text-foreground' : 'font-book text-foreground-2')}>{h.name}</span>
        {h.steps.length > 0 && <Icon name="chevron_right" size={15} className={cn('flex-none text-faint transition-transform motion-reduce:transition-none', open && 'rotate-90')} />}
      </span>
      <span className="relative flex min-w-0 items-start gap-1.5 text-sm leading-5 text-muted-foreground">
        {was !== null && <i key={`was-${n}`} aria-hidden="true" data-was={was} className="words-out before:font-normal" />}
        {h.state === 'done' && <Icon name="check" size={15} weight={600} className="mt-0.5 flex-none text-success" />}
        <TraceTitle key={n} data-helper-step data-rolled={n > 0 || undefined}
          className={cn(
            working ? 'shimmer-text' : n > 0 && 'words-in',
            h.state === 'done' && 'font-medium whitespace-normal text-success-text wrap-anywhere',
            h.state === 'failed' && 'font-medium whitespace-normal text-warning-text wrap-anywhere',
            h.state === 'stopped' && (h.reason !== undefined || (h.stepCount !== undefined && h.stepCount > 0)) && 'whitespace-normal wrap-anywhere',
          )}>{line.text}</TraceTitle>
      </span>
    </>
  )
  return (
    <li data-helper={h.state} className={cn('min-w-0', late && 'animate-step-in motion-reduce:animate-none')}>
      <div className="relative flex min-w-0 items-center gap-3 py-1.5">
        <HelperFace {...crewFace(ctx.data, h)} size={40} />
        {/* The whole row is the button's, its character too (`after`). With no step to show, it's only text. */}
        {h.steps.length > 0
          ? (
            <button type="button" aria-expanded={open} aria-controls={open ? list : undefined} onClick={() => setOpen(!open)}
              className="flex min-w-0 flex-1 flex-col rounded-xs text-left after:absolute after:inset-0 focus-visible:outline-offset-2">{text}</button>
          )
          : <div className="flex min-w-0 flex-1 flex-col">{text}</div>}
        {h.state === 'failed' && (
          <button type="button" aria-label={`Try again: ${h.name}`} onClick={() => tryAgain(h.name)}
            className={cn('relative flex h-6.5 flex-none items-center gap-1 rounded-full bg-warning-tint px-2.75 text-sm font-semibold text-warning-text hover:text-warning-on-tint', phone && TAP_Y)}>
            <Icon name="refresh" size={14} />Try again
          </button>
        )}
        {line.secs !== null && <span className="flex-none text-sm text-muted-foreground tabular-nums">{line.secs}</span>}
      </div>
      {open && (
        <ol id={list} data-helper-steps className="grid animate-step-in gap-1.5 pb-2.5 pl-13 motion-reduce:animate-none">
          {steps.map((s, i) => {
            // The step it was on when the turn or its own work was cut off never got done, so it keeps its words.
            const last = i === steps.length - 1
            // A call that failed or was refused is never said as done: red, as the steps list shows it.
            const at = s.failed === true ? 'error' : !last || h.state === 'done' ? 'done' : h.state
            return (
              <li key={s.id} data-helper-step-state={at} className={cn('flex min-w-0 items-center gap-2 text-sm text-foreground-3', at === 'working' && 'text-foreground', at === 'failed' && 'text-warning-text', at === 'error' && 'text-destructive')}>
                <span aria-hidden="true" className="grid size-3.5 flex-none place-items-center">
                  {at === 'done' ? <Icon name="check" size={14} weight={600} className="text-success" />
                    : at === 'error' ? <Icon name="error" size={14} />
                    : at === 'working' ? <Icon name="progress_activity" size={14} className="animate-spin text-brand motion-reduce:animate-none" />
                      : <span className={cn('size-1.75 rounded-full', at === 'failed' ? 'bg-warning' : 'bg-faint')} />}
                </span>
                <span className="ellipsis min-w-0">{at === 'done' ? pastWords(words(s)) : words(s)}</span>
              </li>
            )
          })}
        </ol>
      )}
    </li>
  )
}
