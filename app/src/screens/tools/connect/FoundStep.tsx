// What was found, in the connect dialog, for the kinds of address the steps window (StepViews.tsx) doesn't show: a tool
// that needs no sign-in, no connection address (the built connector choice) and a sign-in whose details changed. And the
// fields both share: a write-only secret (no reveal, and nothing shows it back) and the name the tool will have.
import { useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '../../../ui'
import { aboutProblem, detailsOk, nameProblem, type WhoUses } from './flow'

const SUB = 'mt-1 text-sm text-pretty text-foreground-3'
const MONO = 'font-mono text-sm text-foreground'

/** A value that can't be read back: dots, no reveal, and nothing a browser or a password manager offers to keep. */
export function SecretField({ id, label, value, onChange, hint, problem, aside, inputRef, flush }: {
  id: string; label: string; value: string; onChange: (v: string) => void; hint?: string; problem?: string | null
  /** Beside the label (Where to find it). */
  aside?: ReactNode
  inputRef?: Ref<HTMLInputElement>
  /** No space above (the caller spaces it). */
  flush?: boolean
}) {
  const describedBy = [problem ? `${id}-problem` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined
  return (
    <div className={flush ? undefined : 'mt-4'}>
      <div className="mb-1.5 flex items-center gap-2">
        <Label htmlFor={id} className="min-w-0 flex-1 text-sm font-strong">{label}</Label>
        {aside}
      </div>
      <Input ref={inputRef} id={id} type="password" className="font-mono text-sm" autoComplete="new-password" autoCapitalize="none" spellCheck={false} data-write-only data-1p-ignore data-lpignore="true"
        value={value} onChange={e => onChange(e.target.value)} aria-invalid={problem ? true : undefined} aria-describedby={describedBy} />
      {problem && <p id={`${id}-problem`} role="alert" className="mt-1.5 text-sm text-destructive-text">{problem}</p>}
      {hint && <p id={`${id}-hint`} className="mt-1.5 text-sm text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function Row({ k, children, joined }: { k: string; children: ReactNode; /** Follows another row with no gap between (the line above is that row's). */ joined?: boolean }) {
  return (
    <div className={`flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-divider py-2.5 text-sm ${joined ? '' : 'first:border-t'}`}>
      <dt className="w-28 flex-none text-muted-foreground">{k}</dt>
      <dd className="m-0 min-w-0 flex-1 text-pretty wrap-anywhere">{children}</dd>
    </div>
  )
}

/** The two fields that name the tool and say what it's for, each with the reason it can't be saved. */
export function NameFields({ name, about, who, onChange, className }: { name: string; about: string; who: WhoUses; onChange: (name: string, about: string) => void; className: string }) {
  const nameBad = nameProblem(name, who)
  const aboutBad = aboutProblem(about)
  return (
    <div className={className}>
      <div>
        <Label htmlFor="connect-name" className="mb-1.5 block text-sm font-strong">Name</Label>
        <Input id="connect-name" autoComplete="off" value={name} aria-invalid={nameBad !== null} aria-describedby={nameBad ? 'connect-name-problem' : undefined} onChange={e => onChange(e.target.value, about)} />
        {nameBad && <p id="connect-name-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{nameBad}</p>}
      </div>
      <div>
        <Label htmlFor="connect-about" className="mb-1.5 block text-sm font-strong">What it's for</Label>
        <Input id="connect-about" autoComplete="off" value={about} aria-invalid={aboutBad !== null} aria-describedby={aboutBad ? 'connect-about-problem' : undefined} onChange={e => onChange(name, e.target.value)} />
        {aboutBad && <p id="connect-about-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{aboutBad}</p>}
      </div>
    </div>
  )
}

/** The name the tool will have (its tools start with it) and what it's for, which the team can change before it's saved. */
export function Details({ name, about, who, onChange }: { name: string; about: string; who: WhoUses; onChange: (name: string, about: string) => void }) {
  // Opens at once when what was filled in can't be saved, and stays open once the person types (fixing it never closes the field mid-typing).
  const [toggled, setToggled] = useState(() => !detailsOk(name, about, who))
  const nameBad = nameProblem(name, who)
  const aboutBad = aboutProblem(about)
  // A name or line that can't be saved holds the step's button, so its fields are always open then: the reason is never hidden.
  const bad = nameBad !== null || aboutBad !== null
  const open = toggled || bad
  return (
    <>
      <dl className="m-0 mt-3.5">
        <Row k="Called">
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1">{name === '' ? 'No name yet' : name}</span>
            <Button variant="ghost" size="sm" disabled={bad} aria-expanded={open} aria-label={open ? 'Done editing name' : 'Edit name'} onClick={() => setToggled(o => !o)}>{open ? 'Done' : 'Edit'}</Button>
          </span>
        </Row>
      </dl>
      {open && (
        <NameFields className="grid gap-3.5 border-b border-divider py-3" who={who} name={name} about={about} onChange={(n, a) => { setToggled(true); onChange(n, a) }} />
      )}
    </>
  )
}

/**
 * The tool's sign-in details changed since it was set up: what detect reads now, part by part beside what was confirmed.
 * Confirming moves the connection to the new details (a new sign-in follows); nothing changes until then.
 */
export function SignInChange({ changes, busy, onConfirm, onCancel }: {
  changes: { label: string; was: string; now: string }[]; busy: boolean; onConfirm: () => void; onCancel: () => void
}) {
  return (
    <div data-signin-change className="mt-3.5">
      <p className={SUB}>{changes.length === 0 ? 'The sign-in details read the same as when it was set up. Try signing in again in a moment.' : 'Check the new sign-in details. Confirm them only if you expect this change, then sign in again.'}</p>
      {changes.length > 0 && (
        <dl className="m-0 mt-2.5">
          {changes.map(c => (
            <Row key={c.label} k={c.label}>
              <span className="block text-muted-foreground">Was <span className={MONO}>{c.was}</span></span>
              <span className="block">Now <span className={MONO}>{c.now}</span></span>
            </Row>
          ))}
        </dl>
      )}
      <div className="mt-3.5 flex flex-wrap gap-2.5">
        {changes.length > 0 && <Button size="lg" disabled={busy} onClick={onConfirm}>Confirm the new details</Button>}
        <Button variant="outline" size="lg" disabled={busy} onClick={onCancel}>Not now</Button>
      </div>
    </div>
  )
}

/** No connection address (no MCP server) at the address, but a built connector the hub carries names its host: the built connector choice. */
export function ConnectorBody({ name, busy, onStart, onNotNow, children }: { name: string; busy: boolean; onStart: () => void; onNotNow: () => void; children?: ReactNode }) {
  return (
    <div>
      <p className={SUB}>{name} has no connection address Inhouse can use. It may have an API, so we can build a small connector for it.</p>
      <dl className="m-0 mt-3.5">
        <Row k="How">Your coding agent writes it from the connector kit.</Row>
        <Row k="Reads and writes">Marked by hand for each tool. Anything unmarked counts as a write.</Row>
        <Row k="The key">Kept by Inhouse. The connector never holds it.</Row>
      </dl>
      {children}
      <div className="mt-6 flex flex-wrap gap-2.5 *:flex-1">
        <Button size="lg" disabled={busy} onClick={onStart}>Start a built connector</Button>
        <Button variant="ghost" size="lg" disabled={busy} onClick={onNotNow}>Not now</Button>
      </div>
    </div>
  )
}

/** A tool that answers with no sign-in (the review needs a name first only when the automatic setup was refused). */
export function OpenBody({ name, host, busy, onContinue, children }: { name: string; host: string; busy: boolean; onContinue: () => void; children?: ReactNode }) {
  return (
    <div>
      <p className={SUB}><span className={MONO}>{host}</span> answers with no sign-in, so {name} connects without one.</p>
      {children}
      <Button size="lg" className="mt-6 w-full" disabled={busy} onClick={onContinue}>Continue to the tools</Button>
    </div>
  )
}
