// What was found, in the connect dialog: one body per kind of address. A sign-in, a sign-in that needs a registered app,
// an API key, no MCP server (the built connector choice). The sign-in's host is named under the button before anyone
// leaves. A key or a client secret is a write-only field: no reveal, and nothing shows it back.
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button, Icon } from '../../../ui'
import { LONG_LABEL } from '../long-label'
import { aboutProblem, credentialProblem, detailsOk, keyPlaceLine, keyPlaceProblem, nameProblem } from './flow'

const SUB = 'mt-1 text-sm text-pretty text-foreground-3'
const MONO = 'font-mono text-sm text-foreground'

/** A value that can't be read back: dots, no reveal, and nothing a browser or a password manager offers to keep. */
export function SecretField({ id, label, value, onChange, hint, problem, aside }: {
  id: string; label: string; value: string; onChange: (v: string) => void; hint?: string; problem?: string | null
  /** Beside the label (Where to find it). */
  aside?: ReactNode
}) {
  const describedBy = [problem ? `${id}-problem` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined
  return (
    <div className="mt-4">
      <div className="mb-1.5 flex items-center gap-2">
        <Label htmlFor={id} className="min-w-0 flex-1 text-sm font-strong">{label}</Label>
        {aside}
      </div>
      <Input id={id} type="password" className="font-mono text-sm" autoComplete="new-password" autoCapitalize="none" spellCheck={false} data-write-only data-1p-ignore data-lpignore="true"
        value={value} onChange={e => onChange(e.target.value)} aria-invalid={problem ? true : undefined} aria-describedby={describedBy} />
      {problem && <p id={`${id}-problem`} role="alert" className="mt-1.5 text-sm text-destructive-text">{problem}</p>}
      {hint && <p id={`${id}-hint`} className="mt-1.5 text-sm text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Row({ k, children, joined }: { k: string; children: ReactNode; /** Follows another row with no gap between (the line above is that row's). */ joined?: boolean }) {
  return (
    <div className={`flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-divider py-2.5 text-sm ${joined ? '' : 'first:border-t'}`}>
      <dt className="w-28 flex-none text-muted-foreground">{k}</dt>
      <dd className="m-0 min-w-0 flex-1 text-pretty wrap-anywhere">{children}</dd>
    </div>
  )
}

/** The name the tool will have (its tools start with it) and what it's for, which the team can change before it's saved. */
export function Details({ name, about, onChange }: { name: string; about: string; onChange: (name: string, about: string) => void }) {
  // Opens at once when what was filled in can't be saved, and stays open once the person types (fixing it never closes the field mid-typing).
  const [toggled, setToggled] = useState(() => !detailsOk(name, about))
  const nameBad = nameProblem(name)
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
        <div className="grid gap-3.5 border-b border-divider py-3">
          <div>
            <Label htmlFor="connect-name" className="mb-1.5 block text-sm font-strong">Name</Label>
            <Input id="connect-name" autoComplete="off" value={name} aria-invalid={nameBad !== null} aria-describedby={nameBad ? 'connect-name-problem' : undefined} onChange={e => { setToggled(true); onChange(e.target.value, about) }} />
            {nameBad && <p id="connect-name-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{nameBad}</p>}
          </div>
          <div>
            <Label htmlFor="connect-about" className="mb-1.5 block text-sm font-strong">What it's for</Label>
            <Input id="connect-about" autoComplete="off" value={about} aria-invalid={aboutBad !== null} aria-describedby={aboutBad ? 'connect-about-problem' : undefined} onChange={e => { setToggled(true); onChange(name, e.target.value) }} />
            {aboutBad && <p id="connect-about-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{aboutBad}</p>}
          </div>
        </div>
      )}
    </>
  )
}

/** A sign-in: one button to the tool, and where the person signs in named under it before anyone leaves. */
export function SignInBody({ name, host, busy, onSignIn, children }: {
  name: string; host: string | null; busy: boolean; onSignIn: () => void; children?: ReactNode
}) {
  return (
    <div>
      {children}
      <Button size="lg" className={`mt-6 w-full ${LONG_LABEL}`} disabled={busy} onClick={onSignIn}>Continue to {name}<Icon name="arrow_forward" size={17} /></Button>
      <p data-signin-host className="mt-3 text-center text-sm text-pretty text-foreground-3">
        {host !== null && <>You sign in at <span className="font-mono text-sm">{host}</span>. </>}Your password stays with {name}.
      </p>
    </div>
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

/** A login server that doesn't take Inhouse by itself: the team registers an app there and pastes its ID and secret (write-only). */
export function AppBody({ name, host, busy, onSave, children }: {
  name: string; host: string | null; busy: boolean; onSave: (clientId: string, clientSecret: string | null) => void
  /** Above the button (Who uses it). */
  children?: ReactNode
}) {
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const idBad = credentialProblem(id.trim(), 512)
  const secretBad = credentialProblem(secret, 4096)
  const held = busy || id.trim() === '' || idBad !== null || secretBad !== null
  return (
    // The secret empties as it's sent, win or lose.
    <form onSubmit={e => { e.preventDefault(); if (!held) { const sent = secret; setSecret(''); onSave(id.trim(), sent === '' ? null : sent) } }}>
      <p className={SUB}>
        {host !== null && <><span className={MONO}>{host}</span> doesn't take Inhouse by itself. </>}
        Register an app there, then paste its ID and secret. {name} can't be signed in to without it.
      </p>
      <div className="mt-4">
        <Label htmlFor="connect-client-id" className="mb-1.5 block text-sm font-strong">Client ID</Label>
        <Input id="connect-client-id" className="font-mono text-sm" autoComplete="off" autoCapitalize="none" spellCheck={false} data-write-only value={id} aria-invalid={idBad ? true : undefined} aria-describedby={idBad ? 'connect-client-id-problem' : undefined} onChange={e => setId(e.target.value)} />
        {idBad && <p id="connect-client-id-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{idBad}</p>}
      </div>
      <SecretField id="connect-client-secret" label="Client secret" value={secret} onChange={setSecret} problem={secretBad} hint="Pasted once. No one can view it after that." />
      {children}
      <Button type="submit" size="lg" className={`mt-6 w-full ${LONG_LABEL}`} disabled={held}>{host !== null ? `Save app and sign in at ${host}` : 'Save app and sign in'}</Button>
    </form>
  )
}

/** An API key: write-only, checked with the tool before it's saved. Where it goes is shown, and the team can change it before the first save. */
export function KeyBody({ name, host, busy, place, onPlace, onSave, children }: {
  /** `host`: where the key goes. Null for a built connector, whose hosts are its own reviewed config and not the screen's to name. */
  name: string; host: string | null; busy: boolean
  /** The header and prefix the key goes in. `onPlace` is absent once the connection exists (the hub holds where it goes). */
  place?: { header: string; prefix: string }; onPlace?: (p: { header: string; prefix: string }) => void
  onSave: (key: string) => void
  /** Above the button (Who uses it). */
  children?: ReactNode
}) {
  const [key, setKey] = useState('')
  const [editing, setEditing] = useState(false)
  const [where, setWhere] = useState(false)
  const bad = place ? keyPlaceProblem(place) : null
  const keyBad = credentialProblem(key, 4096)
  return (
    // The field empties as it's sent, win or lose: a refused key is pasted again, and none lingers on the page.
    <form onSubmit={e => { e.preventDefault(); if (!busy && key !== '' && bad === null && keyBad === null) { const sent = key; setKey(''); onSave(sent) } }}>
      <SecretField id="connect-key" label="API key" value={key} onChange={setKey} problem={keyBad}
        aside={<Button variant="link" size="sm" aria-expanded={where} onClick={() => setWhere(w => !w)}>Where to find it</Button>}
        hint={`Paste it once. We check it with ${name} before saving, and no one can view it after that.`} />
      {where && <p data-key-where className="mt-2 text-sm text-pretty text-foreground-2">In {name}'s settings, usually under API, Developers or Integrations. Make a key there for Inhouse, then paste it here.</p>}
      {/* Separate lists with the edit panel between them: a definition list holds only its terms and values. */}
      <dl className="m-0 mt-3.5">
        <Row k="Sent as">
          <span className="flex items-center gap-2">
            <span className={`${MONO} min-w-0 flex-1 wrap-anywhere`}>{place ? keyPlaceLine(place) : 'Where the tool expects it'}</span>
            {place && onPlace && <Button variant="ghost" size="sm" aria-expanded={editing} aria-label={editing ? 'Done editing where the key goes' : 'Edit where the key goes'} onClick={() => setEditing(e => !e)}>{editing ? 'Done' : 'Edit'}</Button>}
          </span>
        </Row>
      </dl>
      {editing && place && onPlace && (
          <div className="grid gap-3.5 py-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="connect-key-header" className="mb-1.5 block text-sm font-strong">Header name</Label>
              <Input id="connect-key-header" className="font-mono text-sm" autoComplete="off" spellCheck={false} value={place.header} onChange={e => onPlace({ ...place, header: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="connect-key-prefix" className="mb-1.5 block text-sm font-strong">Before the key</Label>
              <Input id="connect-key-prefix" className="font-mono text-sm" autoComplete="off" spellCheck={false} value={place.prefix} onChange={e => onPlace({ ...place, prefix: e.target.value })} />
            </div>
            {bad && <p role="alert" className="text-sm text-destructive-text sm:col-span-2">{bad}</p>}
          </div>
      )}
      {host !== null && (
        <dl className="m-0">
          <Row k="Only sent to" joined={!editing}><span className={MONO}>{host}</span></Row>
        </dl>
      )}
      {children}
      <Button type="submit" size="lg" className="mt-6 w-full" disabled={busy || key === '' || bad !== null || keyBad !== null}>Connect</Button>
    </form>
  )
}

/** No MCP server at the address, but a built connector the hub carries names its host: the built connector choice. */
export function ConnectorBody({ name, busy, onStart, onNotNow, children }: { name: string; busy: boolean; onStart: () => void; onNotNow: () => void; children?: ReactNode }) {
  return (
    <div>
      <p className={SUB}>{name} has no MCP server. It may have an API, but there's no MCP address to connect. We can build a small connector for it.</p>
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
      <p className={SUB}><span className={MONO}>{host}</span> answers with no sign-in, so {name} goes straight to the review.</p>
      {children}
      <Button size="lg" className="mt-6 w-full" disabled={busy} onClick={onContinue}>Continue to the tools</Button>
    </div>
  )
}
