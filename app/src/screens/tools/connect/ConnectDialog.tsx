// The connect dialog's frame and the parts every view shares: the window over the Tools page, its head (the tool's mark, a
// title, one line), the promise box (what the agent does on its own and what it asks first) and the found address with its
// Change. Each view (index.tsx) is one of these heads over its own body. A sign-in, the team's own app and a key show in
// the steps window instead (`StepsFrame`): the trace's frame, with the steps in a rail beside the step in hand.
import { useEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton, Window } from '../../../ui'
import type { CatalogEntry } from '../../../../shared/catalog'
import { ToolMark } from '../page/ToolMark'
import { CAN_DO } from './can-do'
import { shortAddress } from './flow'
import type { StepId } from './flow'

/**
 * The window. Escape and the scrim close it (the window leaves Escape to the screens, so it listens here, once for its
 * life); a question opened over it (a write turned on in the review) takes Escape for itself. `wide`: the review's lists.
 */
export function ConnectWindow({ label, wide, steps, onClose, children }: {
  label: string; wide?: boolean; onClose: () => void; children: ReactNode
  /** The steps window (`StepsFrame`): its own head, rail, pane and foot, at one size for every step. */
  steps?: boolean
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
    <Window onClose={onClose} label={label} size={steps ? 'steps' : wide ? 'lg' : 'connect'}>
      {steps ? children : (
        <div data-connect-dialog className="relative min-h-0 overflow-y-auto px-7 pt-7 pb-6">
          <Button variant="ghost" size="icon-sm" aria-label="Close" className="absolute top-3.5 right-3.5" onClick={onClose}><Icon name="close" size={18} /></Button>
          {children}
        </div>
      )}
    </Window>
  )
}

/**
 * The view's root: `data-step` names where the connect stands (address, sign in, review, connected), so a test or a
 * screen reader reads one place. Its heading takes focus when the view changes after the dialog is open, so a keyboard
 * follows the flow; on first open the window keeps it.
 */
export function View({ step, fill, children }: { step: StepId; /** Fills the steps window (its frame lays out the rest). */ fill?: boolean; children: ReactNode }) {
  return <section data-step={step} data-state="now" aria-label={STEP_LABEL[step]} className={fill ? 'flex min-h-0 flex-1 flex-col' : undefined}>{children}</section>
}
const STEP_LABEL: Record<StepId, string> = { address: 'Address', signin: 'Sign in', review: 'Review the tools', connected: 'Connected' }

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

/** The head: a mark (the tool's logo or initials, or an icon), the title and one line. */
export function Head({ mark, title, sub, heading }: { mark: ReactNode; title: string; sub?: ReactNode; heading?: RefObject<HTMLHeadingElement | null> }) {
  return (
    <div>
      {mark}
      <h2 ref={heading} tabIndex={-1} className="mt-4.5 pr-8 text-window-title font-semibold text-pretty outline-none">{title}</h2>
      {sub !== undefined && sub !== null && <p className="mt-1 text-base text-pretty text-foreground-3">{sub}</p>}
    </div>
  )
}

/** The tool's mark at the dialog's size. */
export const ToolHeadMark = ({ name, logo }: { name: string; logo: string | null }) => <ToolMark name={name} logo={logo ?? undefined} size="lg" className="shadow-card" />

/** An icon on the same tile (the address view, the done check). */
export function IconMark({ icon, tone = 'plain' }: { icon: string; tone?: 'plain' | 'done' }) {
  return (
    <span aria-hidden="true" className={cn('flex size-11.5 items-center justify-center', tone === 'done' ? 'rounded-full bg-brand-tint text-brand-text' : 'rounded-xl bg-fill text-foreground-2')}>
      <Icon name={icon} size={tone === 'done' ? 26 : 24} />
    </span>
  )
}

/** A soft box of rows, each an icon, its words and an optional right-hand word. */
export function SoftBox({ rows, className }: { rows: { icon: string; text: ReactNode; end?: string; key: string; /** Its words run to several lines, so the icon stays by the first. */ top?: boolean }[]; className?: string }) {
  return (
    <ul className={cn('m-0 mt-5 list-none rounded-xl bg-fill px-3.5 py-1', className)}>
      {rows.map(r => (
        <li key={r.key} data-row={r.key} className={cn('flex gap-3 border-divider py-2.5 text-base text-foreground-2 not-first:border-t', r.top ? 'items-start' : 'items-center')}>
          <Icon name={r.icon} size={18} className={cn('flex-none text-foreground-3', r.top && 'mt-0.5')} />
          <div className="min-w-0 flex-1 text-pretty">{r.text}</div>
          {r.end !== undefined && <span className="flex-none text-sm text-foreground-3">{r.end}</span>}
        </li>
      ))}
    </ul>
  )
}

/** One promise and what it covers for this tool, a line each. */
function Promised({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <>
      <p className="font-strong text-foreground">{title}</p>
      {items.length > 0 && <ul className="m-0 mt-1 list-none space-y-0.5 p-0 text-sm text-foreground-2">{items.map(i => <li key={i}>{i}</li>)}</ul>}
    </>
  )
}

/**
 * What the agent does with the tool once it's connected, said before anyone signs in: what it reads and what it can change,
 * or, for an address Inhouse doesn't know and an entry with nothing reviewed, where its tools can be read.
 */
