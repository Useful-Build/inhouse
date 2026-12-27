// The page of a tool connected by address. Status sits by the name and the page
// says one thing at a time: one notice when a working tool lost its login, key or tools, and nothing at all when all is well.
// A tool that has worked has two tabs: Overview (the connection, with an Admin's Pause and Disconnect, and the trust
// switch, route 164, that the egress guard's refusals point to) and Permissions (each tool's level, Permissions.tsx: an
// Admin sets them, a Member reads them). An Admin also gets a way into the connect dialog, where every credential step is
// done, and on the page itself: the name and what it's for (the pencil, route 163), a check of the tools now (route 167)
// and, for a sign-in through an app registered by hand, that app's ID with Replace app (route 166). A Member sees none of
// those. Words are ours, from the hub's state word.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { agent, demo, now } from '../../../agent'
import type { AgentErrorCode, ConnectionDetail, ConnectionToolsAnswer, ToolDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { fmtDayWord, fmtTime } from '../../../lib/format'
import { display } from '../../../state/display'
import { useUi } from '../../../state/store'
import { Spinner } from '@/components/ui/spinner'
import { Button, DetailList, EmptyState, Icon, IconButton, Page, PageHeader, PageTabs, SectionHeader, TabPanel } from '../../../ui'
import { Confirm, TAP } from '../../../ui/fields'
import { LoadError } from '../../../ui/retry'
import { firstConnect, hostOf, shortAddress, signInHost } from '../connect/flow'
import { startSignInAgain } from '../connect/signin'
import { rememberNeedsApp } from '../connect/pending'
import { LONG_LABEL } from '../long-label'
import { MembersApprove } from './MembersApprove'
import { Permissions } from './Permissions'
import { TrustData } from './TrustData'
import { EditDetails } from './EditDetails'
import { ReplaceApp } from './ReplaceApp'
import { ToolMark } from './ToolMark'
import { iconOf } from './icon-src'
import { APP_ID_UNSHOWN, LIBRARY_NOTE, STEP_UP_WORDS, TOOL_TABS, appRowOf, checkedWords, isConnected, isReview, laterThan, lostOf, needsAttention, noticeOf, pausedText, removedText, removeWords, settingUp, signedInWhen, statusOf, toolsChanged, whoIs } from './view'
import type { ToolTab } from './view'
import { BusyLabel } from './BusyLabel'

const CARD = 'rounded-2xl border border-border bg-card'
const DESC = 'text-sm text-pretty text-muted-foreground'
const LABEL = 'mt-7 mb-2.5'
/** A Connection row's value with its action at the end (App's Replace app, Tools checked's Check now). */
const SPLIT = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5'

type Connection = NonNullable<ToolDetail['connection']>


export function McpToolPage({ toolKey, detail, connection, admins = [] }: { toolKey: string; detail: ToolDetail; connection: Connection; admins?: readonly string[] }) {
  const go = useUi(s => s.go)
  const newChat = useUi(s => s.newChat)
  const showToast = useUi(s => s.showToast)
  const clearToast = useUi(s => s.clearToast)
  const phone = useUi(s => s.phone)
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const who = whoIs(me?.can)
  const name = detail.name
  const paused = detail.paused === true
  const slug = connection.id.slice('mcp:'.length)
  const tap = phone ? TAP : undefined

  // The page's own clock for "today at": taken once when it opens, on the app's clock (the demo's own in the demo).
  const [openedAt] = useState(() => now())
  // What was read, with the connection it was read for: a page kept while the route moves to another tool (a bell link) must never show
  // or act on the first one's answers under the second one's name.
  const [readConn, setConn] = useState<ConnectionDetail | null>(null)
  // The last read's end: the connection it was for and, when it failed, why (its code, for the retry line).
  const [readEnd, setReadEnd] = useState<{ id: string; failed?: { code?: AgentErrorCode } } | null>(null)
  const [readSnap, setSnap] = useState<{ id: string; snap: ConnectionToolsAnswer } | null>(null)
  const conn = readConn !== null && readConn.id === connection.id ? readConn : null
  const ended = readEnd?.id === connection.id ? readEnd : null
  const snap = readSnap !== null && readSnap.id === connection.id ? readSnap.snap : null
  // Why the tools couldn't be read (its code, for the retry line), or null while they're read or were.
  const [toolsFailed, setToolsFailed] = useState<{ code?: AgentErrorCode } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const [tab, setTab] = useState<ToolTab>(() => useUi.getState().toolTab ?? 'overview')
  useEffect(() => { if (useUi.getState().toolTab !== null) useUi.getState().patch({ toolTab: null }) }, [])
  // Bumped to read the connection again after a save that moves its revision (a level or a trust change), so the next
  // save goes at the hub's revision, never a stale one.
  const [reread, setReread] = useState(0)
  // Bumped to read only the connection again: after a level saved, the tab has already read the tools.
  const [rereadConn, setRereadConn] = useState(0)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  // The connection's addresses (to name the login page's host and where a key goes): an Admin's read (route 162). What
  // the agent can do with each tool, once it has worked: everyone's read (route 168), for the Permissions tab. Read again
  // whenever the hub's word changes. The tools are read as stored and without input schemas, so they show at once
  // however slow the server is; when that list is old the page asks again in the background and shows the newer one
  // when it comes (never over a later read: a save's own read moves the revision on).
  const reads = who !== 'member'
  const listed = isConnected(connection.state)
  // Signed in (or the key saved) from the review on: the state, not the tool list, says so, as the setup card does.
  const holdsCredential = listed || isReview(connection.state)
  useEffect(() => {
    let current = true
    if (reads) agent.connections.read(connection.id).then(
      c => { if (current && alive.current) { setConn(c.id === connection.id ? c : null); setReadEnd({ id: connection.id }) } },
      (e: unknown) => { if (current && alive.current) { setConn(null); setReadEnd({ id: connection.id, failed: e instanceof AgentError ? { code: e.code } : {} }) } },
    )
    return () => { current = false }
  }, [reads, connection.id, connection.state, connection.changed, reread, rereadConn])
  useEffect(() => {
    let current = true
    // In review too: whether any tool was ever confirmed decides the setup card's words.
    if (listed || (reads && isReview(connection.state))) {
      const id = connection.id
      agent.connections.tools(id, { stored: true, brief: true }).then(t => {
        if (!current || !alive.current) return
        setSnap({ id, snap: t }); setToolsFailed(null)
        if (t.stale !== true) return
        agent.connections.tools(id, { brief: true }).then(
          fresh => { if (current && alive.current) setSnap(now => (now !== null && now.id === id && laterThan(now.snap, fresh) ? now : { id, snap: fresh })) },
          (e: unknown) => { console.warn("Inhouse: the tools couldn't be checked again, so the stored list stays.", e) },
        )
      }, (e: unknown) => { if (current && alive.current) { setSnap(null); setToolsFailed(e instanceof AgentError ? { code: e.code } : {}) } })
    }
    return () => { current = false }
  }, [reads, listed, connection.id, connection.state, connection.changed, reread])

  const status = statusOf(who, connection, paused)
  const attention = needsAttention(connection)
  const notice = noticeOf(who, connection, name, admins)
  const setup = settingUp(who, connection, name, snap !== null && firstConnect(snap.tools))
  const loginHost = conn?.destinations != null ? signInHost(conn.destinations) : null
  const lost = lostOf(connection.state)
  const live = connection.state === 'live'

  // The pause, disconnect or remove on its way: its button says so and none can be pressed again until it settles.
  const [working, setWorking] = useState<'pause' | 'disconnect' | 'remove' | null>(null)
  const onPause = () => {
    setWorking('pause')
    // The toast once the switch is saved; a refusal has the agent's own notice instead (every code tells one).
    agent.setToolPaused(toolKey, !paused).then(() => {
      if (paused) { showToast(`Your Inhouse agent can read ${name} again.`); return }
      showToast(`Access paused. Your Inhouse agent has stopped reading ${name}.`, { undo: () => { agent.setToolPaused(toolKey, false).catch(() => {}); clearToast() } })
    }, () => {}).finally(() => { if (alive.current) setWorking(null) })
  }
  async function disconnect(): Promise<void> {
    setConfirming(false)
    setWorking('disconnect')
    try {
      const { revoked } = await agent.disconnectTool(toolKey)
      showToast(revoked ? `${name} is disconnected.` : `${name} is disconnected, but its access wasn't removed on its side. Remove the app there too.`, revoked ? undefined : { icon: 'info', tier: 'stays' })
    } catch { /* told by the agent's notice: every code tells one */ } finally { if (alive.current) setWorking(null) }
  }

  // Remove, in any state: the page stays, Remove saying it's on its way, until the remove answers. Then back to Tools,
  // whose list was read again by then and shows the tool under Not connected, ready to add fresh. A refusal keeps the
  // page as it was, with the agent's notice.
  async function remove(): Promise<void> {
    setConfirmingRemove(false)
    setWorking('remove')
    useUi.getState().patch({ removingTool: toolKey })
    let revoked: boolean
    try {
      ({ revoked } = await agent.connections.remove(connection.id))
    } catch {
      // Told by the agent's notice: every code tells one.
      useUi.getState().patch({ removingTool: null })
      if (alive.current) setWorking(null)
      return
    }
    // Not guarded on `alive`: the list read again drops this tool, which can unmount the page before this line runs.
    go('apps')
    // Cleared only after leaving: the app may not have judged the old route yet while this page is still the current one.
    useUi.getState().patch({ removingTool: null })
    showToast(removedText(name, revoked), revoked ? undefined : { icon: 'info', tier: 'stays' })
  }

  // "Sign in again": the connect dialog's guarded redirect (an Admin's click only). A refusal or a failure is said in a toast,
  // except a login server that needs a registered app, which opens the dialog at its app card.
  // A connect left before its sign-in comes back to the connect dialog, which finishes it; a sign-in again, to this page.
  const [signingIn, setSigningIn] = useState(false)
  async function signInAgain(toDialog = false): Promise<void> {
    if (conn === null) return
    setSigningIn(true)
    const r = await startSignInAgain(conn, toDialog)
    if (!alive.current) return
    if (r === 'left') return
    setSigningIn(false)
    // The sign-in also goes to a host the Admin has to know: the dialog names it and waits for their word.
    if (r === 'ask-host') { goConnect(); return }
    // The login server takes no Inhouse app by itself: trying again here can't help, the dialog's app card can.
    if (r === 'needs-app') { rememberNeedsApp(conn.slug); goConnect(); return }
    showToast("We couldn't start the sign-in. Try again.", { icon: 'info', tier: 'error' })
  }

  // Both stable: the Permissions rows are memoised on them.
  const goConnect = useCallback(() => go('connect', { connectKey: slug }), [go, slug])
  // The tab's own read after a change: kept for the connection it was read for. A level saved moved the connection's
  // revision too, so the connection is read again (the trust switch then saves at the new one).
  const onRead = useCallback((id: string, t: ConnectionToolsAnswer) => { if (alive.current) { setSnap({ id, snap: t }); setRereadConn(n => n + 1) } }, [])

  // The name and what it's for, edited in place of the title (an Admin's, at the revision read). `draft`: opened by
  // "Draft it", with the model's line in the field (route 178); nothing is saved until Save changes.
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<{ at: 'drafting' } | { at: 'ready'; about: string } | null>(null)
  // The draft asked last: the pencil, Cancel or a save moves it on, so a draft answered after the Admin moved on (to
  // their own words, or away) is dropped instead of opening the form again over them.
  const drafted = useRef(0)
  async function draftAbout(): Promise<void> {
    const asked = ++drafted.current
    setDraft({ at: 'drafting' })
    try {
      const about = await agent.connections.draftAbout(connection.id)
      if (!alive.current || asked !== drafted.current) return
      setDraft({ at: 'ready', about }); setEditing(true)
    } catch {
      // Any failure reads the same to the Admin, who can write the line themselves.
      if (!alive.current || asked !== drafted.current) return
      setDraft(null)
      showToast("We couldn't draft it. Try again, or write it yourself.", { icon: 'info', tier: 'error' })
    }
  }
  const startEditing = () => { drafted.current++; setDraft(null); setEditing(true) }
  const stopEditing = () => { drafted.current++; setEditing(false); setDraft(null) }
  async function saveDetails(nm: string, ab: string): Promise<string | null> {
    if (conn === null) return "We couldn't save that. Try again."
    try {
      await agent.connections.update(connection.id, { ifRev: conn.rev, name: nm, about: ab })
    } catch (e) {
      if (alive.current) setRereadConn(n => n + 1)
      return e instanceof AgentError && e.code === 'conflict' ? 'Someone changed this tool meanwhile. Check it and save again.' : "We couldn't save that. Try again."
    }
    if (!alive.current) return null
    stopEditing(); setRereadConn(n => n + 1)
    showToast('Changes saved.')
    return null
  }

  // "Check now": the hub reads the tools from the server now (and stores them for every live MCP path); the page then reads what it stored and says what changed.
  const [checking, setChecking] = useState<{ at: 'checking' } | { at: 'done'; changed: number | null; review: boolean } | { at: 'failed'; text: string } | null>(null)
  async function checkNow(): Promise<void> {
    const id = connection.id
    const before = snap
    setChecking({ at: 'checking' })
    try {
      await agent.connections.check(id)
      const t = await agent.connections.tools(id, { stored: true, brief: true })
      if (!alive.current) return
      setSnap({ id, snap: t }); setRereadConn(n => n + 1)
      const changed = before === null ? null : toolsChanged(before.tools, t.tools)
      const review = t.tools.some(x => x.hidden === 'changed' || (x.hidden === null && (x.mode === 'new' || x.added === true)))
      setChecking({ at: 'done', changed, review })
    } catch (e) {
      if (!alive.current) return
      setChecking({ at: 'failed', text: e instanceof AgentError && e.reason === 'unreachable' ? `${name} isn't answering. Try again in a moment.` : "We couldn't check its tools. Try again." })
    }
  }

  // Replace app: the new app's ID and secret, saved over the old one (a live login held under it ends: Sign in again).
  const [replacing, setReplacing] = useState(false)
  async function replaceApp(clientId: string, clientSecret: string | null): Promise<string | null> {
    const signedIn = listed && holdsCredential && lost === null
    try {
      await agent.connections.giveCredential(connection.id, { kind: 'client', clientId, clientSecret })
    } catch {
      return "We couldn't save the app. Check its ID and secret, and try again."
    }
    if (!alive.current) return null
    setReplacing(false); setReread(n => n + 1)
    showToast(signedIn ? `${name}'s app is replaced. Sign in again to use it.` : `${name}'s app is replaced.`)
    return null
  }

  const tag = <Badge variant={attention ? 'warning' : 'status'} size="md" data-tool-status>{status}</Badge>
  const checkedAt = snap?.list ?? conn?.list ?? null
  const info: [string, ReactNode][] = []
  if (reads && conn === null && ended === null) {
    info.push([connection.path === 'key' ? 'API key' : 'Sign-in', <Skeleton key="s" aria-hidden="true" data-conn-loading className="inline-block h-4 w-36 align-middle animate-none rounded-sm" />])
    info.push([connection.path === 'key' ? 'Only sent to' : 'Address', <Skeleton key="a" aria-hidden="true" data-conn-loading className="inline-block h-4 w-44 align-middle animate-none rounded-sm" />])
  }
  if (reads && conn !== null) {
    if (connection.path === 'signin') {
      const since = conn.signedInAt !== undefined ? ` ${signedInWhen(fmtDayWord(conn.signedInAt, openedAt, display()), fmtTime(conn.signedInAt, display()))}` : ''
      const signedIn = lost === 'login' ? 'Ended' : loginHost !== null && holdsCredential ? `Signed in at ${loginHost}${since}` : 'Not signed in yet'
      // A server refused a call for want of a scope: the next sign-in asks for it, so the line says to sign in again.
      const stepUp = connection.stepUp === true && holdsCredential && lost === null
      info.push(['Sign-in', stepUp ? (
        <span key="s" className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span>{signedIn}. {STEP_UP_WORDS}.</span>
          {who === 'admin' && <Button variant="outline" size="sm" disabled={signingIn} onClick={() => void signInAgain()}>Sign in again</Button>}
        </span>
      ) : signedIn])
      // The app registered by hand that the sign-in uses: its ID (never its secret), and a way to replace it.
      const appRow = who === 'admin' ? appRowOf(conn, holdsCredential) : null
      if (appRow !== null) {
        info.push(['App', (
          <span key="app" className={SPLIT}>
            {appRow === 'unshown'
              ? <span data-client-id-unshown className="min-w-0 text-sm text-pretty">{APP_ID_UNSHOWN}</span>
              : <span data-client-id className="min-w-0 font-mono text-sm wrap-anywhere">{appRow.clientId}</span>}
            <Button variant="outline" size="sm" onClick={() => setReplacing(true)}>Replace app</Button>
          </span>
        )])
      }
    }
    if (connection.path === 'key') info.push(['API key', lost === 'key' ? `Refused by ${name}. It can't be viewed.` : holdsCredential ? "Saved. It can't be viewed." : 'Not added yet'])
    if (connection.path === 'none') info.push(['Sign-in', 'None needed'])
    if (conn.destinations !== null) info.push([connection.path === 'key' ? 'Only sent to' : 'Address', <span key="a" className="font-mono">{connection.path === 'key' ? hostOf(conn.destinations.mcp) : shortAddress(conn.destinations.mcp)}</span>])
  }
  // These two need no read of the connection, so a Member's Overview has them too.
  info.push(['Who uses it', connection.personal === true ? `Only you. ${LIBRARY_NOTE}` : 'Whole team'])
  if (checkedAt !== null) {
    const when = `${fmtDayWord(checkedAt.fetchedAt, openedAt, display())} at ${fmtTime(checkedAt.fetchedAt, display())}`
    // An Admin's check of a live MCP server now: built connectors have fixed manifest tools, so only https MCP servers check.
    const checkable = who === 'admin' && live && !paused && conn !== null && conn.transport !== 'connector'
    info.push(['Tools checked', !checkable ? when : (
      <span key="checked" data-tools-checked className={SPLIT}>
        <span className="min-w-0">
          {when}
          {checking?.at === 'done' && (
            <span data-checked className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-success-text">
              <span className="flex items-center gap-1.5"><Icon name="check_circle" size={16} className="flex-none" />{checkedWords(checking.changed)}</span>
              {checking.changed !== null && checking.changed > 0 && (
                <Button variant="link" size="sm" className="h-auto p-0 text-brand-text" onClick={checking.review ? goConnect : () => setTab('permissions')}>
                  {checking.review ? 'Review' : 'View permissions'}
                </Button>
              )}
            </span>
          )}
          {checking?.at === 'failed' && <span role="alert" className="mt-0.5 block text-sm text-pretty text-destructive-text">{checking.text}</span>}
        </span>
        {checking?.at === 'checking'
          ? <span role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground"><Spinner aria-hidden="true" />Checking {name}'s tools</span>
          : <Button variant="outline" size="sm" onClick={() => { void checkNow() }}>Check now</Button>}
      </span>
    )])
  }
  if (connection.lastRead !== undefined) info.push(['Last read', `${fmtDayWord(connection.lastRead, openedAt, display())} at ${fmtTime(connection.lastRead, display())}`])
  const controls = who === 'admin' && (listed || isReview(connection.state))
  const overview = (info.length > 0 || who === 'admin') && (
    <>
      {ended?.failed && <LoadError what="its connection details" error={ended.failed.code} onRetry={() => { setReadEnd(null); setRereadConn(n => n + 1) }} />}
      <SectionHeader title="Connection" className={LABEL} />
      <div className={cn(CARD, 'px-5 py-2.5')}>
        {info.length > 0 && <DetailList variant="relaxed" items={info} className="text-base" />}
        {who === 'admin' && (
          <div className="flex flex-wrap gap-2 py-3">
            {controls && listed && <Button variant="secondary" size="lg" className={tap} disabled={working !== null} onClick={onPause}><BusyLabel busy={working === 'pause'} idle={paused ? 'Resume access' : 'Pause access'} doing={paused ? 'Resuming' : 'Pausing'} /></Button>}
            {controls && connection.path !== 'none' && <Button variant="outline" size="lg" className={tap} disabled={working !== null} onClick={() => setConfirming(true)}><BusyLabel busy={working === 'disconnect'} idle="Disconnect" doing="Disconnecting" /></Button>}
            {/* Rare and for good: set apart at the row's end, and only the confirm's button is the filled red one. */}
            <Button variant="outline" size="lg" data-remove-tool className={cn('ml-auto text-destructive-text', tap)} disabled={working !== null} onClick={() => setConfirmingRemove(true)}>
              {working !== 'remove' && <Icon name="delete" size={18} />}<BusyLabel busy={working === 'remove'} idle="Remove" doing="Removing" />
            </Button>
          </div>
        )}
      </div>
    </>
  )

  return (
    <Page className="pt-4.5" data-mcp-tool={toolKey}>
      <Button variant="quiet" onClick={() => go('apps')} className="gap-1">
        <Icon name="arrow_back" size={17} />Tools
      </Button>
      {editing && conn !== null ? (
        <div className="mt-4 flex items-start gap-4">
          <ToolMark name={name} logo={connection.logo} icon={iconOf(connection)} size="xl" className="shadow-card" />
          <EditDetails name={conn.name} about={conn.about} draft={draft?.at === 'ready' ? draft.about : undefined} onSave={saveDetails} onCancel={stopEditing} />
        </div>
      ) : (
        <PageHeader className="mt-4" title={name} description={detail.desc !== '' ? detail.desc : who === 'admin' && conn !== null && conn.about === '' && live ? (
            <span data-no-about className="flex flex-wrap items-center gap-2.5">
              <span className="text-muted-foreground">No line on what it's for yet.</span>
              <Button variant="soft" size="sm" className="h-6.5 gap-1.25 rounded-full pr-2.5 pl-2" disabled={draft !== null} onClick={() => { void draftAbout() }}>
                {draft?.at === 'drafting' ? <><Spinner aria-hidden="true" />Drafting</> : <><Icon name="spark" size={12} className="text-brand" />Draft it</>}
              </Button>
            </span>
          ) : undefined}
          leading={<ToolMark name={name} logo={connection.logo} icon={iconOf(connection)} size="xl" className="shadow-card" />}
          tag={who === 'admin' && conn !== null
            ? <span className="flex items-center gap-1">{tag}<IconButton icon="edit" label="Edit name and what it's for" size={18} onClick={startEditing} /></span>
            : tag}
          actions={live && !paused ? (
            <Button variant="outline" size="lg" className={LONG_LABEL} onClick={() => newChat(`In ${name}, `)}>
              <Icon name="chat_bubble" size={17} />Ask about {name}
            </Button>
          ) : undefined} />
      )}

      {notice !== null && (
        <section data-tool-notice className={cn(CARD, 'mt-6 px-5.5 py-5')} aria-label="What needs doing">
          <div className="flex items-start gap-3.5">
            <span className="flex size-8.5 flex-none items-center justify-center rounded-lg bg-warning-tint text-warning-text"><Icon name={notice.icon} size={18} /></span>
            <div className="min-w-0 flex-1">
              <h2 className="text-md font-strong text-pretty">{notice.title}</h2>
              <p className="mt-0.5 text-sm text-pretty text-foreground-2">{notice.text}</p>
              {notice.who !== null && <p className="mt-1 text-sm text-pretty text-muted-foreground">{notice.who}</p>}
            </div>
          </div>
          {notice.ask !== 'none' && notice.action !== null && <div className="mt-3.5"><Button size="lg" onClick={notice.ask === 'permissions' ? () => setTab('permissions') : goConnect}>{notice.action}</Button></div>}
        </section>
      )}

      {notice === null && setup?.slim === true && (
        <section data-tool-setup="signin" aria-label="Being connected" className={cn(CARD, 'mt-6 flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-4.5 py-3')}>
          <Icon name="hourglass_empty" size={18} className="flex-none text-warning-text" />
          <p className="min-w-0 flex-1 text-sm text-pretty text-foreground-2"><span className="font-strong text-foreground">{setup.title}</span> {setup.text}</p>
          <Button disabled={signingIn || conn === null} onClick={() => { if (demo !== null) goConnect(); else void signInAgain(true) }}>Sign in to {name}</Button>
        </section>
      )}

      {notice === null && setup !== null && setup.slim !== true && (
        <section data-tool-setup className={cn(CARD, 'mt-6 px-5.5 py-5')} aria-label="Being connected">
          <h2 className="text-md font-strong text-pretty">{setup.title}</h2>
          <p className="mt-0.5 text-sm text-pretty text-foreground-2">{setup.text}</p>
          {who === 'admin' && <div className="mt-3.5"><Button size="lg" onClick={goConnect}>{isReview(connection.state) ? 'Finish connecting' : 'Continue connecting'}</Button></div>}
        </section>
      )}

      {paused && listed && <EmptyState className="mt-6">{pausedText(who, name)}</EmptyState>}

      {listed ? (
        <PageTabs value={tab} onChange={setTab} tabs={TOOL_TABS} label={name} className="mt-7">
          <TabPanel value="overview">
            {overview}
            <TrustData key={connection.id} connectionId={connection.id} name={name} trusted={conn?.trusted ?? connection.trusted}
              rev={who === 'admin' && conn !== null ? conn.rev : null} onSaved={() => { if (alive.current) setReread(n => n + 1) }} className={LABEL} />
          </TabPanel>
          <TabPanel value="permissions">
            {snap === null && toolsFailed === null && <p role="status" className={cn(DESC, 'mt-5')}>Reading its tools.</p>}
            {toolsFailed !== null && <LoadError what="its tools" error={toolsFailed.code} onRetry={() => { setToolsFailed(null); setReread(n => n + 1) }} />}
            {snap !== null && <Permissions connectionId={connection.id} name={name} state={connection.state} snap={snap} admin={who === 'admin'} onRead={onRead} onReview={goConnect} />}
            {/* Who approves this tool's changes; the switch for whoever may change brand settings, words for a Member. */}
            <MembersApprove connectionId={connection.id} name={name} mayChange={me?.can.editBrandSettings === true} className={LABEL} />
          </TabPanel>
        </PageTabs>
      ) : overview}
      {replacing && <ReplaceApp name={name} signedIn={listed && holdsCredential && lost === null} onCancel={() => setReplacing(false)} onSave={replaceApp} />}
      {confirming && (
        <Confirm label={`Disconnect ${name}`} title={`Disconnect ${name}?`} action="Disconnect" onCancel={() => setConfirming(false)} onConfirm={() => { void disconnect() }}>
          Your Inhouse agent stops reading {name} and its access is removed. You can connect it again any time.
        </Confirm>
      )}
      {confirmingRemove && (() => {
        const words = removeWords(name, connection.path !== 'none' && holdsCredential)
        return (
          <Confirm label={`Remove ${name}`} title={`Remove ${name}?`} action="Remove" onCancel={() => setConfirmingRemove(false)} onConfirm={() => { void remove() }}>
            {/* The confirm's text is one paragraph already, so the two parts are blocks inside it. */}
            <span className="block">{words.text}</span>
            <span className="mt-2.5 block">{words.also}</span>
          </Confirm>
        )
      })()}
    </Page>
  )
}
