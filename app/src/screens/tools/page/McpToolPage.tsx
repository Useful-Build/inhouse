// The page of a tool connected by address (Stage 1 M4-U2a; mockup set 2, screens 1A, 2 and 3A). Status sits by the name and the page
// says one thing at a time: the Admin's own step when a prepared tool waits for them, one notice when a working tool lost its
// login, key or tools, and nothing at all when all is well. A Member reads the status and sees no credential step. The Inhouse team
// gets the controls the other tools have and a way into the review (U1's ladder). Words are ours, from the hub's state word.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { agent, now } from '../../../agent'
import type { ConnectionDetail, ConnectionToolsAnswer, ToolDetail } from '../../../agent/types'
import { fmtDayWord, fmtTime } from '../../../lib/format'
import { display } from '../../../state/display'
import { useUi } from '../../../state/store'
import { Button, DetailList, EmptyState, Icon, Page, PageHeader, SectionHeader } from '../../../ui'
import { Confirm, TAP } from '../../../ui/fields'
import { forgetPending, rememberPending } from '../connect/pending'
import { leaveFor } from '../connect/leave'
import { hostOf, shortAddress, signInHost } from '../connect/flow'
import { needsClient, noticeOf as refusalOf } from '../connect/words'
import type { Where } from '../connect/words'
import { LONG_LABEL } from '../long-label'
import { MembersApprove } from './MembersApprove'
import { ToolMark } from './ToolMark'
import { YourStep } from './YourStep'
import { abilityRows, adminSteps, isConnected, isReview, lostOf, needsAttention, noticeOf, settingUp, statusOf, waitingFor, whoIs } from './view'
import type { Who } from './view'
import { canNow } from '../../../state/can'

const CARD = 'rounded-2xl border border-border bg-card'
const NAME = 'text-md font-strong'
const DESC = 'text-sm text-pretty text-muted-foreground'
const LABEL = 'mt-7 mb-2.5'
/** The rows shown before "Show all": a tool can list up to 200, and the page stays calm. */
const FIRST_ROWS = 6

type Connection = NonNullable<ToolDetail['connection']>
type Problem = { text: string; advice: string | null }

/** Back from the login page can restore this page as it was (the browser's back-forward cache): stop waiting then. */
function useStopOnRestore(stop: () => void) {
  useEffect(() => {
    const on = (e: PageTransitionEvent) => { if (e.persisted) stop() }
    window.addEventListener('pageshow', on)
    return () => window.removeEventListener('pageshow', on)
  })
}

/** A refusal as one plain line. An Admin can't register an app, so a login server that needs one is the team's to set up first. */
function problemOf(e: unknown, at: Where, who: Who): Problem {
  if (needsClient(e) && who !== 'team') return { text: 'This tool needs one more setup step from your Inhouse team first.', advice: null }
  const n = refusalOf(e, at)
  return { text: n.text, advice: n.advice }
}

