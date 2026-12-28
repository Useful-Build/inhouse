// Tools list and the single tool page.
import { cn } from '@/lib/utils'
import { agent } from '../agent'
import { keepUnitsTogether } from '../agent/clock'
import { loginExpiredAt, stageLocked, todayListsRead, toolAccess, toolDetail, toolView } from '../state/derive'
import type { ToastTier } from '../state/store'
import { useCtx, useUi } from '../state/store'
import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { SlackTeammate } from '../agent/types'
import { LOGIN_BY_US } from '../../shared/support-contact'
import { SLACK_NOT_SET_UP } from '../../shared/contract/error-codes'
import { intent } from '../lib/intent'
import { useResetOnRestore } from '../lib/use-reset-on-restore'
import { preloadPage } from '../shell/page-chunks'
import { rememberTrigger } from '../ui/dialogs'
import { SLACK_KEY, toolRoute } from '../shell/tool-route'
import { display } from '../state/display'
import { setupOpen, setupSteps, stepsLeft, stepsLeftText } from '../state/today'
import { setSetupHidden, useClearDoneSetup, useSetupHidden } from '../state/setup-hidden'
import { Badge } from '@/components/ui/badge'
import { Button, DetailList, EmptyState, Icon, LogoTile, Page, PageHeader, PageTabs, SectionHeader, Segmented, StageTag, TabPanel } from '../ui'
import { PluginsHeader } from './view-header'
import { Count, InUse, NothingHere, PluginCard, PluginSection, SEARCH } from './plugin-card'
import { CardStatus, McpRow } from './tools/page/McpRow'
import { McpToolPage } from './tools/page/McpToolPage'
import { connectTool } from './tools/reconnect'
import { adminNames } from '../lib/admins'
import { BusyLabel } from './tools/page/BusyLabel'
import { ShopifyPermissions } from './tools/page/ShopifyPermissions'
import { isReview, pausedText, removedText, TOOL_TABS, whoIs } from './tools/page/view'
import type { ToolTab } from './tools/page/view'
import { CHANNEL_LINE, needsYou, toolsList } from './tools/list'
import type { NeedsRow } from './tools/list'
import { NeedsCard, NotConnectedRow } from './tools/NotConnectedRow'
import { CheckForUpdates, UpdatesPanel } from './tools/UpdatesPanel'
import { lineOf } from './tools/update-words'
import { checkable, useUpdates } from './tools/updates'
import { SlackPage } from './tools/slack/SlackPage'
import { useSlack } from './tools/slack/use-slack'
import { listedCatalog } from '../../shared/catalog'
import { Confirm, SearchBox, TAP } from '../ui/fields'
import { LoadError } from '../ui/retry'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'

const NAME = 'text-md font-strong'
const DESC = 'text-sm text-pretty text-muted-foreground'
const LABEL = 'mt-7 mb-2.5'
const CARD = 'rounded-2xl border border-border bg-card'

/**
 * Who may change a tool here: an Admin connects, pauses and disconnects (`me().can.editTechnical` is the server's answer for
 * that row); a Member reads the page. The demo follows `me().can` too: its sample Admin has the controls, and its "View as"
 * Member has none, as in the product.
 */
function useToolControls() {
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  return { manage: !!me?.can.editTechnical }
}

const VIEWS = ['all', 'connected'] as const
type View = (typeof VIEWS)[number]

