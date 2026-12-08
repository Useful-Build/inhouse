// The page of a tool connected by address. Status sits by the name and the page
// says one thing at a time: one notice when a working tool lost its login, key or tools, and nothing at all when all is well.
// A Member reads the status. An Admin gets the controls the other tools have, a switch on each write tool (Off, Ask each
// time or On, decision 0033, saved through route 169 at the generation and revision the page read) and a way into the
// connect ladder, where every credential step is done, and the trust switch (route 164) the egress guard's refusals point
// to. Words are ours, from the hub's state word.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { agent, now } from '../../../agent'
import type { ConnectionDetail, ConnectionToolsAnswer, ToolDetail } from '../../../agent/types'
import { fmtDayWord, fmtTime } from '../../../lib/format'
import { display } from '../../../state/display'
import { useUi } from '../../../state/store'
import { Button, DetailList, EmptyState, Icon, Page, PageHeader, SectionHeader, Segmented } from '../../../ui'
import { Confirm, TAP } from '../../../ui/fields'
import { hostOf, shortAddress, signInHost } from '../connect/flow'
import { LONG_LABEL } from '../long-label'
import { AbilityList } from './AbilityList'
import type { AbilityItem } from './AbilityList'
import { MembersApprove } from './MembersApprove'
import { ToolMark } from './ToolMark'
import { TrustData } from './TrustData'
import { LIBRARY_NOTE, SWITCH_OPTIONS, abilityRows, isConnected, isReview, lostOf, needsAttention, noticeOf, settingUp, statusOf, switchToast, whoIs } from './view'
import type { AbilityRow, SwitchMode } from './view'

const CARD = 'rounded-2xl border border-border bg-card'
const DESC = 'text-sm text-pretty text-muted-foreground'
const LABEL = 'mt-7 mb-2.5'
/** The rows shown before "Show all": a tool can list up to 200, and the page stays calm. */
const FIRST_ROWS = 6

type Connection = NonNullable<ToolDetail['connection']>


