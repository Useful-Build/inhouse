// The connect dialog's frame and the parts its views share: the window over the Connectors page, its head (the connector's
// mark beside Close, a title, one line), the two points on what it may do, the quiet facts (the address, the name), and
// the tile that says what is happening. Each view (index.tsx, StepViews.tsx) is one head over its own body.
import { useEffect, useRef } from 'react'
import type { ComponentProps, ReactNode, RefObject } from 'react'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton, Window } from '../../../ui'
import type { CatalogEntry } from '../../../../shared/catalog'
import { LONG_LABEL } from '../long-label'
import { ToolMark } from '../page/ToolMark'
import type { StepId } from './flow'

/**
 * The window. Escape and the scrim close it (the window leaves Escape to the screens, so it listens here, once for its
 * life); a question opened over it (a write turned on in the review) takes Escape for itself. `review`: the review of a
 * connector's actions, a little wider. `initialFocus`: what gets focus as it opens, in place of the window itself.
 */
export function ConnectWindow({ label, review, initialFocus, onClose, children }: {
  label: string; review?: boolean; initialFocus?: string; onClose: () => void; children: ReactNode
}) {
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelectorAll('[role="dialog"]').length > 1) return
      close.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <Window onClose={onClose} label={label} size={review ? 'change' : 'connect'} initialFocus={initialFocus}>
      <div data-connect-dialog className="min-h-0 overflow-y-auto p-6">{children}</div>
    </Window>
  )
}

/**
 * The view's root: `data-step` names where the connect stands (address, sign in, review, connected), so a test or a
 * screen reader reads one place. Its heading takes focus when the view changes after the dialog is open, so a keyboard
 * follows the flow; on first open the window keeps it.
 */
export function View({ step, children }: { step: StepId; children: ReactNode }) {
  return <section data-step={step} data-state="now" aria-label={STEP_LABEL[step]}>{children}</section>
}
const STEP_LABEL: Record<StepId, string> = { address: 'Address', signin: 'Sign in', review: 'Review its actions', connected: 'Connected' }

/** `shown`: the dialog shows a view of the connect (not the line while a linked connection opens), so its first one isn't a change. */
export function useStepFocus(step: StepId, shown: boolean): RefObject<HTMLHeadingElement | null> {
  const heading = useRef<HTMLHeadingElement>(null)
  const was = useRef<StepId | null>(null)
  useEffect(() => {
    if (!shown) { was.current = null; return }
    if (was.current !== null && was.current !== step) heading.current?.focus({ preventScroll: true })
    was.current = step
  }, [step, shown])
  return heading
}

/** The head: the mark beside Close (left out where the view has its own Cancel), the title and one line. */
export function Head({ mark, title, sub, heading, onClose }: { mark?: ReactNode; title: string; sub?: ReactNode; heading?: RefObject<HTMLHeadingElement | null>; onClose?: () => void }) {
  return (
    <div>
      {onClose !== undefined && (
        <div className="mb-4.5 flex items-start justify-between gap-3">
          {mark ?? <span />}
          <IconButton icon="close" label="Close" tip={false} className="-mt-1.5 -mr-1.5 text-muted-foreground hover:bg-fill hover:text-foreground" onClick={onClose} />
        </div>
      )}
      <h2 ref={heading} tabIndex={-1} className="text-pretty wrap-anywhere outline-none">{title}</h2>
      {sub !== undefined && sub !== null && <p className="mt-0.5 text-md text-pretty wrap-anywhere text-muted-foreground">{sub}</p>}
    </div>
  )
}

/** The connector's mark at the dialog's size. */
export const ToolHeadMark = ({ name, logo }: { name: string; logo: string | null }) => <ToolMark name={name} logo={logo ?? undefined} size="xl" className="size-14" />

/** An icon on the same tile, while there's no connector to draw. */
export const IconMark = ({ icon }: { icon: string }) => (
  <span aria-hidden="true" className="flex size-14 items-center justify-center rounded-2xl bg-fill text-foreground-2"><Icon name={icon} size={24} /></span>
)

const TILE = 'rounded-2xl bg-tile'

/** Its catalog line, as what it reads ("Audiences, campaigns and reports." is "Reads audiences, campaigns and reports"). */
const readsLine = (line: string): string => {
  const what = line.replace(/ ?Reads only\.?/, '').replace(/\.$/, '')
  return `Reads ${what.charAt(0).toLowerCase()}${what.slice(1)}`
}

/** What it may do once it's connected, said before anyone signs in: what it reads, and that a change asks first. `again`: signing in again, where the team may have set some to always allow. */
export function Points({ known, again }: { known: CatalogEntry | null; again: boolean }) {
  const readsOnly = known !== null && /Reads only/.test(known.line)
  const points = [
    { key: 'reads', icon: 'check_circle', tone: 'text-success-text', text: known === null ? 'Reads what your tasks need' : readsLine(known.line) },
    readsOnly
      ? { key: 'asks', icon: 'lock', tone: 'text-muted-foreground', text: "Can't change anything" }
      : again ? { key: 'asks', icon: 'front_hand', tone: 'text-foreground', text: 'Keeps the permissions you set' }
        : { key: 'asks', icon: 'front_hand', tone: 'text-foreground', text: 'Asks you before it changes anything' },
  ]
  return (
    <ul data-points className={cn('m-0 flex list-none flex-col gap-3 p-4', TILE)}>
      {points.map(p => (
        <li key={p.key} data-row={p.key} className="flex gap-2.75 text-base">
          <Icon name={p.icon} size={20} className={cn('flex-none', p.tone)} />
          <span className="min-w-0 flex-1 text-pretty">{p.text}</span>
        </li>
      ))}
    </ul>
  )
}

/** Everything under the head, its parts evenly spaced. */
export const Body = ({ children }: { children: ReactNode }) => <div className="mt-5.5 flex flex-col gap-5.5">{children}</div>

/** What is happening now, on the points' tile. `under`: a quieter line, where there's more to know. */
export function BusyTile({ children, under, ...hook }: { children: ReactNode; under?: ReactNode; 'data-waiting'?: true }) {
  return (
    <div role="status" className={cn('flex items-start gap-3 px-4 py-4.5 text-base', TILE)} {...hook}>
      <Icon name="progress_activity" size={20} className="flex-none animate-spin text-brand motion-reduce:animate-none" />
      <div className="min-w-0 flex-1 text-pretty wrap-anywhere">
        {children}
        {under !== undefined && <p className="mt-1 text-sm text-pretty text-muted-foreground">{under}</p>}
      </div>
    </div>
  )
}

/** A quiet line of what was found: its name, the value and an optional action. */
export function Fact({ k, label, children, action }: { k: string; label: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div data-fact={k} className="flex min-h-8 items-center gap-3 text-sm">
      <span className="flex-none text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 text-right wrap-anywhere">{children}</span>
      {action}
    </div>
  )
}

/** The step's one main button, the dialog's width. Its label can hold a name or a host, so it wraps. */
export const MainButton = ({ className, ...rest }: ComponentProps<typeof Button>) => <Button size="lg" data-main className={cn(LONG_LABEL, 'w-full text-center', className)} {...rest} />

/** A dialog's foot: Cancel and the way on, at the right. */
export const Foot = ({ children }: { children: ReactNode }) => <div className="mt-6 flex flex-wrap justify-end gap-2">{children}</div>
