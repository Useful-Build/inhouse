// Step 2: what we found (Stage 1 M4-U1, mockups 3B and 4 in the ladder). One body per kind of address: a sign-in, a sign-in that
// needs a registered app, an API key, no MCP server (the built connector choice). The sign-in's host is named first, in words and
// on the button, before anyone leaves (N40). A key or a client secret is a write-only field: no reveal, and nothing shows it back (N42).
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '../../../ui'
import { LONG_LABEL } from '../long-label'
import { aboutProblem, credentialProblem, keyPlaceLine, keyPlaceProblem, nameProblem } from './flow'

const SUB = 'mt-1 text-sm text-pretty text-foreground-3'
const MONO = 'font-mono text-sm text-foreground'

/** A value that can't be read back: dots, no reveal, and nothing a browser or a password manager offers to keep. */
export function SecretField({ id, label, value, onChange, hint, problem }: { id: string; label: string; value: string; onChange: (v: string) => void; hint?: string; problem?: string | null }) {
  const describedBy = [problem ? `${id}-problem` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined
  return (
    <div className="mt-4">
      <Label htmlFor={id} className="mb-1.5 block text-sm font-strong">{label}</Label>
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

/** The name the tool will have (its tools start with it, N45) and what it's for, which the team can change before it's saved. */
export function Details({ name, about, onChange }: { name: string; about: string; onChange: (name: string, about: string) => void }) {
  const [open, setOpen] = useState(false)
  const nameBad = nameProblem(name)
  const aboutBad = aboutProblem(about)
  return (
    <>
      <dl className="m-0 mt-3.5">
        <Row k="Called">
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1">{name === '' ? 'No name yet' : name}</span>
            <Button variant="ghost" size="sm" aria-expanded={open} aria-label={open ? 'Done editing name' : 'Edit name'} onClick={() => setOpen(o => !o)}>{open ? 'Done' : 'Edit'}</Button>
          </span>
        </Row>
      </dl>
      {open && (
        <div className="grid gap-3.5 border-b border-divider py-3">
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
      )}
    </>
  )
}

/** Whether the Admin may be asked to sign in or add the key: offered before the connection exists, not after. */
type Admin = 'offer' | 'none'

/** A sign-in (N40). `host` is the login page's, named before the button and on it. */
export function SignInBody({ name, host, busy, admin, onSignIn, children }: {
  name: string; host: string | null; busy: boolean; admin: Admin; onSignIn: (admin: boolean) => void; children?: ReactNode
}) {
  return (
    <div>
      <p className={SUB}>
        {host !== null && <><span className={MONO}>{host}</span> is where you sign in. </>}
        Someone with a {name} account signs in once, and the password stays with {name}.
      </p>
      {children}
      <div className="mt-3.5 flex flex-wrap gap-2.5">
        <Button size="lg" className={LONG_LABEL} disabled={busy} onClick={() => onSignIn(false)}>{host !== null ? `Sign in at ${host}` : 'Sign in'}</Button>
        {admin === 'offer' && <Button variant="outline" size="lg" disabled={busy} onClick={() => onSignIn(true)}>Let the Admin sign in</Button>}
      </div>
    </div>
  )
}

/** A login server that doesn't take Inhouse by itself: the team registers an app there and pastes its ID and secret (write-only). */
export function AppBody({ name, host, busy, onSave }: {
  name: string; host: string | null; busy: boolean; onSave: (clientId: string, clientSecret: string | null) => void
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
      <div className="mt-3.5 flex flex-wrap gap-2.5">
        <Button type="submit" size="lg" disabled={held}>{host !== null ? `Save app and sign in at ${host}` : 'Save app and sign in'}</Button>
      </div>
    </form>
  )
}

/** An API key (N42): write-only, checked with the tool before it's saved. Where it goes is shown, and the team can change it before the first save. */
export function KeyBody({ name, host, busy, admin, place, onPlace, onSave, onAdmin }: {
  name: string; host: string; busy: boolean; admin: Admin
  /** The header and prefix the key goes in. `onPlace` is absent once the connection exists (the hub holds where it goes). */
  place?: { header: string; prefix: string }; onPlace?: (p: { header: string; prefix: string }) => void
  onSave: (key: string) => void; onAdmin?: () => void
}) {
  const [key, setKey] = useState('')
  const [editing, setEditing] = useState(false)
  const bad = place ? keyPlaceProblem(place) : null
  const keyBad = credentialProblem(key, 4096)
  return (
    // The field empties as it's sent, win or lose: a refused key is pasted again, and none lingers on the page.
    <form onSubmit={e => { e.preventDefault(); if (!busy && key !== '' && bad === null && keyBad === null) { const sent = key; setKey(''); onSave(sent) } }}>
      <p className={SUB}>Paste it once. We check it with {name} before saving, and no one can view it after that.</p>
      <SecretField id="connect-key" label="API key" value={key} onChange={setKey} problem={keyBad} />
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
      <dl className="m-0">
        <Row k="Only sent to" joined={!editing}><span className={MONO}>{host}</span></Row>
      </dl>
      <div className="mt-3.5 flex flex-wrap gap-2.5">
        <Button type="submit" size="lg" disabled={busy || key === '' || bad !== null || keyBad !== null}>Check and save key</Button>
        {admin === 'offer' && onAdmin && <Button variant="outline" size="lg" disabled={busy || bad !== null} onClick={() => { setKey(''); onAdmin() }}>Let the Admin add it</Button>}
      </div>
    </form>
  )
}

/** No MCP server at the address: the built connector choice (mockup 4ii). Its real run is M4-J's. */
export function ConnectorBody({ name, busy, onStart, onNotNow }: { name: string; busy: boolean; onStart: () => void; onNotNow: () => void }) {
  return (
    <div>
      <p className={SUB}>{name} has no MCP server. It may have an API, but there's no MCP address to connect. We can build a small connector for it.</p>
      <dl className="m-0 mt-3.5">
        <Row k="How">Your coding agent writes it from the connector kit.</Row>
        <Row k="Reads and writes">Marked by hand for each tool. Anything unmarked counts as a write.</Row>
        <Row k="The key">Kept by Inhouse. The connector never holds it.</Row>
      </dl>
      <div className="mt-3.5 flex flex-wrap gap-2.5">
        <Button size="lg" disabled={busy} onClick={onStart}>Start a built connector</Button>
        <Button variant="ghost" size="lg" disabled={busy} onClick={onNotNow}>Not now</Button>
      </div>
    </div>
  )
}

/** A built connector was asked for: it shows under Being connected until it's ready. */
export function ConnectorQueued({ name }: { name: string }) {
  return <p className={SUB}>The job is filed. Your coding agent writes the {name} connector, and it shows under Being connected on the Tools page until it's ready.</p>
}

/** The Admin was asked (the "Let the Admin ..." buttons): this step now waits for them. */
export function WaitingForAdmin({ what }: { what: 'sign in' | 'add the key' }) {
  return <p className={SUB}>Waiting for your Admin to {what}. They'll find it on the Tools page, and you'll be told when it's done. You can {what} yourself in the meantime.</p>
}

/** A tool that answers with no sign-in (the review needs a name first only when the automatic setup was refused). */
export function OpenBody({ name, host, busy, onContinue }: { name: string; host: string; busy: boolean; onContinue: () => void }) {
  return (
    <div>
      <p className={SUB}><span className={MONO}>{host}</span> answers with no sign-in, so {name} goes straight to the review.</p>
      <div className="mt-3.5"><Button size="lg" disabled={busy} onClick={onContinue}>Continue to the tools</Button></div>
    </div>
  )
}