function promiseRows(known: CatalogEntry | null) {
  const canDo = known === null ? null : CAN_DO[known.key] ?? null
  return [
    { key: 'reads', icon: 'visibility', text: <Promised title="Reads freely" items={canDo?.reads ?? []} /> },
    { key: 'asks', icon: 'front_hand', text: <Promised title="Asks before it changes anything" items={canDo?.changes ?? []} /> },
    ...(canDo === null ? [{ key: 'unlisted', icon: 'info', text: "Once it's connected, you can review each of its tools." }] : []),
  ]
}

export function PromiseBox({ known }: { known: CatalogEntry | null }) {
  return <SoftBox rows={promiseRows(known).map(r => ({ ...r, top: true }))} />
}

/** The same promises among the rail's facts. */
export function PromiseFacts({ known }: { known: CatalogEntry | null }) {
  return promiseRows(known).map(r => (
    <div key={r.key} data-fact={r.key} className="flex items-start gap-2.5 py-2 text-sm text-foreground-2">
      <Icon name={r.icon} size={17} className="mt-px flex-none text-foreground-3" />
      <div className="min-w-0 flex-1 text-pretty">{r.text}</div>
    </div>
  ))
}

/** The address detect answered for, small, with Change (back to the address field) while nothing is prepared. */
export function AddressLine({ address, onChange, busy }: { address: string; onChange?: () => void; busy: boolean }) {
  return (
    <div data-address-line className="mt-3.5 flex items-center gap-2 text-sm text-foreground-3">
      <Icon name="link" size={16} className="flex-none" />
      <span className="min-w-0 flex-1 font-mono text-sm wrap-anywhere text-foreground-2">{shortAddress(address)}</span>
      {onChange !== undefined && <Button variant="link" size="sm" disabled={busy} aria-label="Change the address" onClick={onChange}>Change</Button>}
    </div>
  )
}

/**
 * The steps window: the trace's frame. A head (the tool's mark, the title, one line, Close), a rail on the left (the
 * steps, then what was found), the pane on the right (only the step in hand) and a foot bar (quiet links on the left, the
 * one main button on the right). The pane scrolls on its own, so the window keeps its size from step to step.
 */
export function StepsFrame({ mark, title, sub, heading, onClose, rail, foot, children }: {
  mark: ReactNode; title: string; sub: ReactNode; heading: RefObject<HTMLHeadingElement | null>; onClose: () => void
  rail: ReactNode; foot: ReactNode; children: ReactNode
}) {
  return (
    <div data-connect-dialog data-connect-steps className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none items-center gap-3.5 border-b border-divider py-3.5 pr-3.5 pl-6">
        {mark}
        <div className="min-w-0 flex-1">
          <h2 ref={heading} tabIndex={-1} className="ellipsis text-lg font-semibold outline-none">{title}</h2>
          <p className="ellipsis text-sm text-muted-foreground">{sub}</p>
        </div>
        <IconButton icon="close" label="Close" size={21} box="icon-lg" onClick={onClose} className="self-start text-foreground-2" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div data-steps-rail className="flex w-80 flex-none flex-col overflow-y-auto border-r border-divider pt-3 pb-5">{rail}</div>
        <div data-steps-pane className="min-w-0 flex-1 overflow-y-auto px-10 py-8">{children}</div>
      </div>
      <div data-steps-foot className="flex flex-none flex-wrap items-center gap-x-5 gap-y-2 border-t border-divider py-3 pr-5 pl-6">{foot}</div>
    </div>
  )
}

/** One step in the rail. `now` is the step in hand; `done` shows a check; `next` and `todo` are quiet. */
export type RailStep = { key: string; title: string; detail: ReactNode; state: 'done' | 'now' | 'next' | 'todo' }

/** The rail's steps, numbered, the one in hand on a soft fill. */
export function StepList({ steps }: { steps: RailStep[] }) {
  return (
    <ol aria-label="Steps" className="m-0 list-none p-0">
      {steps.map((st, i) => (
        <li key={st.key} data-rail-step={st.key} data-state={st.state} aria-current={st.state === 'now' ? 'step' : undefined}
          className={cn('flex items-start gap-3 px-6 py-3', st.state === 'now' && 'bg-fill')}>
          <span aria-hidden="true" className={cn('flex size-7 flex-none items-center justify-center rounded-full text-sm font-strong',
            st.state === 'now' ? 'bg-primary text-primary-foreground' : st.state === 'done' ? 'bg-brand-tint text-brand-text' : 'border border-border text-foreground-3')}>
            {st.state === 'done' ? <Icon name="check" size={17} /> : i + 1}
          </span>
          <div className="min-w-0 flex-1 pt-1">
            <p className={cn('text-base', st.state === 'next' ? 'font-medium text-foreground-3' : 'font-strong')}>
              {st.state === 'done' && <span className="sr-only">Done: </span>}{st.title}
            </p>
            <div className="mt-0.5 text-sm text-pretty text-muted-foreground">{st.detail}</div>
          </div>
        </li>
      ))}
    </ol>
  )
}

/** What was found, at the rail's foot: one line each, an icon, the words and an optional action. */
export function Facts({ children }: { children: ReactNode }) {
  return <div data-facts className="mt-auto border-t border-divider px-6 pt-4">{children}</div>
}
export function Fact({ icon, children, action, k }: { icon: string; children: ReactNode; action?: ReactNode; k: string }) {
  return (
    <div data-fact={k} className="flex min-h-8.5 items-center gap-2.5 text-sm text-foreground-2">
      <Icon name={icon} size={17} className="flex-none text-foreground-3" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {action}
    </div>
  )
}