export function Tools() {
  const ctx = useCtx()
  const { data } = ctx
  const { tools } = data
  const openTool = useUi(s => s.openTool)
  const showToast = useUi(s => s.showToast)
  const go = useUi(s => s.go)
  const phone = useUi(s => s.phone)
  const tap = phone ? TAP : undefined
  const [query, setQuery] = useState('')
  const [view, setView] = useState<View>('all')
  const needle = query.trim().toLowerCase()
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const who = whoIs(me?.can)
  // An Admin connects a tool by its address (a dialog over this page), in the demo too (it skips the sign-in). A Member never sees the button.
  const { manage } = useToolControls()
  const { slack } = useSlack()
  const gate = gateOf(data, 'tools')
  // Each card's state and line come from the agent's data (toolView), so the list and the tool page agree (M17).
  const viewOf = (k: string) => toolView(ctx, k)
  const signsInBuiltIns = agent.signsInBuiltIns()
  const listOf = (hit: (name: string, desc: string) => boolean) => toolsList({
    who, byAddress: manage, tools, slack, hit, listed: listedCatalog(), read: data.resources.tools.status === 'ready', locked: need => stageLocked(ctx, need),
    view: viewOf, signsInBuiltIns,
    failedAt: k => { const at = tools.details[k]?.loginFailedAt; return at === undefined ? null : loginExpiredAt(at, display()) },
  })
  // The switch counts the whole list, whatever the search holds.
  const whole = listOf(() => true)
  const found = needle ? listOf((name, desc) => `${name} ${desc}`.toLowerCase().includes(needle)) : whole
  const all = needsYou(found, { who, details: tools.details, admins: adminNames(data.people.members), view: viewOf, signsInBuiltIns })
  const needs = view === 'all' ? all.needs : all.needs.filter(r => r.connected)
  const notConnected = view === 'all' ? all.notConnected : []
  // The connections by address couldn't be read, so nothing may be counted or called missing: the load error speaks for them.
  const unreadable = tools.connectionsUnreadable === true
  const nothing = !unreadable && needs.length + all.connected.length + notConnected.length === 0
  // The Connected view hides what the search did find.
  const elsewhere = all.needs.length + all.notConnected.length > 0
  const run = useUpdates()
  const canCheck = manage && gate.state === 'ready' && checkable(tools.details).ids.length > 0
  const shownRun = manage && gate.state === 'ready' ? run : null
  const foundIn = (k: string) => { const o = shownRun?.outcomes[k]; return o && shownRun.ids.includes(k) ? lineOf(o) : null }

  const [connecting, setConnecting] = useState<string | null>(null)
  useResetOnRestore(() => setConnecting(null))
  const say = (text: string, tier: ToastTier) => { showToast(text, { icon: 'info', tier }) }
  const connect = async (k: string, label: 'Connect' | 'Reconnect') => { setConnecting(k); if (!(await connectTool(k, label, say))) setConnecting(null) }
  const [retrying, setRetrying] = useState(false)
  const retryTools = () => { setRetrying(true); void agent.retry('tools').finally(() => setRetrying(false)) }
  const [removing, setRemoving] = useState<Pick<NeedsRow, 'key' | 'name'> | null>(null)
  // The card being removed: it says so, and no card's button can be pressed until the remove settles.
  const [busy, setBusy] = useState<string | null>(null)
  const remove = async (r: Pick<NeedsRow, 'key' | 'name'>) => {
    setRemoving(null)
    // Only a sign-in that reached the review holds a login to revoke at the tool.
    const c = tools.details[r.key]?.connection
    const signedIn = c !== undefined && isReview(c.state) && c.path === 'signin'
    setBusy(r.key)
    try {
      const { revoked } = await agent.connections.remove(r.key)
      showToast(removedText(r.name, revoked || !signedIn), revoked || !signedIn ? undefined : { icon: 'info', tier: 'stays' })
    } catch { /* told by the agent's notice: every code tells one */ } finally { setBusy(null) }
  }
  const openConnect = (connectKey: string, connectEntry = '') => {
    // The loading dialog can take focus before the real dialog claims its trigger.
    rememberTrigger()
    go('connect', { connectKey, connectEntry })
  }
  const act = (r: { key: string; action: NeedsRow['action'] }) => {
    const does = r.action?.does
    if (does === 'resume') openConnect(r.key.slice('mcp:'.length))
    else if (does === 'permissions') go('app', { appKey: r.key, toolTab: 'permissions' })
    else if (does === 'catalog') openConnect('', r.key)
    else if (does === 'signin') void connect(r.key, 'Connect')
    else if (does === 'reconnect') void connect(r.key, 'Reconnect')
  }
  const detailOf = (k: string) => Object.hasOwn(tools.details, k) ? tools.details[k] : undefined
  const cardOf = (key: string) => {
    const detail = detailOf(key)
    return { detail, onOpen: detail && (() => openTool(key)), busy: busy !== null || connecting !== null, mine: busy === key || connecting === key, tap }
  }
  const addByAddress = manage && (
    <Button variant="outline" size="lg" {...intent(() => preloadPage('connect'))} onClick={() => openConnect('')}>
      <Icon name="link" size={16} />Add by address
    </Button>
  )
  const count = (n: number) => gate.state === 'ready' && !unreadable && <Count n={n} />
  const sectionCount = (n: number) => unreadable ? undefined : n
  const seeAll = <Button variant="outline" size="lg" onClick={() => setView('all')}>See all connectors</Button>

  return (
    <Page>
      <PluginsHeader view="apps" actions={<>
        <SearchBox value={query} onChange={setQuery} placeholder="Search connectors" label="Search connectors" className={SEARCH} />
        {addByAddress}
      </>} />
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2.5">
        <Segmented label="Show connectors" value={view} onChange={setView} options={[
          ['all', <>All{count(whole.connected.length + whole.notConnected.length)}</>],
          ['connected', <>Connected{count(whole.connected.length)}</>],
        ]} />
        {canCheck && <CheckForUpdates run={shownRun} />}
      </div>
      {manage && <UpdatesPanel run={shownRun} details={tools.details} />}
      <ShowSetup />
      {unreadable && (
        <div data-connections-unreadable className="mt-4.5"><LoadError what="your custom tools" onRetry={retryTools} busy={retrying} /></div>
      )}

      {/* Until the tools read answers, which tools are connected isn't known: cards wait, and a failed read offers Retry. */}
      <ListGate {...gate} what="your tools" rows={6}>
        {nothing && (needle && elsewhere
          ? <NothingHere title={`Nothing connected matches "${query.trim()}"`} text="A connector that isn't connected yet does.">{seeAll}</NothingHere>
          : needle
          ? <NothingHere title={`Nothing matches "${query.trim()}"`} text={manage ? 'If the tool has an MCP address, you can add it yourself.' : 'Try another name.'}>{addByAddress}</NothingHere>
          : <NothingHere title="Nothing connected here yet" text={manage ? 'Connect one and Inhouse can start reading it.' : 'An admin connects the tools your team uses.'}>
              {view === 'connected' && whole.notConnected.length > 0 && seeAll}
            </NothingHere>)}
        {needs.length > 0 && (
          <PluginSection title={who === 'admin' ? 'Needs you' : 'Need an admin'} count={sectionCount(needs.length)}>
            {needs.map(r => (
              <NeedsCard key={r.key} row={r} {...cardOf(r.key)} onAction={() => act(r)} onRemove={() => setRemoving(r)} checking={shownRun?.busy.has(r.key) === true} />
            ))}
          </PluginSection>
        )}
        {all.connected.length > 0 && (
          <PluginSection title="Connected" count={sectionCount(all.connected.length)}>
            {all.connected.map(c => {
              const open = () => openTool(c.key)
              if (c.kind === 'mcp') return <McpRow key={c.key} detail={tools.details[c.key]!} connection={tools.details[c.key]!.connection!} who={who} onOpen={open} checking={shownRun?.busy.has(c.key) === true} found={foundIn(c.key)} />
              if (c.kind === 'channel') return <ChannelRow key={c.key} name={c.name} slack={c.key === SLACK_KEY ? slack : null} onOpen={open} />
              const d = toolDetail(data, c.key)
              return (
                <PluginCard key={c.key} cardHooks={{ 'data-tool-row': true }} tile={<LogoTile k={c.key} />} name={d.name} line={d.desc} onOpen={open}
                  status={c.working ? <InUse /> : <CardStatus>{d.paused === true ? 'Access paused' : viewOf(c.key).listLine}</CardStatus>} />
              )
            })}
          </PluginSection>
        )}
        {notConnected.length > 0 && (
          <PluginSection title="Not connected" count={sectionCount(notConnected.length)}>
            {notConnected.map(r => <NotConnectedRow key={r.key} row={r} line={r.desc} {...cardOf(r.key)} onAction={() => act(r)} />)}
          </PluginSection>
        )}
      </ListGate>
      {removing !== null && (
        <Confirm label={`Remove ${removing.name}`} title={`Remove ${removing.name}?`} action="Remove" onCancel={() => setRemoving(null)} onConfirm={() => { void remove(removing) }}>
          It wasn't finished, so your Inhouse agent never used it. Removing it deletes the setup. You can connect it again any time.
        </Confirm>
      )}

    </Page>
  )
}

