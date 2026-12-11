// The connect dialog's frame and the parts every view shares: the window over the Tools page, its head (the tool's mark, a
// title, one line), the promise box (what the agent does on its own and what it asks first), the found address with its
// Change, and the wait while the browser leaves for the tool's sign-in page. Each view (index.tsx) is one of these heads
// over its own body.
import { useEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { cn } from '@/lib/utils'
import { Spinner } from '@/components/ui/spinner'
import { Button, Icon, Window } from '../../../ui'
import { ToolMark } from '../page/ToolMark'
import { shortAddress } from './flow'
import type { StepId } from './flow'

/**
 * The window. Escape and the scrim close it (the window leaves Escape to the screens, so it listens here, once for its
 * life); a question opened over it (a write turned on in the review) takes Escape for itself. `wide`: the review's lists.
 */
export function ConnectWindow({ label, wide, onClose, children }: { label: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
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
    <Window onClose={onClose} label={label} size={wide ? 'lg' : 'connect'}>
      <div data-connect-dialog className="relative min-h-0 overflow-y-auto px-7 pt-7 pb-6">
        <Button variant="ghost" size="icon-sm" aria-label="Close" className="absolute top-3.5 right-3.5" onClick={onClose}><Icon name="close" size={18} /></Button>
        {children}
      </div>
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
export function SoftBox({ rows, className }: { rows: { icon: string; text: ReactNode; end?: string; key: string }[]; className?: string }) {
  return (
    <ul className={cn('m-0 mt-5 list-none rounded-xl bg-fill px-3.5 py-1', className)}>
      {rows.map(r => (
        <li key={r.key} data-row={r.key} className="flex items-center gap-3 border-divider py-2.5 text-base text-foreground-2 not-first:border-t">
          <Icon name={r.icon} size={18} className="flex-none text-foreground-3" />
          <span className="min-w-0 flex-1 text-pretty">{r.text}</span>
          {r.end !== undefined && <span className="flex-none text-sm text-foreground-3">{r.end}</span>}
        </li>
      ))}
    </ul>
  )
}

/** What the agent does with the tool once it's connected, said before anyone signs in. `reads`: what it reads, when known. */
export function PromiseBox({ reads }: { reads: string | null }) {
  return (
    <SoftBox rows={[
      { key: 'reads', icon: 'visibility', text: <><span className="font-strong text-foreground">Reads freely</span>{reads !== null && <> · {reads}</>}</> },
      { key: 'asks', icon: 'front_hand', text: <span className="font-strong text-foreground">Asks before it changes anything</span> },
    ]} />
  )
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

/** The note under the main button. */
export const Note = ({ children }: { children: ReactNode }) => <p className="mt-3 text-center text-sm text-pretty text-foreground-3">{children}</p>

/** The browser is on its way to the tool's sign-in page: the dialog waits, and the return opens it again where it stands. */
export function Waiting({ name, host }: { name: string; host: string | null }) {
  return (
    <div data-waiting>
      <SoftBox rows={[{ key: 'signing-in', icon: 'hourglass_empty', text: <span role="status" className="flex items-center gap-2"><Spinner aria-hidden="true" />{host !== null ? <>Opening <span className="font-mono text-foreground">{host}</span></> : `Opening ${name}`}</span> }]} />
      <Note>You come back here once you've signed in.</Note>
    </div>
  )
}
