// The connect window's steps for a tool that signs in or takes a key: the steps window (ConnectDialog.tsx `StepsFrame`)
// with the steps in its rail and only the step in hand in its pane. A sign-in; a login server that takes only the team's
// own app (register it, then paste its ID and secret); an API key, found or used instead of a sign-in. Each view holds its
// own fields, so its foot's main button knows when it can go. A key or a client secret is a write-only field: no reveal,
// and nothing shows it back.
import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { Button, Icon, Segmented } from '../../../ui'
import { LONG_LABEL } from '../long-label'
import { LIBRARY_NOTE } from '../page/view'
import { Fact, Facts, StepList, StepsFrame } from './ConnectDialog'
import type { RailStep } from './ConnectDialog'
import { SecretField } from './FoundStep'
import { aboutProblem, appWhere, credentialProblem, keyPlaceLine, keyPlaceProblem, keyWhere, nameProblem, shortAddress } from './flow'
import type { WhoUses } from './flow'
import { scopeLines, scopeSummary } from './scope-words'

/** What every view shares: the window's head and the facts at the rail's foot. */
export type Frame = {
  mark: ReactNode; title: string; sub: ReactNode; heading: RefObject<HTMLHeadingElement | null>; onClose: () => void
  /** What was found (ConnectDialog.tsx `Facts`), under the steps. */
  facts: ReactNode
}
/** A quiet link in the foot. */
export type Link = { label: string; onClick: () => void }

/** The form every view's fields sit in: the foot's main button submits it, so Enter in a field does too. */
const FORM = 'connect-step-form'

/** The foot: Back on the left (else the other way in), the other way beside the main button when Back is there. */
function Foot({ back, alt, busy, children }: { back?: Link | null; alt?: Link | null; busy: boolean; children: ReactNode }) {
  const quiet = (l: Link, icon?: string) => (
    <Button variant="quiet" className="gap-1 text-sm" disabled={busy} onClick={l.onClick}>{icon && <Icon name={icon} size={16} />}{l.label}</Button>
  )
  return (
    <>
      {back ? quiet(back, 'arrow_back') : alt ? quiet(alt) : null}
      <span className="flex-1" />
      {back && alt && quiet(alt)}
      {children}
    </>
  )
}

/** The step's heading in the pane, and one line under it. */
function PaneHead({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <>
      <h3 className="text-xl font-semibold text-pretty">{title}</h3>
      {lead !== undefined && <p className="mt-1 text-base text-pretty text-foreground-3">{lead}</p>}
    </>
  )
}

const MONO_HOST = 'font-mono text-sm text-foreground'

/** "Where to find it" in a step's rail line: the step's one hint, folded until asked. */
function WhereToFind({ open, onToggle, text }: { open: boolean; onToggle: () => void; text: string }) {
  return (
    <>
      <Button variant="quiet" aria-expanded={open} onClick={onToggle} className="gap-0.5 text-sm font-medium text-foreground-2">
        Where to find it<Icon name={open ? 'expand_less' : 'expand_more'} size={16} />
      </Button>
      {open && <p data-where className="mt-2 text-sm text-pretty text-foreground-2">{text}</p>}
    </>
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
    <div className="mt-7">
      <p id="connect-callback-label" className="mb-2 text-sm font-strong">Callback address</p>
      <div className="flex h-11 items-center gap-2 rounded-lg bg-muted pr-1.25 pl-3.5">
        <span data-redirect-address aria-labelledby="connect-callback-label" className="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{address}</span>
        <Button variant="outline" size="sm" className="bg-card" onClick={copy}>
          <Icon name={copied === 'yes' ? 'check' : 'content_copy'} size={15} />{copied === 'yes' ? 'Copied' : copied === 'failed' ? "Couldn't copy" : 'Copy'}
        </Button>
      </div>
    </div>
  )
}

/**
 * What the sign-in will ask for: the strongest permission in words and how many more, and See all as a popover, so the
 * window keeps its height. The scopes are the login server's own strings: only text, never markup or a link.
 */