export function McpToolPage({ toolKey, detail, connection }: { toolKey: string; detail: ToolDetail; connection: Connection }) {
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
  const [readSnap, setSnap] = useState<{ id: string; snap: ConnectionToolsAnswer } | null>(null)
  const conn = readConn !== null && readConn.id === connection.id ? readConn : null
  const snap = readSnap !== null && readSnap.id === connection.id ? readSnap.snap : null
  const [toolsFailed, setToolsFailed] = useState(false)
  const [all, setAll] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // A tool about to be switched On (it then runs without a card, so the Admin says so once), and the tool being saved.
  const [turningOn, setTurningOn] = useState<AbilityRow | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  // Bumped to read the connection again after a trust save, so the row and the next revision are the hub's.
  const [reread, setReread] = useState(0)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  // The connection's addresses (to name the login page's host and where a key goes) and what the agent can do. An Admin
  // reads them (routes 162 and 168); a Member's page has the status alone. Read again whenever the hub's word changes.
  const reads = who !== 'member'
  const listed = isConnected(connection.state)
  // Signed in (or the key saved) from the review on: the state, not the tool list, says so, as the setup card does.
  const holdsCredential = listed || isReview(connection.state)
  useEffect(() => {
    if (!reads) return
    let current = true
    agent.connections.read(connection.id).then(c => { if (current && alive.current) setConn(c.id === connection.id ? c : null) }, () => { if (current && alive.current) setConn(null) })
    if (listed) {
      agent.connections.tools(connection.id).then(t => { if (current && alive.current) { setSnap({ id: connection.id, snap: t }); setToolsFailed(false) } }, () => { if (current && alive.current) { setSnap(null); setToolsFailed(true) } })
    }
    return () => { current = false }
  }, [reads, listed, connection.id, connection.state, connection.changed, reread])

  const status = statusOf(who, connection, paused)
  const attention = needsAttention(connection)
  const notice = noticeOf(who, connection, name)
  const setup = settingUp(who, connection, name)
  const loginHost = conn?.destinations != null ? signInHost(conn.destinations) : null
  const lost = lostOf(connection.state)
  const live = connection.state === 'live'

  const onPause = () => {
    // The toast once the switch is saved; a refusal has the agent's own notice instead.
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

  /**
   * Saves one tool's switch at the definition, generation and revision the page read; the rest stay as they are. Read
   * again either way, so the row shows the hub's word: a stale read (someone changed it meanwhile) shows what holds now.
   */
  async function setMode(r: AbilityRow, mode: SwitchMode): Promise<void> {
    setTurningOn(null)
    const tool = snap?.tools.find(t => t.name === r.name)
    if (snap === null || tool === undefined) return
    setSaving(r.name)
    let saved = true
    try {
      await agent.connections.confirmTools(connection.id, { generation: snap.generation, ifRev: snap.rev, tools: [{ name: tool.name, defHash: tool.defHash, mode }] })
    } catch { saved = false }
    try {
      const t = await agent.connections.tools(connection.id)
      if (alive.current) setSnap({ id: connection.id, snap: t })
    } catch { /* the row keeps what was read; the next open reads it again */ }
    if (!alive.current) return
    setSaving(null)
    if (saved) showToast(switchToast(r.title, mode))
    else showToast(`That change to ${r.title} didn't save. The page shows how it's set now.`, { icon: 'info', ms: 8000 })
  }
  const pick = (r: AbilityRow, mode: SwitchMode) => { if (mode === 'write') setTurningOn(r); else void setMode(r, mode) }

  const rows = listed && snap !== null ? abilityRows(snap.tools, connection.state) : []
  const shown = all ? rows : rows.slice(0, FIRST_ROWS)
  const goConnect = () => go('connect', { connectKey: slug })

  /** A row of the tool's list as the shared list draws it: while the hub's word says the tool is lost, its line says so and no badge shows;
   *  an Admin's row with a switch has the switch in place of the badge. */
  const abilityItem = (r: AbilityRow): AbilityItem => {
    const switched = who === 'admin' && r.mode !== null
    return {
      key: r.name, icon: r.icon, title: r.title, text: r.held ?? r.text,
      tone: r.tag === 'On' && r.held === null ? 'on' : 'muted',
      badge: r.held === null && !switched ? { label: r.tag, check: r.tag === 'On' } : null,
      mode: r.mode ?? undefined,
      note: r.destructive ? <p data-destructive className="mt-0.5 text-sm text-warning-text">This tool can delete things.</p> : undefined,
      trailing: switched && r.mode !== null
        ? <Segmented<SwitchMode> value={r.mode} options={SWITCH_OPTIONS} label={`When your Inhouse agent uses ${r.title}`} onChange={m => pick(r, m)}
          className={cn('flex-none', saving === r.name && 'pointer-events-none opacity-60')} />
        : undefined,
    }
  }
  const tag = <Badge variant={attention ? 'warning' : 'status'} size="md" data-tool-status>{status}</Badge>
  const checkedAt = snap?.list ?? conn?.list ?? null
  const info: [string, ReactNode][] = []
  if (reads && conn !== null) {
    if (connection.path === 'signin') info.push(['Sign-in', lost === 'login' ? 'Ended' : loginHost !== null && holdsCredential ? `Signed in at ${loginHost}` : 'Not signed in yet'])
    if (connection.path === 'key') info.push(['API key', lost === 'key' ? `Refused by ${name}. It can't be viewed.` : holdsCredential ? "Saved. It can't be viewed." : 'Not added yet'])
    if (connection.path === 'none') info.push(['Sign-in', 'None needed'])
    if (conn.destinations !== null) info.push([connection.path === 'key' ? 'Only sent to' : 'Address', <span key="a" className="font-mono">{connection.path === 'key' ? hostOf(conn.destinations.mcp) : shortAddress(conn.destinations.mcp)}</span>])
    info.push(['Who uses it', connection.personal === true ? `Only you. ${LIBRARY_NOTE}` : 'Everyone'])
    if (checkedAt !== null) info.push(['Tools checked', `${fmtDayWord(checkedAt.fetchedAt, openedAt, display())} at ${fmtTime(checkedAt.fetchedAt, display())}`])
  }
  const controls = who === 'admin' && (listed || isReview(connection.state))

  return (
    <Page className="pt-4.5" data-mcp-tool={toolKey}>
      <Button variant="quiet" onClick={() => go('apps')} className="gap-1">
        <Icon name="arrow_back" size={17} />Tools
      </Button>
      <PageHeader className="mt-4" title={name} description={detail.desc !== '' ? detail.desc : undefined}
        leading={<ToolMark name={name} size="xl" className="shadow-card" />}
        tag={tag}
        actions={live && !paused ? (
          <Button variant="outline" size="lg" className={LONG_LABEL} onClick={() => newChat(`In ${name}, `)}>
            <Icon name="chat_bubble" size={17} />Ask about {name}
          </Button>
        ) : undefined} />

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
          {notice.ask === 'admin' && notice.action !== null && <div className="mt-3.5"><Button size="lg" onClick={goConnect}>{notice.action}</Button></div>}
        </section>
      )}

      {notice === null && setup !== null && (
        <section data-tool-setup className={cn(CARD, 'mt-6 px-5.5 py-5')} aria-label="Being connected">
          <h2 className="text-md font-strong text-pretty">{setup.title}</h2>
          <p className="mt-0.5 text-sm text-pretty text-foreground-2">{setup.text}</p>
          {who === 'admin' && <div className="mt-3.5"><Button size="lg" onClick={goConnect}>{isReview(connection.state) ? 'Review the tools' : 'Continue connecting'}</Button></div>}
        </section>
      )}

      {paused && listed && <EmptyState className="mt-6">Access is paused. Resume it and you can ask about {name} again.</EmptyState>}

      {reads && listed && (
        <>
          <SectionHeader title={`What your Inhouse agent can do with ${name}`} className={LABEL} />
          {snap === null && !toolsFailed && <p role="status" className={cn(DESC, 'mt-1')}>Reading its tools.</p>}
          {toolsFailed && <p role="status" className={cn(DESC, 'mt-1')}>{"We couldn't read its tools just now. Reload to try again."}</p>}
          {snap !== null && rows.length === 0 && <p className={cn(DESC, 'mt-1')}>{name} offers no tools we can list.</p>}
          {rows.length > 0 && <AbilityList items={shown.map(abilityItem)} />}
          {rows.length > FIRST_ROWS && <Button className="mt-2" variant="ghost" size="lg" aria-expanded={all} onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</Button>}
        </>
      )}

      {/* Who approves this tool's changes; the switch for whoever may change brand settings, words for a Member. */}
      {listed && <MembersApprove connectionId={connection.id} name={name} mayChange={me?.can.editBrandSettings === true} className={LABEL} />}

      {listed && <TrustData connectionId={connection.id} name={name} trusted={conn?.trusted ?? connection.trusted}
        rev={who === 'admin' && conn !== null ? conn.rev : null} onSaved={() => { if (alive.current) setReread(n => n + 1) }} className={LABEL} />}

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
      {turningOn !== null && (
        <Confirm label={`Turn on ${turningOn.title}`} title={`Turn on ${turningOn.title}?`} action="Turn on" onCancel={() => setTurningOn(null)} onConfirm={() => { void setMode(turningOn, 'write') }}>
          Your Inhouse agent uses it in {name} without asking first. Each use waits 10 seconds so it can be undone, and
          after 10 uses in one reply, or 100 in a day, it asks again.
        </Confirm>
      )}
      {confirming && (
        <Confirm label={`Disconnect ${name}`} title={`Disconnect ${name}?`} action="Disconnect" onCancel={() => setConfirming(false)} onConfirm={() => { void disconnect() }}>
          Your Inhouse agent stops reading {name} and its access is removed. You can connect it again any time.
        </Confirm>
      )}
    </Page>
  )
}