/**
 * Slack's card, listed with the tools: how Inhouse in Slack stands when it's set up, else that the team gets notices there.
 */
function ChannelRow({ name, slack, onOpen }: { name: string; slack: SlackTeammate | null; onOpen: () => void }) {
  const set = slack !== null && slack.state !== SLACK_NOT_SET_UP ? slack : null
  const wrong = set === null ? null : set.state === 'off' ? 'Off' : set.working ? null : 'Not working'
  return (
    <PluginCard cardHooks={{ 'data-channel-row': true }} tile={<LogoTile k={SLACK_KEY} />} name={name} onOpen={onOpen}
      line={set === null ? CHANNEL_LINE : 'Tag @Inhouse in a channel or message it directly'}
      status={wrong === null ? <InUse /> : <CardStatus warn={wrong !== 'Off'}>{wrong}</CardStatus>} />
  )
}

/** The way back to Today's checklist once someone hid it, while setup still has steps to do. */
function ShowSetup() {
  const ctx = useCtx()
  const go = useUi(s => s.go)
  const me = ctx.data.meta.currentUser.id
  const hidden = useSetupHidden(me)
  const admin = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.invite === true)
  const steps = setupSteps(ctx, { admin })
  // Until Today's lists are read (or when one failed), whether setup is open isn't known: no way back, and nothing cleared.
  const read = todayListsRead(ctx.data)
  useClearDoneSetup(me, read && hidden && !setupOpen(steps))
  if (!read || !hidden || !setupOpen(steps)) return null
  return (
    <div data-show-setup className="mt-4.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-muted py-2.5 pr-2.5 pl-4 text-sm text-foreground-2">
      <span className="min-w-0 flex-1">Setup is hidden on Today · {stepsLeftText(stepsLeft(steps))}</span>
      <Button variant="outline" onClick={() => { setSetupHidden(me, false); go('today') }}>Show setup</Button>
    </div>
  )
}

