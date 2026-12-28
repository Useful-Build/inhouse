// The page of a tool connected by address, as a source for the page every connector has (ConnectorPage.tsx): it reads the
// connection and its tools, and hands over the facts, the one notice (view.ts) and what each button does. An Admin gets the
// ways into the connect dialog, where every credential step is done, and on the page itself: Pause, Disconnect and Remove,
// the name and what it's for (the pencil, route 163), a check of the actions now (route 167), the two Access switches
// (route 164's is the one the egress guard's refusals point to), each action's level (Permissions.tsx) and, for a sign-in
// through an app registered by hand, that app's ID with Replace (route 166). A Member reads the same page and gets none of
// those. Words are ours, from the hub's state word.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { agent, demo, now } from '../../../agent'
import type { AgentErrorCode, ConnectionDetail, ConnectionToolsAnswer, Instant, ToolDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { fmtDayWord, fmtTime } from '../../../lib/format'
import { display } from '../../../state/display'
import { useUi } from '../../../state/store'
import { Button, Icon } from '../../../ui'
import { DetailSection, PANEL } from '../../../ui/detail'
import type { DetailFact } from '../../../ui/detail'
import { Confirm } from '../../../ui/fields'
import { LoadError } from '../../../ui/retry'
import { askAdmins } from '../../../lib/admins'
import type { ConnectionCheckChanges } from '../../../../shared/contract/connections'
import { membersApproveTools, MEMBERS_APPROVE_SETTING } from '../../../../shared/contract/settings-table'
import { firstConnect, shortAddress } from '../connect/flow'
import { startSignInAgain } from '../connect/signin'
import { rememberNeedsApp } from '../connect/pending'
import { MembersApprove } from './MembersApprove'
import { Permissions } from './Permissions'
import { TrustData } from './TrustData'
import { EditDetails } from './EditDetails'
import { ReplaceApp } from './ReplaceApp'
import { ToolMark } from './ToolMark'
import { iconOf } from './icon-src'
import { APP_ID_UNSHOWN, LIBRARY_NOTE, appRowOf, checkedWords, foundIn, isConnected, isLeftOut, isReview, laterThan, lostOf, noticeOf, removedText, removeWords, settingUp, statusOf, toolsChanged, whenOf, whoIs } from './view'
import { ConnectorPage, FactLink } from './ConnectorPage'
import type { PageNotice } from './ConnectorPage'
import { canLines, permissionGroups } from './levels'
import type { UsedBy } from './skills-using'
import { useControls } from './use-controls'
import type { ToolTab } from './view'

/** The page while a read is on its way. */
const Waiting = ({ w }: { w: string }) => <Skeleton aria-hidden="true" data-conn-loading className={`h-4 ${w} animate-none rounded-sm`} />
const NO_SKILLS: UsedBy = { shown: [], more: 0 }

type Connection = NonNullable<ToolDetail['connection']>

export function McpToolPage({ toolKey, detail, connection, admins = [], skills = NO_SKILLS }: {
  toolKey: string; detail: ToolDetail; connection: Connection; admins?: readonly string[]; skills?: UsedBy
}) {
  const go = useUi(s => s.go)
  const newChat = useUi(s => s.newChat)
  const showToast = useUi(s => s.showToast)
  const ask = useUi(s => s.ask)
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const { settings } = useSyncExternalStore(agent.subscribe, agent.getSnapshot)
  const who = whoIs(me?.can)
  const name = detail.name
  const paused = detail.paused === true
  const slug = connection.id.slice('mcp:'.length)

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
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const [tab, setTab] = useState<ToolTab>(() => useUi.getState().toolTab ?? 'overview')
  useEffect(() => { if (useUi.getState().toolTab !== null) useUi.getState().patch({ toolTab: null }) }, [])
  // Bumped to read the connection again after a save that moves its revision (a level or a trust change), so the next
  // save goes at the hub's revision, never a stale one.
  const [reread, setReread] = useState(0)
  // Bumped to read only the connection again: after a level saved, the tab has already read the tools.
  const [rereadConn, setRereadConn] = useState(0)
  // What this visit's Check now said, on the Actions checked row.
  const [checking, setChecking] = useState<{ at: 'checking' } | { at: 'done'; changed: number | null; by?: ConnectionCheckChanges; review: boolean } | { at: 'failed'; text: string } | null>(null)
  // The connect dialog, open over this page, may have changed what was read: read again once it closes.
  const connecting = useUi(s => s.page === 'connect')
  const [wasConnecting, setWasConnecting] = useState(connecting)
  if (wasConnecting !== connecting) {
    setWasConnecting(connecting)
    // What this visit's check found may be answered there: it's said no more, and the row offers a new check.
    if (!connecting) { setReread(n => n + 1); setChecking(null) }
  }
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
  const lost = lostOf(connection.state)
  const live = connection.state === 'live'
  // Inhouse can use it now. Otherwise the notice says why not, and the page makes no claim beside it.
  const usable = live && !paused && !isLeftOut(connection)

  const { working, setWorking, resume, disconnectButton, pauseButton, confirm } = useControls({ toolKey, name, paused, keeps: true })

  // Remove, in any state: the page stays, Remove saying it's on its way, until the remove answers. Then back to Connectors,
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

  // The name and what it's for, edited in a window (an Admin's, at the revision read). `draft`: opened by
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
      return e instanceof AgentError && e.code === 'conflict' ? 'Someone changed this connector meanwhile. Check it and save again.' : "We couldn't save that. Try again."
    }
    if (!alive.current) return null
    stopEditing(); setRereadConn(n => n + 1)
    showToast('Changes saved.')
    return null
  }

  // "Check now": the hub reads the tools from the server now (and stores them for every live MCP path); the page then reads what it stored and says what changed.
  async function checkNow(): Promise<void> {
    const id = connection.id
    const before = snap
    setChecking({ at: 'checking' })
    try {
      const { changes: by } = await agent.connections.check(id)
      const t = await agent.connections.tools(id, { stored: true, brief: true })
      if (!alive.current) return
      setSnap({ id, snap: t }); setRereadConn(n => n + 1)
      const changed = by !== undefined ? foundIn(by) : before === null ? null : toolsChanged(before.tools, t.tools)
      const review = t.tools.some(x => x.hidden === 'changed' || (x.hidden === null && (x.mode === 'new' || x.added === true)))
      setChecking({ at: 'done', changed, ...(by !== undefined ? { by } : {}), review })
    } catch (e) {
      if (!alive.current) return
      setChecking({ at: 'failed', text: e instanceof AgentError && e.reason === 'unreachable' ? "Didn't answer" : "Couldn't check" })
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

  const admin = who === 'admin'
  const when = (at: Instant) => whenOf(fmtDayWord(at, openedAt, display()), fmtTime(at, display()))
  const groups = snap !== null ? permissionGroups(snap.tools, connection.state) : null
  const openPermissions = () => setTab('permissions')

  const facts: DetailFact[] = []
  // A server refused a call for want of a scope: the next sign-in asks for it.
  const stepUp = admin && connection.stepUp === true && holdsCredential && lost === null
    ? <FactLink disabled={signingIn || conn === null} onClick={() => void signInAgain()}>Sign in again to allow more</FactLink>
    : undefined
  const reading = reads && conn === null && ended === null
  const signedIn = connection.path === 'signin' && holdsCredential && lost !== 'login'
  const since = signedIn ? conn?.signedInAt : undefined
  facts.push({ label: 'Status', value: <span data-tool-status>{status}</span>, action: since === undefined && !reading ? stepUp : undefined })
  if (since !== undefined) facts.push({ label: 'Since', value: when(since), action: stepUp })
  if (reading) {
    if (connection.path === 'key') facts.push({ label: 'API key', value: <Waiting w="w-28" /> })
    else if (signedIn) facts.push({ label: 'Since', value: <Waiting w="w-28" /> })
    facts.push({ label: 'Address', value: <Waiting w="w-36" /> })
  }
  if (reads && conn !== null) {
    // The app registered by hand that the sign-in uses: its ID (never its secret), and a way to replace it.
    const app = admin && connection.path === 'signin' ? appRowOf(conn, holdsCredential) : null
    if (app !== null) {
      facts.push({
        label: 'App ID',
        value: app === 'unshown' ? <span data-client-id-unshown>{APP_ID_UNSHOWN}</span> : <span data-client-id className="font-mono text-xs">{app.clientId}</span>,
        action: <FactLink label={`Replace ${name}'s app`} onClick={() => setReplacing(true)}>Replace</FactLink>,
      })
    }
    if (connection.path === 'key') facts.push({ label: 'API key', value: lost === 'key' ? `Refused by ${name}. It can't be viewed.` : holdsCredential ? "Saved. It can't be viewed." : 'Not added yet' })
    if (conn.destinations !== null && conn.transport !== 'connector') facts.push({ label: 'Address', value: <span className="font-mono text-xs">{shortAddress(conn.destinations.mcp)}</span> })
  }
  // The rest needs no read of the connection, so a Member has them too.
  facts.push({ label: 'Used by', value: connection.personal === true ? 'Only you' : 'Whole team' })
  const checkedAt = snap?.list ?? conn?.list ?? null
  // A connector we built has its actions fixed by us; an Admin checks any other live one now.
  if (conn?.transport === 'connector') facts.push({ label: 'Actions', value: 'Kept up to date by Inhouse' })
  else if (checkedAt !== null) {
    facts.push({
      label: 'Actions checked',
      // What this visit's check said stands in for the time until the page is opened again.
      value: checking === null || !live || paused ? when(checkedAt.fetchedAt)
        : checking.at === 'checking' ? <span role="status">Checking</span>
          : checking.at === 'done' ? <span data-checked role="status">{checkedWords(checking.changed, checking.by)}</span>
            : <span role="alert">{checking.text}</span>,
      action: admin && live && !paused && conn !== null ? (
        <span data-tools-checked>
          {checking?.at === 'done' && checking.changed !== null && checking.changed > 0
            ? <FactLink label={checking.review ? 'Review the changed actions' : 'View permissions'} onClick={checking.review ? goConnect : openPermissions}>{checking.review ? 'Review' : 'View'}</FactLink>
            // Stays while the check runs, so the rows under it don't move.
            : <FactLink disabled={checking?.at === 'checking'} onClick={() => { void checkNow() }}>Check now</FactLink>}
        </span>
      ) : undefined,
    })
  }
  if (connection.lastRead !== undefined) facts.push({ label: 'Last read', value: when(connection.lastRead) })
  const trusted = conn?.trusted ?? connection.trusted
  if (listed) {
    const change = (label: string) => (admin ? <FactLink label={label} onClick={openPermissions}>Change</FactLink> : undefined)
    facts.push({ label: "Members' changes", value: membersApproveTools(settings[MEMBERS_APPROVE_SETTING]).includes(connection.id) ? 'Allowed' : 'An admin approves', action: change("Change members' changes") })
    facts.push({ label: "Other tools' data", value: trusted ? 'Shared' : 'Not shared', action: change("Change other tools' data") })
  }

  const changed = groups === null ? [] : [...groups.read, ...groups.write].filter(r => r.status === 'Changed')
  const issue = noticeOf(who, connection, name, admins, { paused, changedTitle: changed.length === 1 ? changed[0]!.title : undefined })
  const setup = settingUp(who, connection, name, snap !== null && firstConnect(snap.tools), admins)
  const notice: PageNotice | null = issue !== null
    ? {
        ...issue, hooks: { 'data-tool-notice': true },
        action: issue.ask === 'permissions' && tab === 'permissions' ? null : issue.action,
        onAct: issue.ask === 'permissions' ? openPermissions : issue.ask === 'resume' ? resume : goConnect,
        disabled: working !== null, doing: issue.ask === 'resume' && working === 'pause' ? 'Resuming' : undefined,
      }
    : setup !== null
      ? {
          ...setup, hooks: { 'data-tool-setup': setup.ask === 'signin' ? 'signin' : true },
          onAct: setup.ask === 'signin' && demo === null ? () => { void signInAgain(true) } : goConnect,
          disabled: working !== null || (setup.ask === 'signin' && (signingIn || conn === null)),
        }
      : null

  // What the actions' read is doing, on both tabs.
  const unread = snap !== null ? undefined
    : toolsFailed !== null ? <LoadError what="its actions" error={toolsFailed.code} onRetry={() => { setToolsFailed(null); setReread(n => n + 1) }} />
      : <p role="status" className="text-sm text-muted-foreground">Reading its actions.</p>
  const rows = groups === null ? [] : [...groups.read, ...groups.write]

  return (
    <>
      <ConnectorPage hooks={{ 'data-mcp-tool': toolKey }} name={name}
        mark={<ToolMark name={name} logo={connection.logo} icon={iconOf(connection)} size="xl" className="border-0 shadow-plugin-ring" />}
        about={detail.desc !== '' ? detail.desc : admin && conn !== null && conn.about === '' && live ? (
          <span data-no-about>
            No line on what it's for yet.
            <span className="ml-2"><FactLink disabled={draft !== null} onClick={() => { void draftAbout() }}>{draft?.at === 'drafting' ? 'Drafting' : 'Draft it'}</FactLink></span>
          </span>
        ) : undefined}
        onEdit={admin && conn !== null ? startEditing : undefined}
        actions={<>
          {admin && listed && connection.path !== 'none' && disconnectButton}
          {admin && live && !paused && pauseButton}
          {usable && <Button size="lg" aria-label={`Ask about ${name}`} onClick={() => newChat(`In ${name}, `)}><Icon name="chat_bubble" size={18} />Ask</Button>}
        </>}
        notice={notice}
        problem={ended?.failed && <LoadError what="its connection details" error={ended.failed.code} onRetry={() => { setReadEnd(null); setRereadConn(n => n + 1) }} />}
        tab={tab} onTab={setTab}
        questions={usable ? detail.ex : []} onAsk={q => { void ask(q) }}
        can={usable && groups !== null ? canLines(rows, groups.write.length > 0, name) : []}
        waiting={usable ? unread : undefined}
        facts={facts} note={connection.personal === true ? LIBRARY_NOTE : undefined} skills={skills}
        remove={admin ? { busy: working === 'remove', disabled: working !== null, onClick: () => setConfirmingRemove(true) } : undefined}
        permissions={!listed ? undefined : {
          count: usable && groups !== null ? rows.length : undefined, edits: admin, ask: admin ? null : askAdmins(admins, 'change one'),
          body: <>
            <DetailSection title="Access" gap="access">
              <div className={PANEL}>
                <MembersApprove connectionId={connection.id} name={name} mayChange={me?.can.editBrandSettings === true} />
                <TrustData key={connection.id} connectionId={connection.id} name={name} trusted={trusted}
                  rev={admin && conn !== null ? conn.rev : null} onSaved={() => { if (alive.current) setReread(n => n + 1) }} />
              </div>
            </DetailSection>
            {unread}
            {snap !== null && <Permissions connectionId={connection.id} name={name} state={connection.state} snap={snap} admin={admin} onRead={onRead} onReview={goConnect} />}
          </>,
        }} />
      {editing && conn !== null && <EditDetails name={conn.name} about={conn.about} draft={draft?.at === 'ready' ? draft.about : undefined} onSave={saveDetails} onCancel={stopEditing} />}
      {replacing && <ReplaceApp name={name} signedIn={listed && holdsCredential && lost === null} onCancel={() => setReplacing(false)} onSave={replaceApp} />}
      {confirm}
      {confirmingRemove && (() => {
        const words = removeWords(name, connection.path !== 'none' && holdsCredential)
        return (
          <Confirm label={`Remove ${name}`} title={`Remove ${name}?`} action="Remove" onCancel={() => setConfirmingRemove(false)} onConfirm={() => { void remove() }}>
            {words.text} {words.also}
          </Confirm>
        )
      })()}
    </>
  )
}
