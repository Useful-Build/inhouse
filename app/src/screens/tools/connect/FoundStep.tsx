// What was found, in the connect dialog, for the kinds of address StepViews.tsx doesn't show: no connection address (the
// built connector choice) and a sign-in whose details changed. And the fields both share: a write-only secret (no reveal,
// and nothing shows it back) and the name the connector will have.
import type { ReactNode, Ref } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '../../../ui'
import { Body, Foot, MainButton } from './ConnectDialog'
import { aboutProblem, nameProblem, type WhoUses } from './flow'

const MONO = 'font-mono text-sm text-foreground'

/** A value that can't be read back: dots, no reveal, and nothing a browser or a password manager offers to keep. */
export function SecretField({ id, label, value, onChange, hint, problem, inputRef, flush }: {
  id: string; label: string; value: string; onChange: (v: string) => void; hint?: string; problem?: string | null
  inputRef?: Ref<HTMLInputElement>
  /** No space above (the caller spaces it). */
  flush?: boolean
}) {
  const describedBy = [problem ? `${id}-problem` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined
  return (
    <div className={flush ? undefined : 'mt-4'}>
      <Label htmlFor={id} className="mb-1.5 block text-sm">{label}</Label>
      <Input ref={inputRef} id={id} type="password" className="font-mono" autoComplete="new-password" autoCapitalize="none" spellCheck={false} data-write-only data-1p-ignore data-lpignore="true"
        value={value} onChange={e => onChange(e.target.value)} aria-invalid={problem ? true : undefined} aria-describedby={describedBy} />
      {problem && <p id={`${id}-problem`} role="alert" className="mt-1.75 text-sm text-destructive-text">{problem}</p>}
      {hint && <p id={`${id}-hint`} className="mt-1.75 text-sm text-muted-foreground">{hint}</p>}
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

/** The two fields that name the connector and say what it's for, each with the reason it can't be saved. */
export function NameFields({ name, about, who, onChange, className }: { name: string; about: string; who: WhoUses; onChange: (name: string, about: string) => void; className: string }) {
  const nameBad = nameProblem(name, who)
  const aboutBad = aboutProblem(about)
  return (
    <div className={className}>
      <div>
        <Label htmlFor="connect-name" className="mb-1.5 block text-sm">Name</Label>
        <Input id="connect-name" autoComplete="off" value={name} aria-invalid={nameBad !== null} aria-describedby={nameBad ? 'connect-name-problem' : undefined} onChange={e => onChange(e.target.value, about)} />
        {nameBad && <p id="connect-name-problem" role="alert" className="mt-1.75 text-sm text-destructive-text">{nameBad}</p>}
      </div>
      <div>
        <Label htmlFor="connect-about" className="mb-1.5 block text-sm">What it's for</Label>
        <Input id="connect-about" autoComplete="off" value={about} aria-invalid={aboutBad !== null} aria-describedby={aboutBad ? 'connect-about-problem' : undefined} onChange={e => onChange(name, e.target.value)} />
        {aboutBad && <p id="connect-about-problem" role="alert" className="mt-1.75 text-sm text-destructive-text">{aboutBad}</p>}
      </div>
    </div>
  )
}

/**
 * The connector's sign-in details changed since it was set up: what detect reads now, part by part beside what was confirmed.
 * Confirming moves the connection to the new details (a new sign-in follows); nothing changes until then.
 */
export function SignInChange({ changes, busy, onConfirm, onCancel }: {
  changes: { label: string; was: string; now: string }[]; busy: boolean; onConfirm: () => void; onCancel: () => void
}) {
  return (
    <div data-signin-change>
      <p className="text-base text-pretty">{changes.length === 0 ? 'The sign-in details read the same as when it was set up. Try signing in again in a moment.' : 'Check the new sign-in details. Confirm them only if you expect this change, then sign in again.'}</p>
      {changes.length > 0 && (
        <dl className="m-0 mt-3">
          {changes.map(c => (
            <Row key={c.label} k={c.label}>
              <span className="block text-muted-foreground">Was <span className={MONO}>{c.was}</span></span>
              <span className="block">Now <span className={MONO}>{c.now}</span></span>
            </Row>
          ))}
        </dl>
      )}
      <Foot>
        <Button variant="ghost" size="lg" className="text-foreground" disabled={busy} onClick={onCancel}>Not now</Button>
        {changes.length > 0 && <Button size="lg" disabled={busy} onClick={onConfirm}>Confirm the new details</Button>}
      </Foot>
    </div>
  )
}

/** No connection address (no MCP server) at the address, but a built connector the hub carries names its host: the built connector choice. */
export function ConnectorBody({ name, busy, onStart, onNotNow, children }: { name: string; busy: boolean; onStart: () => void; onNotNow: () => void; children?: ReactNode }) {
  return (
    <Body>
      <p className="text-base text-pretty">{name} has no connection address Inhouse can use. It may have an API, so we can build a small connector for it.</p>
      <dl className="m-0">
        <Row k="How">Your coding agent writes it from the connector kit.</Row>
        <Row k="Reads and changes">Marked by hand for each action. Anything unmarked counts as a change.</Row>
        <Row k="The key">Kept by Inhouse. The connector never holds it.</Row>
      </dl>
      {children}
      <div className="flex flex-col gap-2">
        <MainButton disabled={busy} onClick={onStart}>Start a built connector</MainButton>
        <Button variant="ghost" size="lg" className="w-full text-foreground" disabled={busy} onClick={onNotNow}>Not now</Button>
      </div>
    </Body>
  )
}
