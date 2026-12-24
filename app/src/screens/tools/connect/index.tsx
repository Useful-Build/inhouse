// Connecting a tool, in one dialog over the Tools page: a catalog row's Connect (the tool, then its sign-in), Connect a
// tool (an address first), or a connection already prepared (`#/tools/connect/<slug>`, which is where a sign-in's return
// lands, so the dialog opens again where it stands). Lazy-loaded (App.tsx). The route `#/tools/connect` opens it too.
// Admins only: the access matrix refuses a Member, who is told so if they find it.
// A task's connect card for an address Inhouse doesn't know opens it too (pending.ts): the address is checked as a pasted one
// is, the dialog says it isn't a tool Inhouse knows, and its Confirm answers the card, which resumes the task.
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import { Spinner } from '@/components/ui/spinner'
import { agent, demo } from '../../../agent'
import { AgentError, type ConnectionDetail, type ConnectionToolsAnswer, type DetectAnswer, type PrepareConnectionInput } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { useChanged } from '../../../state/store-hooks'
import { useResetOnRestore } from '../../../lib/use-reset-on-restore'
import { Button, Icon } from '../../../ui'
import { catalogEntry, catalogEntryFor, isSignInOnlyEndpoint, receivesStoreData, SEES_AS_ONE_LINE, type CatalogEntry } from '../../../../shared/catalog'
import { knownLogoForEndpoint } from '../../../../shared/known-logo'
import { otherLoginHosts } from '../../../../shared/login-server'
import { REASON_SIGNIN_CHANGED } from '../../../../shared/connect-reasons'
import { NOT_FOUND } from '../../../../shared/contract/error-codes'
import { LONG_LABEL } from '../long-label'
import { AddressStep, WhoUsesIt } from './AddressStep'
import { AddressLine, ConnectWindow, Head, IconMark, PromiseBox, ToolHeadMark, View, useStepFocus } from './ConnectDialog'
import { ConnectedStep } from './ConnectedStep'
import { aboutOnConnect } from './about-on-connect'
import { useTrustOffer } from './trust-offer'
import { ConnectorBody, Details, OpenBody, SignInChange } from './FoundStep'
import { FoundFacts, KeyView, OtherHosts, PasteView, RegisterView, SignInView, WhoRow, type Frame, type Link } from './StepViews'
import { CLIENT_FAULT, appInfoOf, forgetApp, readApp, rememberApp, useAppSteps } from './app-flow'
import { NoticeCard } from './NoticeCard'
import { ToolReview } from './ReviewStep'
import { reviewConfirm, withPicks, type Picks } from '../page/levels'
import {
  DEFAULT_KEY_PLACE, connectDefaults, countModes, defaultName, detailsOk, foundOf, foundSub, hostOf, idOfSlug, movedTo, parseAddress, signInChanges, settingsFor, shortAddress, signInHost,
  personalSlugOf, slugOfName, stepOfState, firstConnect, backToSignIn,
} from './flow'
import type { Found, ModeCounts, StepId, WhoUses } from './flow'
import { leaveToSignIn } from './signin'
import { forgetChatConnect, forgetDialogReturn, forgetPending, readChatConnect, rememberChatConnect, rememberConnected, rememberDialogReturn, takeNeedsApp, takeReturnRefusal, type ChatConnect, type ReturnRefusal } from './pending'
import { NO_SIGNIN_NOW, adminNames, askAdmins, needsClient, noticeOf, noticeOfReason, type Notice, type Where } from './words'
import { returnNoticeOf } from './return-words'
import { lostOf } from '../page/states'

/** What the page is waiting on, so each button can stand still while it does. */
type Busy = 'detect' | 'prepare' | 'signin' | 'credential' | 'tools' | 'confirm' | 'load' | null

/** Two addresses that are the same one, as a URL reads them. */
const sameAddress = (a: string, b: string): boolean => {
  try { return new URL(a).href === new URL(b).href } catch { return false }
}

/** The chat card this page connects for: an address card's, at the bare page before it has a slug or at the slug it got. */
function chatConnectHere(connectKey: string): (ChatConnect & { kind: 'address' }) | null {
  const c = readChatConnect()
  return c !== null && c.kind === 'address' && c.slug === connectKey ? c : null
}

/** Said while a confirm is on its way: it finishes, and answers a chat's card, even if the dialog is closed. */
const CARRIES_ON = <p data-carries-on className="mt-1.5 text-sm text-pretty text-foreground-3">You can close this. Setting up carries on.</p>

const FAILED_PLAIN: Notice = { title: "We couldn't start the sign-in", text: 'Something went wrong. Try again.', advice: null, reason: null }