function Permissions({ host, scopes }: { host: string | null; scopes: readonly string[] }) {
  const sum = scopeSummary(host, scopes)
  if (sum === null) return null
  const lines = scopeLines(host, scopes)
  return (
    <Popover>
      <PopoverAnchor asChild>
        <div data-scopes className="mt-7 flex items-start gap-3 rounded-xl bg-fill px-4 py-3 text-sm text-foreground-2">
          <Icon name="shield_lock" size={18} className="mt-px flex-none text-foreground-3" />
          <p className="min-w-0 flex-1 text-pretty">
            {sum.lead}{sum.strong !== null && <span className="font-strong text-foreground">{sum.strong}</span>}{sum.tail}{' '}
            <PopoverTrigger asChild>
              <Button variant="quiet" className="group gap-0.5 align-baseline text-sm font-strong whitespace-nowrap text-brand-text">
                See all {sum.count}<Icon name="expand_more" size={16} className="group-data-[state=open]:rotate-180" />
              </Button>
            </PopoverTrigger>
          </p>
        </div>
      </PopoverAnchor>
      <PopoverContent align="start" aria-label="What signing in asks for" className="w-140 px-4 pt-3 pb-3.5">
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

/** Who uses it, as one row: what it means on the left, Whole team or Just me on the right. */
export function WhoRow({ value, onChange, children }: { value: WhoUses; onChange: (v: WhoUses) => void; children?: ReactNode }) {
  return (
    <div data-who className="mt-8">
      <div className="flex items-center gap-6">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-strong text-foreground-2">Who uses it</p>
          <p className="mt-px text-sm text-pretty text-muted-foreground">{value === 'me' ? 'Only your tasks and routines can use it.' : 'Every task and routine on the team can use it.'}</p>
        </div>
        <Segmented label="Who uses it" value={value} options={[['everyone', 'Whole team'], ['me', 'Just me']]} onChange={onChange} className="w-54 flex-none *:flex-1" />
      </div>
      {value === 'me' && <p className="mt-2 text-sm text-pretty text-foreground">{LIBRARY_NOTE}</p>}
      {children}
    </div>
  )
}

/** The name the tool will have and what it's for, in the rail: Called, with Edit while it can still change. */
export function NameFact({ name, about, onChange }: { name: string; about: string; onChange?: (name: string, about: string) => void }) {
  const nameBad = nameProblem(name)
  const aboutBad = aboutProblem(about)
  // A name or line that can't be saved holds the main button, so its fields are always open then: the reason is never hidden.
  const bad = onChange !== undefined && (nameBad !== null || aboutBad !== null)
  // Opens at once when what was filled in can't be saved, and stays open once the person types.
  const [toggled, setToggled] = useState(bad)
  const open = onChange !== undefined && (toggled || bad)
  return (
    <div data-fact="name">
      <div className="flex min-h-8.5 items-center gap-2.5 text-sm text-foreground-2">
        <Icon name="badge" size={17} className="flex-none text-foreground-3" />
        <span className="min-w-0 flex-1 truncate"><span className="text-muted-foreground">Called</span>{'  '}{name === '' ? 'No name yet' : name}</span>
        {onChange !== undefined && (
          <Button variant="ghost" size="sm" disabled={bad} aria-expanded={open} aria-label={open ? 'Done editing name' : 'Edit name'} onClick={() => setToggled(o => !o)}>{open ? 'Done' : 'Edit'}</Button>
        )}
      </div>
      {open && onChange !== undefined && (
        <div className="grid gap-3 pt-1 pb-3">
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
    </div>
  )
}

/**
 * What was found, at the rail's foot: the address (Change while nothing is prepared, and where it moved), the name (Edit
 * while it can change) and what the agent does with the tool.
 */
export function FoundFacts({ address, moved, busy, onChangeAddress, name, about, onName }: {
  /** Null when the tool's row names it (a catalog tool) or a built connector's own config does. */
  address: string | null; moved: string | null; busy: boolean; onChangeAddress?: () => void
  name: string; about: string; onName?: (name: string, about: string) => void
}) {
  return (
    <Facts>
      {address !== null && (
        <Fact k="address" icon="link" action={onChangeAddress ? <Button variant="link" size="sm" disabled={busy} aria-label="Change the address" onClick={onChangeAddress}>Change</Button> : undefined}>
          <span className="font-mono text-sm">{shortAddress(address)}</span>
        </Fact>
      )}
      {moved !== null && (
        <p data-address-moved className="pb-1.5 text-sm text-pretty text-muted-foreground">
          That address moved to <span className="font-mono text-foreground">{shortAddress(moved)}</span>, so that's the one Inhouse will use.
        </p>
      )}
      <NameFact name={name} about={about} onChange={onName} />
      <Fact k="reads" icon="visibility"><span className="font-strong text-foreground">Reads freely</span></Fact>
      <Fact k="asks" icon="front_hand"><span className="font-strong text-foreground">Asks before it changes anything</span></Fact>
    </Facts>
  )
}

/** What a view puts above its step (a refusal, a chat card's warning) and under it (Who uses it, the demo's note). */
type Around = { notice?: ReactNode; top?: ReactNode; children?: ReactNode }

/** A sign-in that also goes to a host its page doesn't show (shared/login-server.ts `otherLoginHosts`): which, and the Admin's word that they know it. `tool`: the tool's own host, said when the page is another's. */
export function OtherHosts({ page, hosts, tool, known, onKnown }: { page: string; hosts: readonly string[]; tool: string | null; known: boolean; onKnown: (known: boolean) => void }) {
  const names = hosts.map((h, i) => <span key={h}>{i > 0 && ' and '}<span className={MONO_HOST}>{h}</span></span>)
  const one = hosts.length === 1
  return <>
    {tool !== null && <p data-tool-gets className="mt-5 text-sm text-pretty wrap-anywhere text-muted-foreground">Once you sign in, <span className={MONO_HOST}>{tool}</span> can use that account.</p>}
    {hosts.length > 0 && <div data-other-hosts className="mt-5">
      <p className="text-sm text-pretty wrap-anywhere text-warning-text">You sign in at <span className={MONO_HOST}>{page}</span>, but {names} {one ? 'gets' : 'get'} the sign-in and could use that account.</p>
      <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-xl border border-border px-3.5 py-3">
        <Checkbox checked={known} onCheckedChange={v => onKnown(v === true)} className="mt-0.5" />
        <span className="min-w-0 flex-1 text-base wrap-anywhere text-foreground">I know {names} and trust {one ? 'it' : 'them'} with this account</span>
      </label>
    </div>}
  </>
}

/** A sign-in: where the person signs in, named before anyone leaves, and what it will ask for when that's known. */
export function SignInView({ frame, name, host, scopes, busy, hold, waiting, back, alt, onSignIn, notice, top, children }: Around & {
  frame: Frame; name: string; host: string | null; scopes: readonly string[]; busy: boolean
  /** Another host gets the sign-in and the Admin hasn't said they know it: only the main button waits. */
  hold: boolean
  /** The browser is on its way to the sign-in page. */
  waiting: boolean
  back?: Link | null; alt?: Link | null; onSignIn: () => void
}) {
  const steps: RailStep[] = [
    { key: 'signin', title: `Sign in at ${name}`, detail: `Your password stays with ${name}.`, state: 'now' },
    { key: 'back', title: 'Come back here', detail: `${name} connects once you're back.`, state: 'next' },
  ]
  return (
    <StepsFrame {...frame} rail={<><StepList steps={steps} />{frame.facts}</>}
      foot={<Foot back={back} alt={alt} busy={busy}><Button size="lg" className={LONG_LABEL} disabled={busy || hold} onClick={onSignIn}>Continue to {name}<Icon name="arrow_forward" size={17} /></Button></Foot>}>
      {notice}{top}
      <div className={cn(notice && 'mt-6')}>
        <PaneHead title={`Sign in at ${name}`} lead={<span data-signin-host>{host !== null && <>You sign in at <span className={MONO_HOST}>{host}</span>. </>}Your password stays with {name}.</span>} />
      </div>
      {waiting
        ? <p data-waiting role="status" className="mt-7 flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden="true" />{host !== null ? <>Opening <span className={MONO_HOST}>{host}</span>. You come back here once you've signed in.</> : `Opening ${name}. You come back here once you've signed in.`}</p>
        : <>
            <Permissions host={host} scopes={scopes} />
            {children}
          </>}
    </StepsFrame>
  )
}

/** Step 1 of the team's own app: where to register it, the callback address to give it, and what the sign-in asks for. */
export function RegisterView({ frame, name, host, redirectUri, scopes, busy, alt, onNext, notice, top }: Around & {
  frame: Frame; name: string; host: string | null; redirectUri: string | null; scopes: readonly string[]; busy: boolean
  alt?: Link | null; onNext: () => void
}) {
  const at = host ?? name
  const steps: RailStep[] = [
    { key: 'register', title: `Register an app at ${name}`, detail: `At ${at}, for your team`, state: 'now' },
    { key: 'paste', title: 'Paste its ID and secret', detail: 'From the app you just made', state: 'next' },
  ]
  return (
    <StepsFrame {...frame} rail={<><StepList steps={steps} />{frame.facts}</>}
      foot={<Foot alt={alt} busy={busy}><Button size="lg" disabled={busy} onClick={onNext}>Add ID and secret<Icon name="arrow_forward" size={17} /></Button></Foot>}>
      {notice}{top}
      <div className={cn(notice && 'mt-6')}>
        <PaneHead title={`Register an app at ${name}`} lead={<>Register it for your team at <span className={MONO_HOST}>{at}</span>{redirectUri !== null ? ', with this callback address.' : '.'}</>} />
      </div>
      {redirectUri !== null && <CallbackField address={redirectUri} />}
      <Permissions host={host} scopes={scopes} />
    </StepsFrame>
  )
}

/**
 * Step 2 of the team's own app: its ID and secret. After the login server turned an app away, the ID comes back as it
 * was sent, the secret is empty and has the focus, and Where to find it is open.
 */
export function PasteView({ frame, name, host, keptId, refused, busy, hold, back, alt, onSave, notice, top, children }: Around & {
  frame: Frame; name: string; host: string | null; keptId: string; refused: boolean; busy: boolean
  /** As `SignInView`'s: the secret goes to that host too. */
  hold: boolean
  back?: Link | null; alt?: Link | null; onSave: (clientId: string, clientSecret: string | null) => void
}) {
  const [id, setId] = useState(keptId)
  const [secret, setSecret] = useState('')
  const [where, setWhere] = useState(refused)
  const secretRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (refused) secretRef.current?.focus({ preventScroll: true }) }, [refused])
  const idBad = credentialProblem(id.trim(), 512)
  const secretBad = credentialProblem(secret, 4096)
  const held = busy || hold || id.trim() === '' || idBad !== null || secretBad !== null
  const steps: RailStep[] = [
    { key: 'register', title: `Register an app at ${name}`, detail: `At ${host ?? name}, for your team`, state: 'done' },
    { key: 'paste', title: 'Paste its ID and secret', detail: <WhereToFind open={where} onToggle={() => setWhere(w => !w)} text={appWhere(host, name)} />, state: 'now' },
  ]
  return (
    <StepsFrame {...frame} rail={<><StepList steps={steps} />{frame.facts}</>}
      foot={<Foot back={back} alt={alt} busy={busy}><Button type="submit" form={FORM} size="lg" className={LONG_LABEL} disabled={held}>{host !== null ? `Save app and sign in at ${host}` : 'Save app and sign in'}</Button></Foot>}>
      {/* The secret empties as it's sent, win or lose. */}
      <form id={FORM} onSubmit={e => { e.preventDefault(); if (!held) { const sent = secret; setSecret(''); onSave(id.trim(), sent === '' ? null : sent) } }}>
        {notice}{top}
        {!(refused && notice) && <PaneHead title="Paste its ID and secret" lead="Paste the ID and secret from your new app." />}
        <div className={notice ? 'mt-6' : 'mt-7'}>
          <Label htmlFor="connect-client-id" className="mb-2 block text-sm font-strong">Client ID</Label>
          <Input id="connect-client-id" className="font-mono text-sm" autoComplete="off" autoCapitalize="none" spellCheck={false} data-write-only value={id} aria-invalid={idBad ? true : undefined} aria-describedby={idBad ? 'connect-client-id-problem' : undefined} onChange={e => setId(e.target.value)} />
          {idBad && <p id="connect-client-id-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{idBad}</p>}
        </div>
        <SecretField id="connect-client-secret" label="Client secret" value={secret} onChange={setSecret} problem={secretBad} inputRef={secretRef} hint="The secret is pasted once. No one can view it after that." />
        {children}
      </form>
    </StepsFrame>
  )
}

/** An API key: write-only, checked with the tool before it's saved. Where it goes is shown, and can change before the first save. */
export function KeyView({ frame, name, host, busy, instead, place, onPlace, back, onSave, notice, top, children }: Around & {
  /** `host`: where the key goes. Null for a built connector, whose hosts are its own reviewed config and not the screen's to name. */
  frame: Frame; name: string; host: string | null; busy: boolean
  /** Used in place of a sign-in the address offers. */
  instead: boolean
  /** The header and prefix the key goes in. `onPlace` is absent once the key path is set (the hub holds where it goes). */
  place?: { header: string; prefix: string }; onPlace?: (p: { header: string; prefix: string }) => void
  /** Sign in instead, while nothing was saved on the key path. */
  back?: Link | null
  onSave: (key: string) => void
}) {
  const [key, setKey] = useState('')
  const [editing, setEditing] = useState(false)
  const [where, setWhere] = useState(false)
  const bad = place ? keyPlaceProblem(place) : null
  const keyBad = credentialProblem(key, 4096)
  const held = busy || key === '' || bad !== null || keyBad !== null
  const steps: RailStep[] = [
    { key: 'make', title: `Make a key at ${name}`, detail: <WhereToFind open={where} onToggle={() => setWhere(w => !w)} text={keyWhere(host, name)} />, state: 'todo' },
    { key: 'paste', title: 'Paste it here', detail: `Checked with ${name} before saving.`, state: 'now' },
  ]
  return (
    <StepsFrame {...frame} rail={<><StepList steps={steps} />{frame.facts}</>}
      foot={<Foot alt={back} busy={busy}><Button type="submit" form={FORM} size="lg" disabled={held}>Save key and connect</Button></Foot>}>
      {/* The field empties as it's sent, win or lose: a refused key is pasted again, and none lingers on the page. */}
      <form id={FORM} onSubmit={e => { e.preventDefault(); if (!held) { const sent = key; setKey(''); onSave(sent) } }}>
        {notice}{top}
        <div className={cn(notice && 'mt-6')}>
          <PaneHead title={`Paste your ${name} API key`} lead={instead ? 'Use it instead of signing in.' : undefined} />
        </div>
        <div className="mt-7">
          <SecretField id="connect-key" label="API key" value={key} onChange={setKey} problem={keyBad} flush
            hint={`Checked with ${name} before saving. No one can view it after.`} />
        </div>
        {/* Separate lists with the edit panel between them: a definition list holds only its terms and values. */}
        <dl className="m-0 mt-6">
          <KeyRow k="Sent as">
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 font-mono text-sm wrap-anywhere text-foreground">{place ? keyPlaceLine(place) : 'Where the tool expects it'}</span>
              {place && onPlace && <Button variant="ghost" size="sm" aria-expanded={editing} aria-label={editing ? 'Done editing where the key goes' : 'Edit where the key goes'} onClick={() => setEditing(e => !e)}>{editing ? 'Done' : 'Edit'}</Button>}
            </span>
          </KeyRow>
        </dl>
        {editing && place && onPlace && (
          <div className="grid grid-cols-2 gap-3.5 py-3">
            <div>
              <Label htmlFor="connect-key-header" className="mb-1.5 block text-sm font-strong">Header name</Label>
              <Input id="connect-key-header" className="font-mono text-sm" autoComplete="off" spellCheck={false} value={place.header} onChange={e => onPlace({ ...place, header: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="connect-key-prefix" className="mb-1.5 block text-sm font-strong">Before the key</Label>
              <Input id="connect-key-prefix" className="font-mono text-sm" autoComplete="off" spellCheck={false} value={place.prefix} onChange={e => onPlace({ ...place, prefix: e.target.value })} />
            </div>
            {bad && <p role="alert" className="col-span-2 text-sm text-destructive-text">{bad}</p>}
          </div>
        )}
        {host !== null && <dl className="m-0"><KeyRow k="Only sent to" joined={!editing}><span className="font-mono text-sm text-foreground">{host}</span></KeyRow></dl>}
        {children}
      </form>
    </StepsFrame>
  )
}

function KeyRow({ k, children, joined }: { k: string; children: ReactNode; /** Follows another row with no gap between. */ joined?: boolean }) {
  return (
    <div className={cn('flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-divider py-2.5 text-sm', !joined && 'first:border-t')}>
      <dt className="w-28 flex-none text-muted-foreground">{k}</dt>
      <dd className="m-0 min-w-0 flex-1 text-pretty wrap-anywhere">{children}</dd>
    </div>
  )
}