export function McpToolPage({ toolKey, detail, connection }: { toolKey: string; detail: ToolDetail; connection: Connection }) {
  const go = useUi(s => s.go)
  const newChat = useUi(s => s.newChat)
  const showToast = useUi(s => s.showToast)
  const clearToast = useUi(s => s.clearToast)
  const phone = useUi(s => s.phone)
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const who = whoIs(me?.can, me?.role)
  const name = detail.name
  const paused = detail.paused === true
  const slug = connection.id.slice('mcp:'.length)
  const tap = phone ? TAP : undefined

  // The page's own clock for "today at": taken once when it opens, on the app's clock (the demo's own in the demo).
  const [openedAt] = useState(() => now())
  // What was read, with the connection it was read for: a page kept while the route moves to another tool (a bell link) must never show
  // or act on the first one's answers under the second one's name.
  const [readConn, setConn] = useState<ConnectionDetail | null>(null)
  const [readSnap, setSnap] = useState<{ id: string; snap: ConnectionToolsAnswer } | null>(null)
  const conn = readConn !== null && readConn.id === connection.id ? readConn : null
  const snap = readSnap !== null && readSnap.id === connection.id ? readSnap.snap : null
  const [toolsFailed, setToolsFailed] = useState(false)
  const [connFailed, setConnFailed] = useState(false)
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [confirming, setConfirming] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useStopOnRestore(() => setBusy(false))

  // The connection's addresses (to name the login page's host and where a key goes) and what the agent can do. An Admin or the team
  // reads them (routes 162 and 168); a Member's page has the status alone. Read again whenever the hub's word changes.
  const reads = who !== 'member'
  const listed = isConnected(connection.state)
  useEffect(() => {
    if (!reads) return
    let current = true
    agent.connections.read(connection.id).then(c => { if (current && alive.current) { setConn(c.id === connection.id ? c : null); setConnFailed(c.id !== connection.id) } }, () => { if (current && alive.current) { setConn(null); setConnFailed(true) } })
    if (listed) {
      agent.connections.tools(connection.id).then(t => { if (current && alive.current) { setSnap({ id: connection.id, snap: t }); setToolsFailed(false) } }, () => { if (current && alive.current) { setSnap(null); setToolsFailed(true) } })
    }
    return () => { current = false }
  }, [reads, listed, connection.id, connection.state, connection.changed])

  const status = statusOf(who, connection, paused)
  const attention = needsAttention(who, connection)
  const notice = noticeOf(who, connection, name)
  const stepKind = waitingFor(connection)
  const mine = adminSteps(who, connection)
  const setup = settingUp(who, connection, name)
  const loginHost = conn?.destinations != null ? signInHost(conn.destinations) : null
  const toolHost = conn?.destinations != null ? hostOf(conn.destinations.mcp) : null
  // The Admin's card is the first step (waiting) or the notice's own action (a tool that lost its login): one card either way.
  const lost = lostOf(connection.state)
  // A tool that lost its login or key: the notice's own words are the card's, so the Admin reads what stopped above the action.
  const again = (lost === 'login' || lost === 'key') && notice !== null ? { title: notice.title, text: notice.text } : null
  const showStep = mine && stepKind !== null
  const live = connection.state === 'live'

  async function signIn(): Promise<void> {
    if (conn === null || conn.destinations === null) return
    setBusy(true); setProblem(null)
    try {
      const s = await agent.connections.startSignIn(conn.id)
      if (!alive.current) return
      const named = signInHost(conn.destinations)
      let ok = false
      try { const u = new URL(s.authorizeUrl); ok = u.protocol === 'https:' && named !== null && u.host === s.host && s.host === named } catch { /* not an address */ }
      if (!ok) { if (alive.current) { setProblem({ text: "We couldn't start the sign-in. Try again.", advice: null }); setBusy(false) } return }
      rememberPending(conn.id)
      leaveFor(s.authorizeUrl)
      // On its way: stay still.
    } catch (e) {
      forgetPending()
      if (alive.current) { setProblem(problemOf(e, 'signin', who)); setBusy(false) }
    }
  }

  async function saveKey(key: string): Promise<void> {
    setBusy(true); setProblem(null)
    try {
      await agent.connections.giveCredential(connection.id, { kind: 'key', key })
      showToast('Key saved. Your Inhouse team reviews the tools next.')
      // The page's status follows the tools read: read it again, and the card gives way to what happens next.
      await agent.retry('tools')
    } catch (e) {
      if (alive.current) setProblem(problemOf(e, 'credential', who))
    } finally { if (alive.current) setBusy(false) }
  }

  const onPause = () => {
    // U-17: the toast once the switch is saved; a refusal has the agent's own notice instead.
    agent.setToolPaused(toolKey, !paused).then(() => {
      if (paused) { showToast(`Your Inhouse agent can read ${name} again`); return }
      showToast(`Access paused. Your Inhouse agent has stopped reading ${name}.`, { undo: () => { agent.setToolPaused(toolKey, false).catch(() => {}); clearToast() } })
    }, () => {})
  }
  async function disconnect(): Promise<void> {
    setConfirming(false)
    try {
      const { revoked } = await agent.disconnectTool(toolKey)
      showToast(revoked ? `${name} is disconnected.` : `${name} is disconnected, but its access wasn't removed on its side. Remove the app there too.`, revoked ? undefined : { icon: 'info', ms: 8000 })
    } catch { /* told by the agent's notice */ }
  }

  const rows = listed && snap !== null ? abilityRows(snap.tools, connection.state) : []
  const shown = all ? rows : rows.slice(0, FIRST_ROWS)
  const goTeam = () => go('connect', { connectKey: slug })

  const tag = <Badge variant={attention ? 'warning' : 'status'} size="md" data-tool-status>{status}</Badge>
  const checkedAt = snap?.list ?? conn?.list ?? null
  const info: [string, ReactNode][] = []
  if (reads && conn !== null) {
    if (connection.path === 'signin') info.push(['Sign-in', lost === 'login' ? 'Ended' : loginHost !== null && listed ? `Signed in at ${loginHost}` : 'Not signed in yet'])
    if (connection.path === 'key') info.push(['API key', lost === 'key' ? `Refused by ${name}. It can't be viewed.` : listed ? "Saved. It can't be viewed." : 'Not added yet'])
    if (connection.path === 'none') info.push(['Sign-in', 'None needed'])
    if (conn.destinations !== null) info.push([connection.path === 'key' ? 'Only sent to' : 'Address', <span key="a" className="font-mono">{connection.path === 'key' ? hostOf(conn.destinations.mcp) : shortAddress(conn.destinations.mcp)}</span>])
    if (checkedAt !== null) info.push(['Tools checked', `${fmtDayWord(checkedAt.fetchedAt, openedAt, display())} at ${fmtTime(checkedAt.fetchedAt, display())}`])
  }
  const controls = who === 'team' && (listed || isReview(connection.state))

  return (
    <Page className="pt-4.5" data-mcp-tool={toolKey}>
      <Button variant="quiet" onClick={() => go('apps')} className="gap-1">
        <Icon name="arrow_back" size={17} />Tools
      </Button>
      <PageHeader className="mt-4" title={name} description={detail.desc !== '' ? detail.desc : undefined}
        leading={<ToolMark name={name} size="xl" className="shadow-card" />}
        tag={tag}
        actions={live && !paused && canNow('chat') ? (
          <Button variant="outline" size="lg" className={LONG_LABEL} onClick={() => newChat(`In ${name}, `)}>
            <Icon name="chat_bubble" size={17} />Ask about {name}
          </Button>
        ) : undefined} />

      {showStep && stepKind !== null && (
        <YourStep key={connection.id} name={name} kind={stepKind} again={again} loginHost={loginHost} toolHost={toolHost} loading={conn === null} busy={busy}
          problem={problem ?? (connFailed ? { text: "We couldn't read this tool's address. Reload to try again.", advice: null } : null)} onSignIn={() => { void signIn() }} onSaveKey={k => { void saveKey(k) }} />
      )}

      {!showStep && notice !== null && (
        <section data-tool-notice className={cn(CARD, 'mt-6 px-5.5 py-5')} aria-label="What needs doing">
          <div className="flex items-start gap-3.5">
            <span className="flex size-8.5 flex-none items-center justify-center rounded-lg bg-warning-tint text-warning-text"><Icon name={notice.icon} size={18} /></span>
            <div className="min-w-0 flex-1">
              <h2 className="text-md font-strong text-pretty">{notice.title}</h2>
              <p className="mt-0.5 text-sm text-pretty text-foreground-2">{notice.text}</p>
              {notice.who !== null && <p className="mt-1 text-sm text-pretty text-muted-foreground">{notice.who}</p>}
            </div>
          </div>
          {notice.ask === 'team' && notice.action !== null && <div className="mt-3.5"><Button size="lg" onClick={goTeam}>{notice.action}</Button></div>}
        </section>
      )}

      {!showStep && notice === null && setup !== null && (
        <section data-tool-setup className={cn(CARD, 'mt-6 px-5.5 py-5')} aria-label="Being connected">
          <h2 className="text-md font-strong text-pretty">{setup.title}</h2>
          <p className="mt-0.5 text-sm text-pretty text-foreground-2">{setup.text}</p>
          {who === 'team' && <div className="mt-3.5"><Button size="lg" onClick={goTeam}>{isReview(connection.state) ? 'Review the tools' : 'Continue connecting'}</Button></div>}
        </section>
      )}

      {paused && listed && <EmptyState className="mt-6">Access is paused. Resume it and you can ask about {name} again.</EmptyState>}

      {reads && listed && (
        <>
          <SectionHeader title={`What your Inhouse agent can do with ${name}`} className={LABEL} />
          {snap === null && !toolsFailed && <p role="status" className={cn(DESC, 'mt-1')}>Reading its tools.</p>}
          {toolsFailed && <p role="status" className={cn(DESC, 'mt-1')}>{"We couldn't read its tools just now. Reload to try again."}</p>}
          {snap !== null && rows.length === 0 && <p className={cn(DESC, 'mt-1')}>{name} offers no tools we can list.</p>}
          {rows.length > 0 && (
            <div className={cn(CARD, 'px-5')}>
              {shown.map((r, i) => (
                <div key={r.name} data-ability={r.name} className={cn('flex items-center gap-3.5 py-4', i > 0 && 'border-t border-divider')}>
                  <span className={cn('flex size-8.5 flex-none items-center justify-center rounded-lg', r.tag === 'On' && r.held === null ? 'bg-secondary text-foreground' : 'bg-fill text-muted-foreground')}>
                    <Icon name={r.icon} size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className={cn(NAME, 'wrap-anywhere')}>{r.title}</div>
                    <div className={cn(DESC, 'line-clamp-2 wrap-anywhere')}>{r.held ?? r.text}</div>
                  </div>
                  {r.held === null && <Badge variant="outline" size="lg" className="gap-1">{r.tag === 'On' && <Icon name="check" size={13} />}{r.tag}</Badge>}
                </div>
              ))}
            </div>
          )}
          {rows.length > FIRST_ROWS && <Button className="mt-2" variant="ghost" size="lg" aria-expanded={all} onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</Button>}
        </>
      )}

      {/* Stage 2 S-40: who approves this tool's changes; the switch for whoever may change brand settings, words for a Member. */}
      {listed && <MembersApprove connectionId={connection.id} name={name} mayChange={me?.can.editBrandSettings === true} className={LABEL} />}

      {(info.length > 0 || controls) && (
        <>
          <SectionHeader title="Connection" className={LABEL} />
          <div className={cn(CARD, 'px-5 py-2.5')}>
            {info.length > 0 && <DetailList variant="relaxed" items={info} className="text-base" />}
            {controls && (
              <div className="flex flex-wrap gap-2 py-3">
                {listed && <Button variant="secondary" size="lg" className={tap} onClick={onPause}>{paused ? 'Resume access' : 'Pause access'}</Button>}
                {connection.path !== 'none' && <Button variant="outline" size="lg" className={tap} onClick={() => setConfirming(true)}>Disconnect</Button>}
              </div>
            )}
          </div>
        </>
      )}
      {confirming && (
        <Confirm label={`Disconnect ${name}`} title={`Disconnect ${name}?`} action="Disconnect" onCancel={() => setConfirming(false)} onConfirm={() => { void disconnect() }}>
          Your Inhouse agent stops reading {name} and its access is removed. You can connect it again any time.
        </Confirm>
      )}
    </Page>
  )
}