export function ToolPage() {
  const key = useUi(s => s.appKey)
  const { data } = useCtx()
  const { channels, details } = data.tools
  const { manage } = useToolControls()
  // A link to a tool that arrives before the tools have been read (the sign-in's return) waits for them, not for a redirect.
  const route = toolRoute(data.tools, key, data.resources.tools.status)
  if (route === 'wait') return <ToolsLoading />
  if (route === 'failed') return <ToolsFailed />
  // A tool connected by address has its own page (the hub's word, by the viewer's role).
  const found = Object.hasOwn(details, key) ? details[key] : undefined
  if (found?.connection !== undefined) return <McpToolPage key={key} toolKey={key} detail={found} connection={found.connection} admins={adminNames(data.people.members)} />
  if (key === SLACK_KEY) {
    // The brand's own Slack connection, whose page is by its id; one only its maker uses isn't the team's.
    const own = Object.entries(details).find(([, d]) => d.connection?.logo === SLACK_KEY && d.connection.personal !== true)
    return <SlackPage channel={channels.find(c => c.key === key)} connection={own && { key: own[0], name: own[1].name }} manage={manage} />
  }
  return <ToolDetailPage />
}

function ToolsLoading() {
  return (
    <Page className="pt-4.5">
      <PluginsHeader view="apps" />
      <EmptyState className="mt-6" variant="inline">Loading your tools.</EmptyState>
    </Page>
  )
}

/** The tools couldn't be read: the link stays, and the page says so with a way to try again. */
function ToolsFailed() {
  const [again, setAgain] = useState(false)
  return (
    <Page className="pt-4.5">
      <PluginsHeader view="apps" />
      <EmptyState className="mt-6" variant="inline">We couldn't load your tools.</EmptyState>
      <Button className="mt-4" size="lg" disabled={again} onClick={() => { setAgain(true); void agent.retry('tools').finally(() => setAgain(false)) }}>Try again</Button>
    </Page>
  )
}

