// Tools list and the single tool page.
import { agent } from '../agent'
import { loginExpiredAt, stageLocked, todayListsRead, toolDetail, toolView } from '../state/derive'
import type { ToastTier } from '../state/store'
import { useCtx, useUi } from '../state/store'
import { useState, useSyncExternalStore } from 'react'
import type { SlackTeammate } from '../agent/types'
import { SLACK_NOT_SET_UP } from '../../shared/contract/error-codes'
import { intent } from '../lib/intent'
import { useResetOnRestore } from '../lib/use-reset-on-restore'
import { preloadPage } from '../shell/page-chunks'
import { rememberTrigger } from '../ui/dialogs'
import { SLACK_KEY, toolRoute } from '../shell/tool-route'
import { display } from '../state/display'
import { setupOpen, setupSteps, stepsLeft, stepsLeftText } from '../state/today'
import { setSetupHidden, useClearDoneSetup, useSetupHidden } from '../state/setup-hidden'
import { Button, EmptyState, Icon, LogoTile, PluginPage, Segmented } from '../ui'
import { PluginsHeader } from './view-header'
import { Count, InUse, NothingHere, PluginCard, PluginSection, SEARCH } from './plugin-card'
import { CardStatus, McpRow } from './tools/page/McpRow'
import { McpToolPage } from './tools/page/McpToolPage'
import { connectTool } from './tools/reconnect'
import { adminNames } from '../lib/admins'
import { BuiltInPage } from './tools/page/BuiltInPage'
import { skillsUsing } from './tools/page/skills-using'
import { isReview, removedText, whoIs } from './tools/page/view'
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
    <PluginPage>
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

    </PluginPage>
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
  const ctx = useCtx()
  const { data } = ctx
  const { channels, details } = data.tools
  const { manage } = useToolControls()
  // A link to a tool that arrives before the tools have been read (the sign-in's return) waits for them, not for a redirect.
  const route = toolRoute(data.tools, key, data.resources.tools.status)
  if (route === 'wait') return <ToolsLoading />
  if (route === 'failed') return <ToolsFailed />
  // A tool connected by address has its own page (the hub's word, by the viewer's role).
  const found = Object.hasOwn(details, key) ? details[key] : undefined
  if (found?.connection !== undefined) return <McpToolPage key={key} toolKey={key} detail={found} connection={found.connection} admins={adminNames(data.people.members)} skills={skillsUsing(ctx, key)} />
  if (key === SLACK_KEY) {
    // The brand's own Slack connection, whose page is by its id; one only its maker uses isn't the team's.
    const own = Object.entries(details).find(([, d]) => d.connection?.logo === SLACK_KEY && d.connection.personal !== true)
    return <SlackPage channel={channels.find(c => c.key === key)} connection={own && { key: own[0], name: own[1].name }} manage={manage} />
  }
  return <BuiltInPage key={key} toolKey={key} manage={manage} admins={adminNames(data.people.members)} skills={skillsUsing(ctx, key)} />
}

function ToolsLoading() {
  return (
    <PluginPage>
      <PluginsHeader view="apps" />
      <EmptyState className="mt-6" variant="inline">Loading your tools.</EmptyState>
    </PluginPage>
  )
}

/** The tools couldn't be read: the link stays, and the page says so with a way to try again. */
function ToolsFailed() {
  const [again, setAgain] = useState(false)
  return (
    <PluginPage>
      <PluginsHeader view="apps" />
      <EmptyState className="mt-6" variant="inline">We couldn't load your tools.</EmptyState>
      <Button className="mt-4" size="lg" disabled={again} onClick={() => { setAgain(true); void agent.retry('tools').finally(() => setAgain(false)) }}>Try again</Button>
    </PluginPage>
  )
}