export function ConnectTool() {
  const connectKey = useUi(s => s.connectKey)
  const go = useUi(s => s.go)
  const me = useSyncExternalStore(agent.subscribe, agent.me), data = useSyncExternalStore(agent.subscribe, agent.read)
  const openChat = useUi(s => s.openChat)
  const newChat = useUi(s => s.newChat)
  // A catalog row's Connect: the entry the dialog opens on, taken once (a later open of the dialog is a plain one).
  const [entry] = useState<CatalogEntry | null>(() => {
    const k = useUi.getState().connectEntry
    return k === '' ? null : catalogEntry(k)
  })
  useEffect(() => { if (useUi.getState().connectEntry !== '') useUi.getState().patch({ connectEntry: '' }) }, [])
  // Read once: the card's chat and question stay the same while this page is open (only the slug fills in). Dropped when the
  // card is no longer open, so a card left behind never takes the page over again.
  const [fromChat, setFromChat] = useState(() => chatConnectHere(connectKey))
  const [chatAnswer, setChatAnswer] = useState<{ over: true } | { over: false; text: string } | null>(null)
  // The card's way back as it now stands (its slug fills in), kept here so leaving the page can drop it, and a remount restore it.
  const card = useRef(fromChat)
  // The card's answer is on its way: never sent twice.
  const answering = useRef(false)
  // Leaving for the tool's sign-in, whose return needs the way back.
  const leaving = useRef(false)

  const [address, setAddress] = useState(() => (fromChat?.slug === '' ? fromChat.address : ''))
  const [addressError, setAddressError] = useState<string | null>(null)
  const [checked, setChecked] = useState<{ url: string; detect: DetectAnswer } | null>(null)
  const [name, setName] = useState('')
  const [about, setAbout] = useState('')
  const [place, setPlace] = useState<{ header: string; prefix: string }>({ ...DEFAULT_KEY_PLACE })
  const [who, setWho] = useState<WhoUses>('everyone')
  const [conn, setConn] = useState<ConnectionDetail | null>(null)
  const [snap, setSnap] = useState<ConnectionToolsAnswer | null>(null)
  // On connect: the levels the Admin picked in the review (levels.ts `Picks`); what the rows show is what Confirm sends.
  const [picks, setPicks] = useState<Picks>({})
  // `gone`: the connection opened isn't there, so trying again can't help (the page offers a new connect instead).
  const [notice, setNotice] = useState<{ at: StepId | 'page'; n: Notice; gone?: true } | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  // The team's own app steps and an API key in place of a sign-in (app-flow.ts `useAppSteps`).
  const app = useAppSteps(n => setNotice({ at: 'signin', n }))
  const [done, setDone] = useState<(ModeCounts & { atMs: number | null }) | null>(null)
  // The connection a first connect's defaults were sent for: its dialog stays the slim one until it's connected.
  const [defaultsSent, setDefaultsSent] = useState<string | null>(null)
  // A live connection whose tools changed or grew (the tool page's "Review the change"): it opens at the review again, with those tools in the lists.
  const [rereview, setRereview] = useState(false)
  // The sign-in's details changed since it was set up: what detect reads now, for an Admin to confirm (null until asked),
  // and whether that login server takes no Inhouse app by itself (what `app.needsApp` becomes once they're confirmed).
  const [renewed, setRenewed] = useState<{ destinations: DetectAnswer['destinations']; needsApp: boolean } | null>(null)
  // The hosts the Admin said they know, of a sign-in another host finishes: kept as named, so a tick never holds for others.
  const [knownHosts, setKnownHosts] = useState('')
  // Bumped each time a connection is opened or the flow starts again, so an answer for an earlier one is ignored.
  const seq = useRef(0)
  // The latest connection, read by the route effect and the actions: state set a moment ago isn't in their closures yet.
  const connRef = useRef<ConnectionDetail | null>(null)
  const alive = useRef(true)
  // A confirm on its way: `busy` is state, so a second click in the same moment (before the button redraws disabled) would read it as free.
  const confirming = useRef(false)
  // The tools a first connect's defaults were last sent for (connection and list generation): sent once on their own, then by Try again.
  const autoFor = useRef<string | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const trust = useTrustOffer(now => { if (connRef.current?.id === now.id) { connRef.current = now; setConn(now) } })
  useResetOnRestore(() => { setBusy(null); leaving.current = false })
  // Left without finishing (Back, another page): the card's way back goes with the page, so a later visit is a plain one.
  useEffect(() => {
    if (card.current !== null) rememberChatConnect(card.current)
    return () => { if (!leaving.current && card.current !== null) forgetChatConnect() }
  }, [])

  const manage = !!me?.can.editTechnical
  const working = busy !== null
  const say = (at: StepId | 'page', error: unknown, where: Where) => setNotice({ at, n: noticeOf(error, where) })

  /**
   * A sign-in that came back refused, said beside the sign-in step. A login server with no registration that turned the
   * client away turned the team's own app away (one it registered itself the hub drops, and registers again): step 2.
   * The app is the team's own when this tab saved it, or when the hub holds its ID (saved on the tool page's Replace app,
   * or in another tab).
   */
  const showRefusal = (c: ConnectionDetail, refused: ReturnRefusal) => {
    if (refused.code === CLIENT_FAULT && c.transport === 'https' && c.path === 'signin' && c.destinations?.registration === null && (app.own || readApp(c.slug) !== null || c.clientId != null)) app.refuse(c, refused.vendor ?? null)
    else setNotice({ at: 'signin', n: returnNoticeOf(refused.code, refused.reason, c.name, refused.vendor ?? null) })
  }

  const resetFlow = () => {
    seq.current++
    connRef.current = null
    app.clear(); trust.reset()
    setChecked(null); setConn(null); setSnap(null); setPicks({}); setNotice(null); setBusy(null); setDone(null); setDefaultsSent(null); setRereview(false); setAddressError(null); setRenewed(null)
    setPlace({ ...DEFAULT_KEY_PLACE })
    setWho('everyone')
  }

  /** Reads the stored snapshot for the review; a connection already live reads it to count what was confirmed. True when it was read. */
  async function loadTools(c: ConnectionDetail, at: StepId = c.state === 'live' ? 'connected' : 'review'): Promise<boolean> {
    const mine = seq.current
    setBusy('tools'); setNotice(n => (n !== null && n.at === 'page' ? n : null))
    try {
      const t = await agent.connections.tools(c.id)
      if (!alive.current || mine !== seq.current) return false
      setSnap(t)
      // A tool the server added since is already Needs approval (`added`): no admin has seen it, so the review opens for it too.
      setRereview(c.state === 'live' && t.tools.some(x => x.hidden === 'changed' || (x.hidden === null && (x.mode === 'new' || x.added === true))))
      if (c.state === 'live') {
        const counts = countModes(t.tools.filter(x => x.hidden === null).map(x => x.mode))
        setDone({ ...counts, atMs: null })
        // Connected already (an answer that was lost, a connect finished elsewhere): what the card asked for is done.
        answerCard(c, counts)
      }
      return true
    } catch (e) {
      if (alive.current && mine === seq.current) say(at, e, 'tools')
      return false
    } finally { if (alive.current && mine === seq.current) setBusy(null) }
  }

  /** The connection is prepared (or read): the page follows its state from here, and its link is the slug's. */
  function enter(c: ConnectionDetail): void {
    connRef.current = c
    setConn(c); setNotice(null)
    go('connect', { connectKey: c.slug })
    const at = stepOfState(c.state)
    if (at !== 'signin') { forgetApp(); app.setKeyInstead(false) }
    if (at === 'review' || at === 'connected') void loadTools(c)
    else setBusy(null)
  }

  async function load(slug: string): Promise<void> {
    // Nothing of an earlier connection stays on screen while this one opens, and its late answers are ignored.
    const mine = ++seq.current
    connRef.current = null
    setConn(null); setSnap(null); setPicks({}); setDone(null); setDefaultsSent(null); setRereview(false); app.clear(); setBusy('load'); setNotice(null); trust.reset()
    try {
      const c = await agent.connections.read(idOfSlug(slug))
      if (!alive.current || mine !== seq.current) return
      connRef.current = c
      setConn(c); setName(c.name); setAbout(c.about)
      // Back from a sign-in the tool or Inhouse refused: say why beside the "Sign in" step, once.
      const refused = takeReturnRefusal(slug)
      const at = stepOfState(c.state)
      // The team's own app this tab saved for it before the sign-in: the sign-in step can offer to change it.
      const kept = at === 'signin' && c.transport === 'https' && c.path === 'signin' ? readApp(slug) : null
      if (kept !== null) { app.setOwn(true); app.setInfo(kept.info) }
      // The tool page's sign-in was refused for want of a registered app: open at the app's ID and secret, not at a Sign in that is refused again.
      if (takeNeedsApp(slug) && at === 'signin') app.ask('paste')
      if (refused !== null) {
        // The connection moved past its sign-in meanwhile (another tab, another Admin): that step is folded, so the
        // refusal is a toast instead (App.tsx held it back for this page), never silent.
        if (at === 'signin') showRefusal(c, refused)
        else {
          const n = returnNoticeOf(refused.code, refused.reason, c.name, refused.vendor ?? null)
          useUi.getState().showToast(`${n.title}. ${n.text}`, { icon: 'error', key: 'connect-return' })
        }
      }
      if (at === 'review' || at === 'connected') await loadTools(c)
    } catch (e) {
      if (alive.current && mine === seq.current) setNotice({ at: 'page', n: noticeOf(e, 'load'), ...(e instanceof AgentError && e.code === NOT_FOUND ? { gone: true as const } : {}) })
    } finally { if (alive.current && mine === seq.current) setBusy(b => (b === 'load' ? null : b)) }
  }

  useEffect(() => {
    if (!manage) return
    // Back at the bare page: start again whatever was in flight (a connection still being read must not fill it in when it answers).
    if (connectKey === '') { resetFlow(); return }
    if (connRef.current?.id === idOfSlug(connectKey)) return
    void load(connectKey)
  }, [connectKey, manage])

  async function check(raw: string = address): Promise<void> {
    const a = parseAddress(raw)
    if (!a.ok) { setAddressError(a.text); return }
    setAddressError(null); setNotice(null); setBusy('detect')
    try {
      const d = await agent.connections.detect(a.url)
      if (!alive.current) return
      const kind = foundOf(d)
      if (kind === 'refused') { setNotice({ at: 'address', n: noticeOfReason(d.reason, 'detect') }); return }
      const found = { url: a.url, detect: d }
      const nm = defaultName(a.url)
      setChecked(found); setName(nm); setAbout(''); app.clear()
      if (kind === 'app') { app.ask('register'); app.setInfo(appInfoOf(d)) }
      // An address that needs no sign-in goes straight to its tools; if its name can't be saved, the step opens to fix it.
      if (kind === 'open' && detailsOk(nm, '')) { const c = await prepare(found, nm, '', 'open'); if (c !== null) enter(c) }
    } catch (e) { if (alive.current) say('address', e, 'detect') }
    finally { if (alive.current) setBusy(b => (b === 'detect' ? null : b)) }
  }

  /** The card is no longer this page's to answer: drop its way back and its address, and the page is a plain one. */
  function dropCard(): void {
    forgetChatConnect()
    card.current = null
    setFromChat(null)
    setAddress(a => (fromChat !== null && a === fromChat.address ? '' : a))
  }

  // Opened from a chat's card: once the page can act, and only while the card is still open, check the card's address, as the
  // Admin's click asked (nothing was fetched before it). A card answered, expired or gone meanwhile is dropped.
  const chatChecked = useRef(false)
  const checkChatCard = useEffectEvent(() => {
    if (!manage || chatChecked.current || fromChat === null) return
    chatChecked.current = true
    agent.questions().then(
      open => {
        if (!alive.current || card.current === null) return
        if (!open.some(q => q.id === fromChat.questionId && q.state === 'open')) { dropCard(); return }
        if (fromChat.slug === '' && connectKey === '') void check(fromChat.address)
      },
      (e: unknown) => {
        // Unknown whether the card is still open: never act on it.
        console.warn('Inhouse: could not read the open questions.', e)
        if (alive.current) dropCard()
      },
    )
  })
  useEffect(() => { checkChatCard() }, [manage])
  // The card answered, expired or gone elsewhere later (the chat, another tab): the `approvals` notice reads the open
  // questions again and drops it. A failed read keeps it: it was open when last read.
  const questionsChanged = useChanged(['approvals'])
  const recheckChatCard = useEffectEvent(() => {
    // Its own answer makes this notice too: that answer settles it.
    if (!chatChecked.current || card.current === null || fromChat === null || answering.current) return
    const { questionId } = fromChat
    agent.questions().then(
      open => { if (alive.current && card.current !== null && !answering.current && !open.some(q => q.id === questionId && q.state === 'open')) dropCard() },
      (e: unknown) => console.warn('Inhouse: could not read the open questions again.', e),
    )
  })
  useEffect(() => { if (questionsChanged > 0) recheckChatCard() }, [questionsChanged])

  /** Prepares the connection from what was found: the binding is the destinations detect read, the settings a known server's. Null when refused (told). */
  async function prepare(found: { url: string; detect: DetectAnswer }, nm: string, ab: string, kind: Found): Promise<ConnectionDetail | null> {
    const settings = settingsFor(found.detect.destinations.mcp)
    const slug = who === 'me' ? personalSlugOf(nm) : slugOfName(nm)
    // A built connector is the one detect named, never one made from the tool's name (the id has hyphens a slug can't). It takes no
    // settings (the hub refuses any on one), and startConnector has already refused a connector detect didn't name.
    const binding: PrepareConnectionInput['binding'] = kind === 'connector'
      ? { transport: 'connector', connector: found.detect.connector ?? '', settings: {} }
      : { transport: 'https', path: kind === 'open' ? 'none' : kind === 'key' ? 'key' : 'signin', destinations: found.detect.destinations, ...(kind === 'key' ? { key: { header: place.header.trim(), prefix: place.prefix } } : {}), settings }
    setBusy('prepare')
    try {
      const c = await agent.connections.prepare({ slug, name: nm.trim(), about: ab.trim(), binding, ...(who === 'me' ? { personal: true } : {}) })
      if (alive.current) void agent.retry('tools') // the Tools list shows it now
      // The card's own address now has a connection: its sign-in comes back to this slug, and its Confirm answers the card.
      const at = card.current
      if (at !== null && at.slug === '' && sameAddress(found.url, at.address)) { card.current = { ...at, slug: c.slug }; rememberChatConnect(card.current) }
      return alive.current ? c : null
    } catch (e) {
      if (alive.current) { say('signin', e, kind === 'connector' ? 'connector' : 'prepare'); setBusy(null) }
      return null
    }
  }

  /** Where the browser goes to sign in: signin.ts `leaveToSignIn`, with every guard. */
  async function beginSignIn(c: ConnectionDetail): Promise<boolean> {
    setBusy('signin')
    try {
      // The demo skips the sign-in: nothing is asked of the tool and no page opens. The connection moves on to its tools, as it does on a return.
      if (demo !== null) {
        await agent.connections.startSignIn(c.id)
        // The demo's refused sign-ins come back as a real refused return would: said beside the sign-in step.
        const refused = takeReturnRefusal(c.slug)
        if (refused !== null) { if (alive.current) showRefusal(c, refused); return false }
        const next = await agent.connections.read(c.id)
        if (alive.current) enter(next)
        return true
      }
      if ((await leaveToSignIn(c, () => { leaving.current = true; rememberDialogReturn(c.slug) })) === 'refused') { if (alive.current) setNotice({ at: 'signin', n: FAILED_PLAIN }); return false }
      return true // on its way: stay still
    } catch (e) {
      forgetPending(); forgetDialogReturn()
      if (alive.current) { if (needsClient(e)) app.ask('paste'); say('signin', e, 'signin') }
      return false
    }
  }

  /** A chat card's tool that turns out to be connected already: it needs no sign-in, only its card's answer. True when it is. */
  function cardIsLive(c: ConnectionDetail): boolean {
    if (c.state !== 'live' || card.current?.slug !== c.slug) return false
    enter(c)
    return true
  }

  async function signIn(): Promise<void> {
    if (conn !== null) { if (!(await beginSignIn(conn))) setBusy(null); return }
    if (checked === null) return
    const c = await prepare(checked, name, about, foundOf(checked.detect))
    if (c === null || cardIsLive(c)) return
    connRef.current = c
    setConn(c); go('connect', { connectKey: c.slug })
    if (!(await beginSignIn(c))) setBusy(null)
  }

  /** The sign-in was refused because its details changed: the endpoint is asked again with no login, and what it says now is shown beside what was confirmed. */
  async function reviewSignIn(): Promise<void> {
    const c = conn
    if (c === null || c.destinations === null) return
    setNotice(null); setBusy('detect')
    try {
      const d = await agent.connections.detect(c.destinations.mcp)
      if (!alive.current) return
      const kind = foundOf(d)
      if (kind === 'refused') { setNotice({ at: 'signin', n: noticeOfReason(d.reason, 'signin') }); return }
      // Only a sign-in at the same address can move to new details; anything else is a new connection.
      if ((kind !== 'signin' && kind !== 'app') || d.destinations.mcp !== c.destinations.mcp) { setNotice({ at: 'signin', n: NO_SIGNIN_NOW }); return }
      setRenewed({ destinations: d.destinations, needsApp: kind === 'app' })
    } catch (e) { if (alive.current) say('signin', e, 'detect') }
    finally { if (alive.current) setBusy(b => (b === 'detect' ? null : b)) }
  }

  /** An Admin confirmed the new details: the same slug moves to them at a new generation, and signs in again from here. */
  async function confirmRenewed(): Promise<void> {
    const c = conn
    const r = renewed
    if (c === null || r === null || c.transport !== 'https') return
    setBusy('prepare')
    try {
      const next = await agent.connections.prepare({
        slug: c.slug, name: c.name, about: c.about, rebind: { generation: c.generation },
        binding: { transport: 'https', path: 'signin', destinations: r.destinations, settings: c.settings },
        ...(c.personal ? { personal: true } : {}),
      })
      if (!alive.current) return
      connRef.current = next
      setConn(next); setRenewed(null); setNotice(null)
      if (r.needsApp) app.ask('paste'); else app.setNeedsApp(false)
    } catch (e) { if (alive.current) say('signin', e, 'prepare') }
    finally { if (alive.current) setBusy(b => (b === 'prepare' ? null : b)) }
  }

  async function saveApp(clientId: string, clientSecret: string | null): Promise<void> {
    let c = conn
    if (c === null) {
      if (checked === null) return
      c = await prepare(checked, name, about, 'app')
      if (c === null || cardIsLive(c)) return
      connRef.current = c
      setConn(c); go('connect', { connectKey: c.slug })
    }
    setBusy('credential'); setNotice(null)
    try {
      await agent.connections.giveCredential(c.id, { kind: 'client', clientId, clientSecret })
      if (alive.current) { app.setNeedsApp(false); app.setRefused(null) }
    } catch (e) { if (alive.current) { say('signin', e, 'credential'); setBusy(null) } return }
    // The ID (never the secret) and what step 1 showed, so a refused return comes back to step 2 with the ID kept.
    rememberApp(c.slug, clientId, app.info)
    if (!(await beginSignIn(c))) setBusy(null)
  }

  async function saveKey(key: string): Promise<void> {
    let c = conn
    let movedFrom: ConnectionDetail | null = null // the sign-in "Use an API key instead" moved (`backToSignIn`)
    if (c === null) {
      if (checked === null) return
      c = await prepare(checked, name, about, 'key')
      if (c === null) return
      connRef.current = c
      setConn(c); go('connect', { connectKey: c.slug })
    } else if (app.keyInstead && c.transport === 'https' && c.path === 'signin') {
      movedFrom = c
      c = await moveToKey(c)
      if (c === null) return
    }
    setBusy('credential'); setNotice(null)
    try {
      await agent.connections.giveCredential(c.id, { kind: 'key', key })
      void agent.retry('tools')
      const now = await agent.connections.read(c.id)
      if (alive.current) enter(now)
    } catch (e) {
      const back = movedFrom === null ? null : backToSignIn(movedFrom, c)
      if (back !== null) await agent.connections.prepare(back).then(n => { if (alive.current) { connRef.current = n; setConn(n) } }, (err: unknown) => console.error('Inhouse: a refused key could not move the tool back to its sign-in.', err))
      if (alive.current) say('signin', e, 'credential')
    } finally { if (alive.current) setBusy(b => (b === 'credential' ? null : b)) }
  }

  /**
   * Use an API key instead, on a sign-in connection no login works for: the same connection moves to the key path at the
   * generation read (the hub drops whatever the sign-in held, and keeps the tools' levels). Null when refused (told).
   */
  async function moveToKey(c: ConnectionDetail): Promise<ConnectionDetail | null> {
    if (c.transport !== 'https' || c.destinations === null) return null
    setBusy('prepare'); setNotice(null)
    try {
      const next = await agent.connections.prepare({
        slug: c.slug, name: c.name, about: c.about, rebind: { generation: c.generation },
        binding: { transport: 'https', path: 'key', destinations: c.destinations, key: { header: place.header.trim(), prefix: place.prefix }, settings: c.settings },
        ...(c.personal ? { personal: true } : {}),
      })
      if (!alive.current) return null
      connRef.current = next
      setConn(next); app.clear(); forgetApp()
      return next
    } catch (e) {
      if (alive.current) { say('signin', e, 'prepare'); setBusy(null) }
      return null
    }
  }

  /** A tool with no MCP server that detect found a built connector for: prepares it by that connector's id; a refusal is told in the step. */
  async function startConnector(): Promise<void> {
    if (checked === null) return
    // Only a connector detect named is ever started; the choice isn't offered otherwise, so this is a state that shouldn't happen: told, never thrown.
    if (checked.detect.connector === null) { say('signin', new Error('no connector named'), 'connector'); return }
    const c = await prepare(checked, name, about, 'connector')
    if (c !== null) enter(c)
  }

  /** A catalog row's Connect: the dialog starts at the entry's exact address, checked as a pasted one is. */
  function connectCatalog(e: CatalogEntry): void {
    setAddress(e.endpoint); setAddressError(null)
    void check(e.endpoint)
  }

  // Opened from a catalog row's Connect: its exact address is checked at once, as the row's click asked.
  const entryChecked = useRef(false)
  const checkEntry = useEffectEvent(() => {
    if (!manage || entryChecked.current || entry === null || fromChat !== null || connectKey !== '') return
    entryChecked.current = true
    connectCatalog(entry)
  })
  useEffect(() => { checkEntry() }, [manage])

  async function continueOpen(): Promise<void> {
    if (checked === null) return
    const c = await prepare(checked, name, about, 'open')
    if (c !== null) enter(c)
  }

  /**
   * Connected what a chat's card proposed: the card's Connect, which resumes that chat's turn, and back to that chat to see
   * it. The card is let go only once it's settled (answered here, or found answered, expired or gone): an answer that didn't
   * arrive keeps it, for Try again.
   */
  function answerCard(c: ConnectionDetail, counts: ModeCounts): void {
    const at = card.current
    if (at === null || at.slug !== c.slug || answering.current) return
    answering.current = true
    setChatAnswer(null)
    const settle = () => {
      card.current = null
      // Another card's way back may have been left since (this dialog closed meanwhile): that one stays.
      if (readChatConnect()?.questionId === at.questionId) forgetChatConnect()
    }
    // The page goes straight back to the chat, so the card says what was connected from this.
    rememberConnected({ questionId: at.questionId, id: c.id, name: c.name, counts })
    agent.answerQuestion(at.questionId, 'Connect').then(
      () => { settle(); if (alive.current) openChat(at.chatId) },
      (e: unknown) => {
        console.warn('Inhouse: could not answer the chat card.', e)
        const over = e instanceof AgentError && (e.code === 'conflict' || e.code === NOT_FOUND)
        if (over) settle()
        if (alive.current) setChatAnswer(over ? { over } : { over, text: noticeOf(e, 'confirm').text })
      },
    ).finally(() => { answering.current = false })
  }

  async function confirm(): Promise<void> {
    if (conn === null || snap === null || confirming.current) return
    confirming.current = true
    // A first connect sends the hub's defaults with no review; after it, the levels the review's rows show.
    const plan = connectDefaults(snap.tools)
    const body = plan !== null ? plan.body : reviewConfirm(snap.tools, picks)
    const counts = plan !== null ? plan.counts : countModes('defaults' in body ? snap.tools.flatMap(t => (t.start === null ? [] : [t.start])) : body.tools.map(t => t.mode))
    setBusy('confirm'); setNotice(null)
    if (plan !== null) setDefaultsSent(conn.id)
    try {
      const at = { generation: snap.generation, ifRev: snap.rev }
      await agent.connections.confirmTools(conn.id, { ...at, ...body })
      const now = await agent.connections.read(conn.id)
      // Closed while it finished: nothing is left to show, but a chat's card still waits on this connect, so it's answered all the same.
      if (!alive.current) { if (now.state === 'live') { void agent.retry('tools'); answerCard(now, counts) } return }
      connRef.current = now
      setConn(now)
      // The Tools list and the tool's page follow the hub: read them again, so "Open" shows it connected.
      if (now.state === 'live') { setRereview(false); setDone({ ...counts, atMs: Date.now() }); void agent.retry('tools'); answerCard(now, counts) }
      else {
        // Saved, but not live: the list on screen is a revision behind now. Read it again (as after a conflict), so the next
        // Confirm is on what was saved; if it can't be read, the read's own failure shows, with its retry.
        setSnap(null)
        if (!(await loadTools(now, 'review'))) return
        // A server that isn't answering stays that way however often the tools are confirmed: say what it waits for, not "again".
        const who = now.name
        setNotice({ at: 'review', n: now.state === 'unavailable'
          ? { title: `${who} isn't answering`, text: `The tools were saved. The connection goes live once ${who}'s tools can be read again. We try each time your agent needs it.`, advice: null, reason: null }
          : { title: "We couldn't connect it", text: "The tools were saved, but the connection isn't live yet. Try again in a moment.", advice: null, reason: null } })
      }
    } catch (e) {
      if (!alive.current) return
      // A changed list or revision: the page reads the tools again, so the next Confirm is on what is there now.
      // If it can't be read again, the read's own failure is what shows (with its retry), not a claim that it was.
      if (e instanceof AgentError && e.code === 'conflict') {
        // The list on screen is stale: drop it, so a read that fails leaves the retry button, not a list the next Confirm would conflict on again.
        setSnap(null)
        if (!(await loadTools(conn, 'review'))) return
      }
      say('review', e, 'confirm')
    } finally {
      confirming.current = false
      if (alive.current) setBusy(b => (b === 'confirm' ? null : b))
    }
  }

  // A first connect needs no review: once its tools are read, the dialog sends the hub's defaults by itself, once per list.
  const defaultsPlan = conn !== null && snap !== null && stepOfState(conn.state) === 'review' ? connectDefaults(snap.tools) : null
  const sendDefaults = useEffectEvent(() => {
    if (!manage || conn === null || snap === null || defaultsPlan === null || notice !== null || busy !== null) return
    const key = `${conn.id}:${snap.generation}:${snap.rev}`
    if (autoFor.current === key) return
    autoFor.current = key
    void confirm()
  })
  const plans = defaultsPlan !== null
  useEffect(() => { sendDefaults() }, [plans, snap, busy, notice])

  // ---- what the dialog shows ----
  const kind: Found | null = conn !== null
    // A built connector takes a key and has its tools reviewed, as a key server does; its choice card is only before it is prepared.
    ? (conn.transport === 'connector' || conn.path === 'key' || app.keyInstead ? 'key' : conn.path === 'none' ? 'open' : app.needsApp ? 'app' : 'signin')
    : checked !== null ? (app.keyInstead ? 'key' : foundOf(checked.detect)) : null
  // Signing in, saving its key or app, setting it up, or telling why that was refused: the view stays Sign in. A try left half-way by an earlier one is prepared
  // as the same connection (the hub's old state: signed in, reading its tools), and must not show for a moment before the browser leaves.
  const settingUp = busy === 'signin' || busy === 'credential' || busy === 'prepare' || notice?.at === 'signin'
  const step: StepId = conn !== null ? (settingUp ? 'signin' : rereview ? 'review' : stepOfState(conn.state)) : checked !== null ? 'signin' : 'address'
  const heading = useStepFocus(step, manage && !(connectKey !== '' && conn === null))

  if (me === null) return null
  // Opened from a chat's card, closing goes back to that chat at every step (its card still offers Connect and Not now until
  // the connect finishes); otherwise to Tools, which the dialog sits over.
  const close = () => { if (fromChat !== null) openChat(fromChat.chatId); else go('apps') }
  if (!manage) {
    return (
      <ConnectWindow label="Connect a tool" onClose={close}>
        <Head mark={<IconMark icon="add_link" />} title="Connect a tool" sub={askAdmins(adminNames(data.people.members), 'connect tools')} />
        <Button variant="outline" size="lg" className="mt-6 w-full" onClick={close}>Close</Button>
      </ConnectWindow>
    )
  }
  // A link to a connection the dialog can't open (removed, or not found): the link stays, and the dialog says why.
  if (connectKey !== '' && conn === null) {
    return (
      <ConnectWindow label="Connect a tool" onClose={close}>
        <View step="address">
          <Head mark={<IconMark icon="add_link" />} title="Connect a tool" />
          {notice?.at === 'page'
            ? <>
                <NoticeCard notice={notice.n} host={null} />
                {notice.gone === true
                  ? <Button className="mt-6 w-full" size="lg" onClick={() => go('connect', { connectKey: '' })}>Connect a tool</Button>
                  : <Button className="mt-6 w-full" size="lg" disabled={working} onClick={() => { void load(connectKey) }}>Try again</Button>}
              </>
            : <p role="status" className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden="true" />Opening the connection.</p>}
        </View>
      </ConnectWindow>
    )
  }

  const shownName = conn?.name ?? (checked !== null ? name : entry?.name ?? null)
  const mcp = conn?.destinations?.mcp ?? checked?.detect.destinations.mcp ?? null
  const mcpHost = mcp !== null ? hostOf(mcp) : null
  // A built connector's key goes to the hosts its own reviewed config lists, which the screen doesn't name: never the address that was pasted.
  const builtKey = conn?.transport === 'connector'
  const destinations = conn?.destinations ?? checked?.detect.destinations ?? null
  const loginHost = destinations !== null ? signInHost(destinations) : null
  const others = destinations !== null ? otherLoginHosts(destinations) : []
  const hold = others.length > 0 && knownHosts !== others.join(' ')
  const asked = parseAddress(address)
  const moved = checked !== null ? movedTo(checked.url, checked.detect.destinations.mcp) : null
  // Before the connection exists its name and about line must be savable: the first action saves them.
  const held = working || (conn === null && checked !== null && !detailsOk(name, about))
  const here = (id: StepId, flush?: boolean) => (notice !== null && notice.at === id ? <NoticeCard notice={notice.n} host={mcpHost ?? (asked.ok ? hostOf(asked.url) : null)} flush={flush} /> : null)
  // The catalog entry this connect is for (its exact address), which names the tool, its logo and its one line.
  const known = mcp !== null ? catalogEntryFor(mcp) : entry
  // Trust is offered once, on the first connect this dialog made (never one a chat card started), while the tool isn't trusted.
  const offersTrust = known !== null && receivesStoreData(known) && fromChat === null && conn !== null && defaultsSent === conn.id && !conn.trusted && done !== null
  const mark = <ToolHeadMark name={shownName ?? 'Tool'} logo={mcp !== null ? knownLogoForEndpoint(mcp) : entry !== null ? knownLogoForEndpoint(entry.endpoint) : null} />
  const who_ = conn === null && (
    <>
      <WhoUsesIt value={who} onChange={setWho} />
      {known?.seesAsOne === true && who === 'everyone' && <p className="mt-1.5 text-sm text-pretty text-warning-text">{SEES_AS_ONE_LINE}</p>}
    </>
  )
  const fromChatLine = fromChat !== null && (
    <p data-from-chat className="mt-3 text-sm text-pretty text-warning-text">
      Not a tool Inhouse knows. Your Inhouse agent proposed <span className="font-mono">{hostOf(fromChat.address)}</span> in a task: check it's the tool you meant before you sign in.
    </p>
  )

  if (step === 'address') {
    // A catalog row's Connect: the dialog opens on the tool while its address is checked, as a pasted one is.
    if (entry !== null && fromChat === null) {
      return (
        <ConnectWindow label={`Connect ${entry.name}`} onClose={close}>
          <View step="address">
            <Head heading={heading} mark={mark} title={`Connect ${entry.name}`} sub={entry.line} />
            <PromiseBox reads={null} />
            {who_}
            <Button size="lg" className={`mt-6 w-full ${LONG_LABEL}`} disabled={working} onClick={() => connectCatalog(entry)}>
              {busy === 'detect' ? <><Spinner aria-hidden="true" />Checking</> : <>{notice !== null ? 'Try again' : `Continue to ${entry.name}`}<Icon name="arrow_forward" size={17} /></>}
            </Button>
            {here('address')}
          </View>
        </ConnectWindow>
      )
    }
    return (
      <ConnectWindow label="Connect a tool by address" onClose={close}>
        <View step="address">
          <Head heading={heading} mark={<IconMark icon="add_link" />} title="Connect a tool by address" sub="Paste the tool's connection address (it often ends in /mcp)." />
          {fromChatLine}
          <AddressStep value={address} onChange={v => { setAddress(v); setAddressError(null) }} onCheck={() => { void check() }} checking={busy === 'detect'}
            host={asked.ok ? hostOf(asked.url) : null} error={addressError}>{who_}</AddressStep>
          {here('address')}
        </View>
      </ConnectWindow>
    )
  }

  const nm = shownName ?? name
  if (step === 'signin') {
    // A connection that worked and lost its login or its key is renewed here, not found: it says what is asked of the Admin now.
    const lost = conn !== null ? lostOf(conn.state) : null
    const renew = lost === 'login' ? 'signin' : lost === 'key' && !app.keyInstead ? 'key' : null
    const title = busy === 'signin' && demo === null ? `Waiting for ${nm}` : renew === 'signin' ? `Sign in to ${nm} again` : renew === 'key' ? `Add a new key for ${nm}` : `Connect ${nm}`
    // The address line shows for a pasted address (a catalog tool is named by its row), with Change while nothing is prepared.
    const changeable = conn === null && checked !== null
    const steps = (kind === 'signin' || kind === 'app' || kind === 'key') && renewed === null && (kind !== 'key' || mcpHost !== null || builtKey)
    if (steps) {
      const sub = foundSub({ name: nm, kind, renew, keyInstead: app.keyInstead, leaving: busy === 'signin' && demo === null, loginHost, line: known?.line ?? null })
      const facts = <FoundFacts address={mcp !== null && (entry === null || fromChat !== null) && !builtKey ? mcp : null} moved={conn === null ? moved : null} busy={working}
        onChangeAddress={changeable ? () => { setChecked(null); setNotice(null); app.clear() } : undefined}
        name={conn?.name ?? name} about={conn?.about ?? about} onName={changeable ? (n, a) => { setName(n); setAbout(a) } : undefined} />
      const frame: Frame = { mark, title, sub, heading, onClose: close, facts }
      const notice_ = notice?.at === 'signin' && <>{here('signin', true)}{notice.n.reason === REASON_SIGNIN_CHANGED && conn !== null && conn.transport === 'https' && conn.path === 'signin' && (
        <Button className="mt-3" variant="outline" size="lg" disabled={working} onClick={() => { void reviewSignIn() }}>Review the new sign-in details</Button>)}</>
      const whoRow = conn === null && (
        <WhoRow value={who} onChange={setWho}>{known?.seesAsOne === true && who === 'everyone' && <p className="mt-2 text-sm text-pretty text-warning-text">{SEES_AS_ONE_LINE}</p>}</WhoRow>
      )
      // An API key in place of the sign-in, while no login works for it: before it's prepared, or while it waits for its
      // (first or next) sign-in. Never on a live one, never for a built connector, and never for a sign-in-only server (Slack, Xero).
      const keyable = !builtKey && !isSignInOnlyEndpoint(mcp) && (conn === null ? checked !== null : conn.transport === 'https' && conn.path === 'signin' && stepOfState(conn.state) === 'signin')
      const toKey: Link | null = keyable && (kind === 'signin' || kind === 'app') ? { label: 'Use an API key instead', onClick: () => { app.setKeyInstead(true); setNotice(null) } } : null
      // Signs in with the team's own app and still waits for that sign-in: the app can be pasted again (a new one replaces it).
      const changeApp: Link | null = app.own && conn !== null && conn.transport === 'https' && conn.path === 'signin' && stepOfState(conn.state) === 'signin'
        ? { label: 'Change the app', onClick: () => { app.ask('paste'); app.setRefused(readApp(conn.slug)?.id ?? null); setNotice(null) } } : null
      const otherHosts = loginHost !== null && others.length > 0 && <OtherHosts page={loginHost} hosts={others} known={!hold} onKnown={k => setKnownHosts(k ? others.join(' ') : '')} />
      return (
        <ConnectWindow steps label={title} onClose={close}>
          <View step="signin" fill>
            {kind === 'key'
              ? <KeyView frame={frame} name={nm} host={builtKey ? null : mcpHost} busy={held} instead={app.keyInstead}
                  place={conn === null || app.keyInstead ? place : undefined} onPlace={conn === null || app.keyInstead ? setPlace : undefined}
                  back={app.keyInstead ? { label: 'Sign in instead', onClick: () => { app.setKeyInstead(false); setNotice(null) } } : null}
                  onSave={k => { void saveKey(k) }} notice={notice_} top={fromChatLine}>{whoRow}</KeyView>
              : kind === 'app' && app.step === 'paste'
                ? <PasteView key={app.refused === null ? 'paste' : 'refused'} frame={frame} name={nm} host={loginHost} keptId={app.refused ?? ''} refused={app.refused !== null} busy={held} hold={hold}
                    // Back to step 1 while it can show something: what detect said, or a connection not prepared yet.
                    back={app.info !== null || conn === null ? { label: 'Back', onClick: () => { app.setStep('register'); setNotice(null) } } : null}
                    alt={toKey} onSave={(id, secret) => { void saveApp(id, secret) }} notice={notice_} top={fromChatLine}>{otherHosts}{whoRow}</PasteView>
              : kind === 'app'
                ? <RegisterView frame={frame} name={nm} host={loginHost} redirectUri={app.info?.redirectUri ?? null} scopes={app.info?.scopes ?? []} busy={held}
                    alt={toKey} onNext={() => { app.setStep('paste'); setNotice(null) }} notice={notice_} top={fromChatLine} />
              : <SignInView frame={frame} name={nm} host={loginHost} scopes={app.own ? app.info?.scopes ?? [] : []} busy={held} hold={hold} waiting={busy === 'signin' && demo === null}
                  back={changeApp} alt={toKey} onSignIn={() => { void signIn() }} notice={notice_} top={fromChatLine}>
                  {otherHosts}
                  {whoRow}
                  {demo !== null && <p data-demo-signin className="mt-4 text-sm text-pretty text-foreground-3">This is a demo, so Continue skips the sign-in and connects sample data.</p>}
                </SignInView>}
          </View>
        </ConnectWindow>
      )
    }
    const sub = kind === 'open' ? `Found it. ${nm} needs no sign-in.` : kind === 'connector' ? null : `${nm} signs in with your ${nm} account.`
    return (
      <ConnectWindow label={title} onClose={close}>
        <View step="signin">
          <Head heading={heading} mark={mark} title={title} sub={sub} />
          {fromChatLine}
          {mcp !== null && (entry === null || fromChat !== null) && !builtKey && <AddressLine address={mcp} busy={working} onChange={changeable ? () => { setChecked(null); setNotice(null) } : undefined} />}
          {conn === null && moved !== null && (
            <p data-address-moved className="mt-1 text-sm text-pretty text-muted-foreground">
              That address moved to <span className="font-mono text-foreground">{shortAddress(moved)}</span>, so that's the one Inhouse will use.
            </p>
          )}
          {renewed !== null && <PromiseBox reads={null} />}
          {checked !== null && conn === null && !(kind === 'open' && working) && (
            <Details name={name} about={about} onChange={(n, a) => { setName(n); setAbout(a) }} />
          )}
          {kind === 'open' && checked !== null && conn === null && !working && (
            <OpenBody name={name} host={mcpHost ?? ''} busy={held} onContinue={() => { void continueOpen() }}>{who_}</OpenBody>
          )}
          {renewed !== null && conn !== null && conn.destinations !== null && (
            <SignInChange changes={signInChanges(conn.destinations, renewed.destinations)} busy={working} onConfirm={() => { void confirmRenewed() }} onCancel={() => setRenewed(null)} />
          )}
          {kind === 'connector' && conn === null && <ConnectorBody name={name} busy={held} onStart={() => { void startConnector() }} onNotNow={() => { setChecked(null); setNotice(null) }}>{who_}</ConnectorBody>}
          {here('signin')}
        </View>
      </ConnectWindow>
    )
  }

  // A first connect, its defaults on their way (or refused, with Try again): no lists to read through.
  // After they were sent (saved but not live yet, or refused) the list now has its levels, so it's no longer a first connect,
  // but nothing in it is new to review: the slim screen stays, with what failed and its way on.
  if (step === 'review' && conn !== null && (defaultsPlan !== null || (defaultsSent === conn.id && done === null))) {
    return (
      <ConnectWindow label={`Connect ${nm}`} onClose={close}>
        <View step="review">
          <Head heading={heading} mark={mark} title={`Connect ${nm}`} sub={`${nm} is signed in.`} />
          {notice?.at === 'review'
            ? <>
                {here('review')}
                {snap === null
                  ? <Button className="mt-5 w-full" variant="outline" size="lg" disabled={working} onClick={() => { void loadTools(conn, 'review') }}>Read the tools again</Button>
                  : conn.state !== 'unavailable' && <Button className="mt-5 w-full" size="lg" disabled={working} onClick={() => { setNotice(null); void confirm() }}>Try again</Button>}
              </>
            : <>
                <PromiseBox reads={null} />
                <p role="status" className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden="true" />Setting up its tools.</p>
                {busy === 'confirm' && CARRIES_ON}
              </>}
        </View>
      </ConnectWindow>
    )
  }

  if (step === 'review') {
    // Tools confirmed before (a change since, or a sign-in again): their changes are reviewed, nothing new is connected.
    const reviewTitle = rereview || (snap !== null && !firstConnect(snap.tools)) ? `Review changes to ${nm}` : `Connect ${nm}`
    return (
      <ConnectWindow label={reviewTitle} wide onClose={close}>
        <View step="review">
          <Head heading={heading} mark={mark} title={reviewTitle} />
          {snap !== null && snap.tools.length > 0
            ? <ToolReview name={nm} tools={snap.tools} notStored={snap.notStored ?? 0} manifest={snap.manifest} picks={picks} onPick={c => setPicks(p => withPicks(p, c))}
                takenAtMs={snap.list?.fetchedAt.ms ?? null} busy={working} onConfirm={() => { void confirm() }} />
            : busy === 'tools' || (snap === null && notice === null) ? <p role="status" className="mt-4 text-sm text-muted-foreground">Reading its tools.</p>
            : snap !== null ? <p className="mt-4 text-sm text-pretty text-muted-foreground">{nm} offers no tools we can list.</p> : null}
          {busy === 'confirm' && CARRIES_ON}
          {/* Never a dead end: a list that couldn't be read, or came back empty, can be asked for again (route 168 reads the server's list afresh once its stored one is stale). */}
          {conn !== null && busy !== 'tools' && ((notice?.at === 'review' && snap === null) || (snap !== null && snap.tools.length === 0)) && <Button className="mt-4 w-full" variant="outline" size="lg" disabled={working} onClick={() => { void loadTools(conn, 'review') }}>Read the tools again</Button>}
          {here('review')}
        </View>
      </ConnectWindow>
    )
  }

  // Connected just now with no line on what it's for: the step drafts one, and Done saves what the Admin leaves in the field.
  const aboutLine = conn !== null && conn.about === '' && done !== null && done.atMs !== null
    ? aboutOnConnect(() => connRef.current ?? conn, now => { if (alive.current) { connRef.current = now; setConn(now) } }) : null
  return (
    <ConnectWindow label={done !== null ? `${nm} is connected` : `Connect ${nm}`} onClose={close}>
      <View step="connected">
        {done !== null
          ? <ConnectedStep heading={heading} name={nm} counts={done} personal={conn?.personal === true} about={aboutLine}
              trust={trust.view(offersTrust)} onTry={() => { void trust.leave(connRef.current ?? conn, offersTrust, () => newChat(`In ${nm}, `)) }} onDone={() => { void trust.leave(connRef.current ?? conn, offersTrust, close) }}
              onReview={() => { const c = connRef.current ?? conn; if (c !== null) void trust.leave(c, offersTrust, () => go('app', { appKey: c.id, toolTab: 'permissions' })) }} />
          : <>
              <Head heading={heading} mark={mark} title={`Connect ${nm}`} />
              {notice?.at === 'connected' && conn !== null
                ? <>
                    {here('connected')}
                    <div className="mt-6 flex flex-wrap gap-2.5 *:flex-1">
                      <Button variant="outline" size="lg" disabled={working} onClick={() => { void loadTools(conn) }}>Read the tools again</Button>
                      <Button variant="ghost" size="lg" onClick={close}>Close</Button>
                    </div>
                  </>
                : <p role="status" className="mt-4 text-sm text-muted-foreground">Reading what was confirmed.</p>}
            </>}
        {done !== null && chatAnswer?.over === true && <p role="status" className="mt-3.5 text-sm text-muted-foreground">The task isn't waiting for this any more.</p>}
        {done !== null && conn !== null && chatAnswer?.over === false && (
          <div role="alert" data-chat-answer className="mt-3.5 flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 text-pretty text-destructive-text">We couldn't tell the task it's connected. {chatAnswer.text}</span>
            <Button variant="outline" size="sm" onClick={() => answerCard(conn, done)}>Try again</Button>
          </div>
        )}
      </View>
    </ConnectWindow>
  )
}