function ToolDetailPage() {
  const ctx = useCtx()
  const { agent: st, data } = ctx
  const key = useUi(s => s.appKey)
  const go = useUi(s => s.go)
  const ask = useUi(s => s.ask)
  const newChat = useUi(s => s.newChat)
  const showToast = useUi(s => s.showToast)
  const clearToast = useUi(s => s.clearToast)
  const tap = useUi(s => s.phone) ? TAP : undefined
  const A = toolDetail(data, key)
  const { manage } = useToolControls()
  const [tab, setTab] = useState<ToolTab>('overview')
  const [confirming, setConfirming] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  useResetOnRestore(() => setSigningIn(false))
  // Status, abilities, last read and suggested questions all follow the tool's state (M17).
  const view = toolView(ctx, key)
  const bad = view.state === 'disconnected'
  // A person's pause, even while the login is also broken: Pause access and Resume access follow it.
  const off = !!st.toolPaused[key]
  const pauseLabel = off ? 'Resume access' : 'Pause access'
  const connectLabel = bad ? 'Reconnect' : 'Connect'
  const noLogin = bad || view.state === 'off'
  const signsIn = agent.signsInBuiltIns()
  const reconnect = async () => {
    setSigningIn(true)
    if (!(await connectTool(key, connectLabel, (text, tier) => showToast(text, { icon: 'info', tier })))) setSigningIn(false)
  }
  // The pause or disconnect on its way: its button says so and neither can be pressed again until it settles.
  const [working, setWorking] = useState<'pause' | 'disconnect' | null>(null)
  useResetOnRestore(() => setWorking(null))
  const disconnect = async () => {
    setConfirming(false)
    setWorking('disconnect')
    try {
      const { revoked } = await agent.disconnectTool(key)
      showToast(revoked ? `${A.name} is disconnected.` : `${A.name} is disconnected, but its access wasn't removed on its side. Remove the app there too.`, revoked ? undefined : { icon: 'info', tier: 'stays' })
    } catch { /* told by the agent's notice: every code tells one */ } finally { setWorking(null) }
  }
  const onPause = () => {
    setWorking('pause')
    // The agent has already sent the person a notice if the save failed (every code tells one); this only keeps the
    // rejection from going unhandled. The toast once the switch is saved.
    agent.setToolPaused(key, !off).then(() => {
      if (off) { showToast(`Your Inhouse agent can read ${A.name} again.`); return }
      showToast(`Access paused. Your Inhouse agent has stopped reading ${A.name}.`, { undo: () => { agent.setToolPaused(key, false).catch(() => {}); clearToast() } })
    }, () => {}).finally(() => setWorking(null))
  }
  // An ability that is on keeps its tint; one the stage hasn't reached, or that can't run now (paused, off), is muted.
  const abilities = view.abilities.map(ab => ({ ...ab, on: !ab.locked && ab.tag === 'On',
    tone: ab.locked || ab.tag !== 'On' ? 'bg-fill text-muted-foreground' : ab.need === 0 ? 'bg-secondary text-foreground' : 'bg-brand-tint text-brand' }))
  const info: [string, ReactNode][] = [
    ['Connected', view.connectedRow],
    ['Access', toolAccess(ctx, key)],
    ...(view.lastRead === null ? [] : [['Last read', view.lastRead] satisfies [string, ReactNode]]),
    ['Where the data stays', `In your ${A.name} account. Your Inhouse agent reads what its jobs need.`],
    ['Website', <a key="site" href={`https://${A.site}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-3">{A.site} ↗</a>],
  ]

  const examples = (
    <>
      {/* Suggested questions only while the agent can read the tool. */}
      {view.examples.length > 0 && <div className="relative mt-6 overflow-hidden rounded-3xl bg-fill-hover p-7">
        <div aria-hidden="true" className="absolute inset-0 bg-dot-grid-tool bg-size-(--app-dot-grid-size) mask-(--app-tool-hero-mask)" />
        <div className="relative mx-auto flex max-w-160 flex-col gap-2.5">
          {view.examples.map(t => (
            <button key={t} type="button" data-tool-example onClick={() => { void ask(t) }} className="flex w-full items-center gap-3 rounded-2xl bg-card/90 py-3 pr-3 pl-4 text-left shadow-card transition-colors hover:bg-card">
              <span className="min-w-0 flex-1 text-md text-pretty">{keepUnitsTogether(t)}</span>
              <span className="flex size-8.5 flex-none items-center justify-center rounded-full bg-fill">
                <Icon name="arrow_forward" size={18} />
              </span>
            </button>
          ))}
        </div>
      </div>}
    </>
  )
  const abilityList = (
    <>
      <SectionHeader title={`What your Inhouse agent can do with ${A.name}`} className={LABEL} />
      <div className={`${CARD} px-5`}>
        {abilities.map((ab, i) => (
          <div key={ab.title} data-ability={ab.key} className={`flex items-center gap-3.5 py-4 ${i === 0 ? '' : 'border-t border-divider'}`}>
            <span className={`flex size-8.5 flex-none items-center justify-center rounded-lg ${ab.tone}`}>
              <Icon name={ab.icon} size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <div className={cn(NAME, ab.locked && 'text-foreground-3')}>{ab.title}</div>
              <div className={DESC}>{ab.text}</div>
            </div>
            {ab.locked ? <StageTag tag={ab.tag} size="lg" /> : (
              <Badge variant="outline" size="lg" className="gap-1">
                {ab.on && <Icon name="check" size={13} />}{ab.tag}
              </Badge>
            )}
          </div>
        ))}
      </div>
    </>
  )
  const connection = (
    <>
      <SectionHeader title="Connection" className={LABEL} />
      <div className={`${CARD} flex flex-wrap items-center gap-3.5 px-5 py-4.5`}>
        <LogoTile k={key} />
        <div className="min-w-0 grow basis-55">
          <div className={NAME}>{A.conn}</div>
          <div className={DESC}>The login stays in your account. Remove access any time and your Inhouse agent stops.</div>
        </div>
        {manage && (
          <div className="flex flex-wrap gap-2">
            {noLogin && signsIn && <Button size="lg" className={tap} disabled={signingIn} onClick={() => { void reconnect() }}>{connectLabel}</Button>}
            {(view.state === 'connected' || view.state === 'paused' || bad) && (
              <Button variant="secondary" size="lg" className={tap} disabled={working !== null} onClick={onPause}><BusyLabel busy={working === 'pause'} idle={pauseLabel} doing={off ? 'Resuming' : 'Pausing'} /></Button>
            )}
            {A.canDisconnect && <Button variant="outline" size="lg" className={tap} disabled={working !== null} onClick={() => setConfirming(true)}><BusyLabel busy={working === 'disconnect'} idle="Disconnect" doing="Disconnecting" /></Button>}
          </div>
        )}
        {noLogin && manage && !signsIn && <div className={`basis-full ${DESC}`}>{LOGIN_BY_US}</div>}
        {bad && manage && signsIn && A.canDisconnect && <div className={`basis-full ${DESC}`}>If Reconnect doesn't work, disconnect it, then connect again.</div>}
        {A.revokeFailed && <div className="basis-full text-sm text-pretty text-warning-text">{`${A.name}'s access wasn't removed on its side when it was last disconnected. Remove the app there too.`}</div>}
      </div>
      <SectionHeader title="Details" className={LABEL} />
      <DetailList variant="relaxed" items={info} className={`${CARD} px-5 py-2.5 text-base`} />
    </>
  )

  return (
    <Page className="pt-4.5">
      <Button variant="quiet" onClick={() => go('apps')} className="gap-1">
        <Icon name="arrow_back" size={17} />Tools
      </Button>
      <PageHeader className="mt-4" title={A.name} description={A.desc}
        leading={<LogoTile k={key} size="xl" className="shadow-card" />}
        tag={<Badge variant="status" size="md">{view.statusText}</Badge>}
        actions={(
          <Button variant="outline" size="lg" onClick={() => newChat(`In ${A.name}, `)}>
            <Icon name="chat_bubble" size={17} />Ask about {A.name}
          </Button>
        )} />

      {view.state === 'paused' && <EmptyState className="mt-6">{pausedText(manage ? 'admin' : 'member', A.name)}</EmptyState>}

      {key === 'shopify' ? (
        // The built-in tool set: the same two tabs as a tool connected by address (McpToolPage).
        <PageTabs value={tab} onChange={setTab} tabs={TOOL_TABS} label={A.name} className="mt-7">
          <TabPanel value="overview">{examples}{connection}</TabPanel>
          <TabPanel value="permissions"><ShopifyPermissions readTag={view.abilities.find(ab => ab.key === 'read')!.tag} /></TabPanel>
        </PageTabs>
      ) : <>{examples}{abilityList}{connection}</>}
      {confirming && (
        <Confirm label={`Disconnect ${A.name}`} title={`Disconnect ${A.name}?`} action="Disconnect" onCancel={() => setConfirming(false)} onConfirm={() => { void disconnect() }}>
          Your Inhouse agent stops reading {A.name} and its access is removed. You can connect it again any time.
        </Confirm>
      )}
    </Page>
  )
}
