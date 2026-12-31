// The connect dialog's step for a connector that signs in, needs no sign-in or takes a key: what it may do, who uses it and
// one main button; a login server that takes only the team's own app (register it, then paste its ID and secret); an API
// key, found or used instead of a sign-in. Each view holds its own fields, so its main button knows when it can go. A key
// or a client secret is a write-only field: no reveal, and nothing shows it back.
import { Fragment, useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { Button, Icon, Segmented } from '../../../ui'
import type { CatalogEntry } from '../../../../shared/catalog'
import { PERSONAL_NOTE } from '../page/view'
import { Body, BusyTile, Fact, Head, MainButton, Points } from './ConnectDialog'
import { NameFields, Row, SecretField } from './FoundStep'
import { aboutProblem, appWhere, credentialProblem, keyPlaceLine, keyPlaceProblem, keyWhere, nameProblem, shortAddress } from './flow'
import type { WhoUses } from './flow'
import { scopeLines, scopeSummary } from './scope-words'

/** What every view shares: the head, and what a view shows over its own step. */
export type Frame = {
  mark: ReactNode; title: string; sub: ReactNode; heading: RefObject<HTMLHeadingElement | null>; onClose: () => void
  /** A refusal, in place of what it may do. */
  notice?: ReactNode
  /** A chat card's warning. */
  top?: ReactNode
  /** What was found (`FoundFacts`), or null. */
  facts: ReactNode
}
/** A quiet link under the main button. */
export type Link = { label: string; onClick: () => void }

const Framed = ({ frame: { mark, title, sub, heading, onClose, notice, top }, children }: { frame: Frame; children: ReactNode }) => (
  <>
    <Head heading={heading} mark={mark} title={title} sub={sub} onClose={onClose} />
    <Body>{notice}{top}{children}</Body>
  </>
)

/** Under the main button: a line on where it leads, then the other ways in. */
function Under({ links, busy, children }: { links: readonly (Link | null | undefined)[]; busy: boolean; children?: ReactNode }) {
  const shown = links.filter(l => l != null)
  if (shown.length === 0 && !children) return null
  return (
    <div className="-mt-2 flex flex-col items-center gap-2 text-center text-sm text-pretty text-muted-foreground">
      {children}
      {shown.length > 0 && (
        <div className="flex flex-wrap justify-center gap-x-5 gap-y-1">
          {shown.map(l => <Button key={l.label} variant="link" className="text-brand hover:text-brand-text" disabled={busy} onClick={l.onClick}>{l.label}</Button>)}
        </div>
      )}
    </div>
  )
}

/** The heading of a step with fields: which of two it is, what to do, and one line under it. */
function StepHead({ of, title, lead }: { of?: string; title: string; lead?: ReactNode }) {
  return (
    <div>
      {of !== undefined && <p data-step-of className="text-sm text-muted-foreground">{of}</p>}
      <h3 className="text-md font-medium text-pretty">{title}</h3>
      {lead !== undefined && <p className="mt-0.5 text-base text-pretty wrap-anywhere text-muted-foreground">{lead}</p>}
    </div>
  )
}

const MONO_HOST = 'font-mono text-sm text-foreground'

/** "Where to find it", under a step's fields: its one hint, folded until asked. */
function WhereToFind({ text, startOpen = false }: { text: string; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen)
  return (
    <div className="mt-2">
      <Button variant="link" aria-expanded={open} onClick={() => setOpen(o => !o)} className="gap-0.5 text-brand hover:text-brand-text">
        Where to find it<Icon name={open ? 'expand_less' : 'expand_more'} size={16} />
      </Button>
      {open && <p data-where className="mt-1 text-sm text-pretty text-muted-foreground">{text}</p>}
    </div>
  )
}

/** The address the team's app is registered with, to copy exactly: a wrong one fails on the login server's own page. */
function CallbackField({ address }: { address: string }) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
  const copy = () => {
    // The clipboard can refuse (an insecure page, a denied permission): the button then says so, never claims a copy.
    if (!navigator.clipboard) { setCopied('failed'); return }
    navigator.clipboard.writeText(address).then(() => setCopied('yes'), (e: unknown) => { console.warn('Inhouse: could not copy the callback address.', e); setCopied('failed') })
  }
  return (
    <div>
      <p id="connect-callback-label" className="mb-1.5 text-sm">Callback address</p>
      <div className="flex min-h-11 items-center gap-2 rounded-plugin-control bg-tile py-1.25 pr-1.25 pl-3.5">
        <span data-redirect-address aria-labelledby="connect-callback-label" className="min-w-0 flex-1 font-mono text-sm wrap-anywhere text-foreground">
          {/* A line ends after a slash where it can, so no last letter is left alone. */}
          {address.split(/(?<=[^/]\/)(?=[^/])/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}
        </span>
        <Button variant="outline" size="sm" onClick={copy}>
          <Icon name={copied === 'yes' ? 'check' : 'content_copy'} size={15} />{copied === 'yes' ? 'Copied' : copied === 'failed' ? "Couldn't copy" : 'Copy'}
        </Button>
      </div>
    </div>
  )
}

/**
 * What the sign-in will ask for: the strongest permission in words and how many more, and See all as a popover, so the
 * dialog keeps its height. The scopes are the login server's own strings: only text, never markup or a link.
 */
function Permissions({ host, scopes }: { host: string | null; scopes: readonly string[] }) {
  const sum = scopeSummary(host, scopes)
  if (sum === null) return null
  const lines = scopeLines(host, scopes)
  return (
    <Popover>
      <PopoverAnchor asChild>
        <div data-scopes className="flex items-start gap-2.75 rounded-2xl bg-tile p-4 text-sm text-foreground-2">
          <Icon name="shield_lock" size={20} className=" flex-none text-foreground-3" />
          <p className="min-w-0 flex-1 text-pretty">
            {sum.lead}{sum.strong !== null && <span className="font-strong text-foreground">{sum.strong}</span>}{sum.tail}{' '}
            <PopoverTrigger asChild>
              <Button variant="quiet" className="group gap-0.5 align-baseline text-sm font-strong whitespace-nowrap text-brand-text">
                {sum.count === 1 ? 'See it' : `See all ${sum.count}`}<Icon name="expand_more" size={16} className="group-data-[state=open]:rotate-180" />
              </Button>
            </PopoverTrigger>
          </p>
        </div>
      </PopoverAnchor>
      <PopoverContent align="start" aria-label="What signing in asks for" className="w-103 px-4 pt-3 pb-3.5">
        <p className="border-b border-divider pb-2 text-xs text-muted-foreground">At sign-in, {host ?? 'the login server'} asks for {lines.length === 1 ? 'this' : `these ${lines.length}`}</p>
        <ul data-scope-list className="m-0 mt-2.5 grid list-none grid-cols-2 gap-x-5 gap-y-1.5 p-0 text-sm text-foreground-2">
          {lines.map(l => (
            <li key={`${l.raw ? 'r' : 'w'}:${l.text}`} className="flex min-w-0 items-baseline gap-2">
              <span aria-hidden="true" className="size-1 flex-none -translate-y-0.5 rounded-full bg-foreground-3" />
              <span className={cn('min-w-0 wrap-anywhere', l.raw && 'font-mono text-xs')}>{l.text}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/** Who uses it: Whole team (the default) or Just me. Just me says what that means, and where its files go. */
export function WhoRow({ value, onChange, children }: { value: WhoUses; onChange: (v: WhoUses) => void; children?: ReactNode }) {
  return (
    <div data-who>
      <div className="flex items-center justify-between gap-4 text-base">
        <span>Who uses it</span>
        <Segmented label="Who uses it" value={value} options={[['everyone', 'Whole team'], ['me', 'Just me']]} onChange={onChange} className="flex-none" />
      </div>
      {value === 'me' && <p className="mt-2 text-sm text-pretty text-muted-foreground">Only your tasks and routines can use it. {PERSONAL_NOTE}</p>}
      {children}
    </div>
  )
}

/** The name the connector will have and what it's for: Name, with Edit while it can still change. */
function NameFact({ name, about, who, onChange }: { name: string; about: string; who: WhoUses; onChange?: (name: string, about: string) => void }) {
  // A name or line that can't be saved holds the main button, so its fields are always open then: the reason is never hidden.
  const bad = onChange !== undefined && (nameProblem(name, who) !== null || aboutProblem(about) !== null)
  // Opens at once when what was filled in can't be saved, and stays open once the person types.
  const [toggled, setToggled] = useState(bad)
  const open = onChange !== undefined && (toggled || bad)
  return (
    <>
      <Fact k="name" label="Name" action={onChange !== undefined && (
        <Button variant="link" disabled={bad} className="text-brand hover:text-brand-text" aria-expanded={open} aria-label={open ? 'Done editing name' : 'Edit name'} onClick={() => setToggled(o => !o)}>{open ? 'Done' : 'Edit'}</Button>
      )}>{name === '' ? 'No name yet' : name}</Fact>
      {open && onChange !== undefined && (
        <NameFields className="grid gap-4 pt-2" who={who} name={name} about={about} onChange={(n, a) => { setToggled(true); onChange(n, a) }} />
      )}
    </>
  )
}

/** What was found: the address (Change while nothing is prepared, and where it moved) and the name (Edit while it can change). */
export function FoundFacts({ address, moved, busy, onChangeAddress, name, about, who, onName }: {
  /** Null when the connector's row names it (a catalog one) or a built connector's own config does. */
  address: string | null; moved: string | null; busy: boolean; onChangeAddress?: () => void
  name: string; about: string; who: WhoUses; onName?: (name: string, about: string) => void
}) {
  return (
    <div data-facts>
      {address !== null && (
        <Fact k="address" label="Address" action={onChangeAddress && <Button variant="link" disabled={busy} className="text-brand hover:text-brand-text" aria-label="Change the address" onClick={onChangeAddress}>Change</Button>}>
          <span className="font-mono">{shortAddress(address)}</span>
        </Fact>
      )}
      {moved !== null && (
        <p data-address-moved className="pb-1.5 text-sm text-pretty wrap-anywhere text-muted-foreground">
          That address moved to <span className="font-mono text-foreground">{shortAddress(moved)}</span>, so that's the one Inhouse will use.
        </p>
      )}
      <NameFact name={name} about={about} who={who} onChange={onName} />
    </div>
  )
}

/** A sign-in that also goes to a host its page doesn't show (shared/login-server.ts `otherLoginHosts`): which, and the Admin's word that they know it. `tool`: the tool's own host, said when the page is another's. */
export function OtherHosts({ page, hosts, tool, known, onKnown }: { page: string; hosts: readonly string[]; tool: string | null; known: boolean; onKnown: (known: boolean) => void }) {
  const names = hosts.map((h, i) => <span key={h}>{i > 0 && ' and '}<span className={MONO_HOST}>{h}</span></span>)
  const one = hosts.length === 1
  return <>
    {tool !== null && <p data-tool-gets className="text-sm text-pretty wrap-anywhere text-muted-foreground">Once you sign in, <span className={MONO_HOST}>{tool}</span> can use that account.</p>}
    {hosts.length > 0 && <div data-other-hosts>
      <p className="text-sm text-pretty wrap-anywhere text-warning-text">You sign in at <span className={MONO_HOST}>{page}</span>, but {names} {one ? 'gets' : 'get'} the sign-in and could use that account.</p>
      <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-2xl ring-1 ring-border px-4 py-3">
        <Checkbox checked={known} onCheckedChange={v => onKnown(v === true)} className="mt-0.5" />
        <span className="min-w-0 flex-1 text-base wrap-anywhere text-foreground">I know {names} and trust {one ? 'it' : 'them'} with this account</span>
      </label>
    </div>}
  </>
}

/**
 * Ready to connect: what it may do, who uses it and the one button. Where the person signs in is named under it, before
 * anyone leaves. While the browser is on its way there, only that shows.
 */
export function ReadyView({ frame, name, known, host, action, scopes = [], busy, hold = false, checking = false, waiting = false, again = false, links = [], note, onGo, children }: {
  frame: Frame; name: string
  /** The catalog entry this connect is for, or null for an address Inhouse doesn't know. */
  known: CatalogEntry | null
  /** Where the person signs in, or null when that isn't known (or there's no sign-in). */
  host: string | null
  action: string; scopes?: readonly string[]; busy: boolean
  /** Another host gets the sign-in and the Admin hasn't said they know it: only the main button waits. */
  hold?: boolean
  /** Its address is being checked. */
  checking?: boolean
  /** The browser is on its way to the sign-in page. */
  waiting?: boolean
  /** It was connected before, and only its sign-in is new. */
  again?: boolean
  links?: readonly (Link | null | undefined)[]
  /** In place of where the person signs in (a connector that needs no sign-in, the demo). */
  note?: ReactNode; onGo: () => void
  children?: ReactNode
}) {
  if (waiting) {
    return (
      <Framed frame={frame}>
        <BusyTile data-waiting under={host !== null ? <>Opening <span className={MONO_HOST}>{host}</span>. You come back here once you've signed in.</> : "You come back here once you've signed in."}>Finish signing in on the {name} page</BusyTile>
      </Framed>
    )
  }
  return (
    <Framed frame={frame}>
      {!frame.notice && <Points known={known} again={again} />}
      <Permissions host={host} scopes={scopes} />
      {frame.facts}
      {children}
      <MainButton disabled={busy || hold} onClick={onGo}>{checking ? <><Spinner aria-hidden="true" />Checking</> : action}</MainButton>
      <Under links={links} busy={busy}>
        {note ?? (host !== null && <p data-signin-host>You sign in at <span className={cn(MONO_HOST, 'wrap-anywhere')}>{host}</span>. Your password stays with {name}.</p>)}
      </Under>
    </Framed>
  )
}

/** Step 1 of the team's own app: where to register it, the callback address to give it, and what the sign-in asks for. */
export function RegisterView({ frame, name, host, redirectUri, scopes, busy, links, onNext }: {
  frame: Frame; name: string; host: string | null; redirectUri: string | null; scopes: readonly string[]; busy: boolean
  links: readonly (Link | null)[]; onNext: () => void
}) {
  return (
    <Framed frame={frame}>
      <StepHead of="Step 1 of 2" title={`Register an app at ${name}`}
        lead={<>Register it for your team at <span className={MONO_HOST}>{host ?? name}</span>{redirectUri !== null ? ', with this callback address.' : '.'}</>} />
      {redirectUri !== null && <CallbackField address={redirectUri} />}
      <Permissions host={host} scopes={scopes} />
      {frame.facts}
      <MainButton disabled={busy} onClick={onNext}>Add ID and secret</MainButton>
      <Under links={links} busy={busy} />
    </Framed>
  )
}

/**
 * Step 2 of the team's own app: its ID and secret. After the login server turned an app away, the ID comes back as it
 * was sent, the secret is empty and has the focus, and Where to find it is open.
 */
export function PasteView({ frame, name, host, keptId, refused, busy, hold, links, onSave, children }: {
  frame: Frame; name: string; host: string | null; keptId: string; refused: boolean; busy: boolean
  /** As `ReadyView`'s: the secret goes to that host too. */
  hold: boolean
  links: readonly (Link | null)[]; onSave: (clientId: string, clientSecret: string | null) => void
  children?: ReactNode
}) {
  const [id, setId] = useState(keptId)
  const [secret, setSecret] = useState('')
  const secretRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (refused) secretRef.current?.focus({ preventScroll: true }) }, [refused])
  const idBad = credentialProblem(id.trim(), 512)
  const secretBad = credentialProblem(secret, 4096)
  const held = busy || hold || id.trim() === '' || idBad !== null || secretBad !== null
  return (
    <Framed frame={frame}>
      {/* The secret empties as it's sent, win or lose. */}
      <form className="flex flex-col gap-5.5" onSubmit={e => { e.preventDefault(); if (!held) { const sent = secret; setSecret(''); onSave(id.trim(), sent === '' ? null : sent) } }}>
        {!(refused && frame.notice) && <StepHead of="Step 2 of 2" title="Paste its ID and secret" lead="Paste the ID and secret from your new app." />}
        <div>
          <Label htmlFor="connect-client-id" className="mb-1.5 block text-sm">Client ID</Label>
          <Input id="connect-client-id" className="font-mono" autoComplete="off" autoCapitalize="none" spellCheck={false} data-write-only value={id} aria-invalid={idBad ? true : undefined} aria-describedby={idBad ? 'connect-client-id-problem' : undefined} onChange={e => setId(e.target.value)} />
          {idBad && <p id="connect-client-id-problem" role="alert" className="mt-1.75 text-sm text-destructive-text">{idBad}</p>}
          <SecretField id="connect-client-secret" label="Client secret" value={secret} onChange={setSecret} problem={secretBad} inputRef={secretRef} hint="Pasted once. No one can view it after that." />
          <WhereToFind startOpen={refused} text={appWhere(host, name)} />
        </div>
        {frame.facts}
        {children}
        <MainButton type="submit" disabled={held}>{host !== null ? `Save app and sign in at ${host}` : 'Save app and sign in'}</MainButton>
      </form>
      <Under links={links} busy={busy} />
    </Framed>
  )
}

/** An API key: write-only, checked with the tool before it's saved. Where it goes is shown, and can change before the first save. */
export function KeyView({ frame, name, host, busy, instead, place, onPlace, links, onSave, children }: {
  /** `host`: where the key goes. Null for a built connector, whose hosts are its own reviewed config and not the screen's to name. */
  frame: Frame; name: string; host: string | null; busy: boolean
  /** Used in place of a sign-in the address offers. */
  instead: boolean
  /** The header and prefix the key goes in. `onPlace` is absent once the key path is set (the hub holds where it goes). */
  place?: { header: string; prefix: string }; onPlace?: (p: { header: string; prefix: string }) => void
  /** Sign in instead, while nothing was saved on the key path. */
  links: readonly (Link | null)[]
  onSave: (key: string) => void
  children?: ReactNode
}) {
  const [key, setKey] = useState('')
  const [editing, setEditing] = useState(false)
  const bad = place ? keyPlaceProblem(place) : null
  const keyBad = credentialProblem(key, 4096)
  const held = busy || key === '' || bad !== null || keyBad !== null
  return (
    <Framed frame={frame}>
      {/* The field empties as it's sent, win or lose: a refused key is pasted again, and none lingers on the page. */}
      <form className="flex flex-col gap-5.5" onSubmit={e => { e.preventDefault(); if (!held) { const sent = key; setKey(''); onSave(sent) } }}>
        <StepHead title={`Paste your ${name} API key`} lead={instead ? 'Use it instead of signing in.' : undefined} />
        <div>
          <SecretField id="connect-key" label="API key" value={key} onChange={setKey} problem={keyBad} flush
            hint={`Checked with ${name} before saving. No one can view it after.`} />
          <WhereToFind text={keyWhere(host, name)} />
        </div>
        <div>
          {/* Separate lists with the edit panel between them: a definition list holds only its terms and values. */}
          <dl className="m-0">
            <Row k="Sent as">
              <span className="flex items-center gap-2">
                <span className="min-w-0 flex-1 font-mono text-sm wrap-anywhere text-foreground">{place ? keyPlaceLine(place) : 'Where the tool expects it'}</span>
                {place && onPlace && <Button variant="link" className="text-brand hover:text-brand-text" aria-expanded={editing} aria-label={editing ? 'Done editing where the key goes' : 'Edit where the key goes'} onClick={() => setEditing(e => !e)}>{editing ? 'Done' : 'Edit'}</Button>}
              </span>
            </Row>
          </dl>
          {editing && place && onPlace && (
            <div className="grid grid-cols-2 gap-3 py-3">
              <div>
                <Label htmlFor="connect-key-header" className="mb-1.5 block text-sm">Header name</Label>
                <Input id="connect-key-header" className="font-mono" autoComplete="off" spellCheck={false} value={place.header} onChange={e => onPlace({ ...place, header: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="connect-key-prefix" className="mb-1.5 block text-sm">Before the key</Label>
                <Input id="connect-key-prefix" className="font-mono" autoComplete="off" spellCheck={false} value={place.prefix} onChange={e => onPlace({ ...place, prefix: e.target.value })} />
              </div>
              {bad && <p role="alert" className="col-span-2 text-sm text-destructive-text">{bad}</p>}
            </div>
          )}
          {host !== null && <dl className="m-0"><Row k="Only sent to" joined={!editing}><span className="font-mono text-sm text-foreground">{host}</span></Row></dl>}
        </div>
        {frame.facts}
        {children}
        <MainButton type="submit" disabled={held}>Save key and connect</MainButton>
      </form>
      <Under links={links} busy={busy} />
    </Framed>
  )
}
