// Tools list and the single tool page.
import { cn } from '@/lib/utils'
import { agent } from '../agent'
import { loginExpiredAt, stageLocked, todayListsRead, toolDetail, toolView } from '../state/derive'
import type { ToolState } from '../state/derive'
import type { ToastTier } from '../state/store'
import { useCtx, useUi } from '../state/store'
import { useState, useSyncExternalStore } from 'react'
import type { SlackTeammate, ToolChannel } from '../agent/types'
import { SLACK_NOT_SET_UP } from '../../shared/contract/error-codes'
import { fmtDay } from '../lib/format'
import { intent } from '../lib/intent'
import { useResetOnRestore } from '../lib/use-reset-on-restore'
import { preloadPage } from '../shell/page-chunks'
import { rememberTrigger } from '../ui/dialogs'
import { SLACK_KEY, toolRoute } from '../shell/tool-route'
import { display } from '../state/display'
import { setupOpen, setupSteps, stepsLeft, stepsLeftText } from '../state/today'
import { setSetupHidden, useClearDoneSetup, useSetupHidden } from '../state/setup-hidden'
import { Separator } from '@/components/ui/separator'
import { Button, CardGrid, Dot, EmptyState, Icon, LogoTile, Page, SectionHeader } from '../ui'
import { PluginsHeader } from './view-header'
import { McpRow } from './tools/page/McpRow'
import { iconOf } from './tools/page/icon-src'
import { McpToolPage } from './tools/page/McpToolPage'
import { connectTool } from './tools/reconnect'
import { adminNames } from '../lib/admins'
import { BuiltInPage } from './tools/page/BuiltInPage'
import { skillsUsing } from './tools/page/skills-using'
import { isReview, removedText, whoIs } from './tools/page/view'
import { connectedCount, toolsList } from './tools/list'
import type { NotConnectedRow as NotConnected } from './tools/list'
import { NotConnectedRow } from './tools/NotConnectedRow'
import { SlackPage } from './tools/slack/SlackPage'
import { useSlack } from './tools/slack/use-slack'
import { listedCatalog } from '../../shared/catalog'
import { Confirm, SearchBox, TAP } from '../ui/fields'
import { LoadError } from '../ui/retry'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'

const AMBER_DOT = 'bg-warning'
const GREY_DOT = 'bg-faint'
const INK_DOT = 'bg-foreground'
/** A tool's dot: amber while it can't be read (being connected, login expired), grey while a person paused it. */
const DOT_OF: Record<ToolState, string> = { connecting: AMBER_DOT, disconnected: AMBER_DOT, paused: GREY_DOT, connected: INK_DOT, off: GREY_DOT }

const SECTION_HEAD = 'mb-1.5'
// A section with one item gives it the full width, so its status sits at the right edge like the rows above and below.
const ONE = (n: number) => n === 1 ? 'grid-cols-1' : undefined
const rule = <Separator className="my-4.5 bg-border" />
const NAME = 'text-md font-strong'
const ROW = 'flex w-full items-center gap-3.5 rounded-xl p-3 text-left transition-colors hover:bg-card'

/**
 * Who may change a tool here: an Admin connects, pauses and disconnects (`me().can.editTechnical` is the server's answer for
 * that row); a Member reads the page. The demo follows `me().can` too: its sample Admin has the controls, and its "View as"
 * Member has none, as in the product.
 */
function useToolControls() {
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  return { manage: !!me?.can.editTechnical }
}

export function Tools() {
  const ctx = useCtx()
  const { data } = ctx
  const { tools } = data
  const openTool = useUi(s => s.openTool)
  const showToast = useUi(s => s.showToast)
  const go = useUi(s => s.go)
  const tap = useUi(s => s.phone) ? TAP : undefined
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const hit = (name: string, desc: string) => !needle || `${name} ${desc}`.toLowerCase().includes(needle)
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const who = whoIs(me?.can)
  // An Admin connects a tool by its address (a dialog over Tools), in the demo too (it skips the sign-in). A Member never sees the button.
  const { manage: byAddress } = useToolControls()
  const { slack } = useSlack()
  // Each row's state and line come from the agent's data (toolView), so the list, the count and the tool page agree (M17).
  const { connected, notConnected } = toolsList({
    who, byAddress, tools, slack, hit, listed: listedCatalog(), read: data.resources.tools.status === 'ready', locked: need => stageLocked(ctx, need),
    view: k => toolView(ctx, k),
    signsInBuiltIns: agent.signsInBuiltIns(),
    failedAt: k => { const at = tools.details[k]?.loginFailedAt; return at === undefined ? null : loginExpiredAt(at, display()) },
  })
  const [connecting, setConnecting] = useState<string | null>(null)
  useResetOnRestore(() => setConnecting(null))
  const say = (text: string, tier: ToastTier) => { showToast(text, { icon: 'info', tier }) }
  const connect = async (k: string) => { setConnecting(k); if (!(await connectTool(k, 'Connect', say))) setConnecting(null) }
  const [retrying, setRetrying] = useState(false)
  const retryTools = () => { setRetrying(true); void agent.retry('tools').finally(() => setRetrying(false)) }
  const [removing, setRemoving] = useState<NotConnected | null>(null)
  // The row being removed: its Remove says so, and no row's button can be pressed until the remove settles.
  const [busy, setBusy] = useState<string | null>(null)
  const remove = async (r: NotConnected) => {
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
  const act = (r: NotConnected) => {
    const does = r.action?.does
    if (does === 'resume') openConnect(r.key.slice('mcp:'.length))
    else if (does === 'catalog') openConnect('', r.key)
    else if (does === 'signin') void connect(r.key)
  }

  return (
    <Page>
      <PluginsHeader view="apps" />
      <div className={cn('mt-5.5 flex gap-2.5', byAddress && 'flex-wrap')}>
        <SearchBox value={query} onChange={setQuery} placeholder="Search tools" label="Search tools" className={byAddress ? 'basis-55' : undefined} />
        {byAddress && (
          <Button variant="outline" size="lg" {...intent(() => preloadPage('connect'))} onClick={() => openConnect('')}>
            <Icon name="link" size={18} />Connect a tool
          </Button>
        )}
      </div>
      <Separator className="mt-6.5 mb-4.5 bg-border" />
      <ShowSetup />
      {/* The connections by address couldn't be read just now: the list below is the built-in tools only, and says so. */}
      {tools.connectionsUnreadable === true && (
        <div data-connections-unreadable className="mb-4.5"><LoadError what="your custom tools" onRetry={retryTools} busy={retrying} /></div>
      )}

      {/* Until the tools read answers, which tools are connected isn't known: rows wait, and a failed read offers Retry. */}
      <ListGate {...gateOf(data, 'tools')} what="your tools" rows={6}>
      {needle && connected.length + notConnected.length === 0 && (
        <EmptyState variant="inline">No tools match "{query.trim()}".</EmptyState>
      )}
      {connected.length > 0 && <>
      <SectionHeader title="Connected" count={connectedCount(connected, needle !== '')} className={SECTION_HEAD} />
      <CardGrid size="lg" variant="rows" className={ONE(connected.length)}>
        {connected.map(c => {
          if (c.kind === 'mcp') return <McpRow key={c.key} detail={tools.details[c.key]!} connection={tools.details[c.key]!.connection!} who={who} onOpen={() => openTool(c.key)} />
          if (c.kind === 'channel') return <ChannelRow key={c.key} name={c.name} channel={tools.channels.find(x => x.key === c.key)} slack={c.key === SLACK_KEY ? slack : null} onOpen={() => openTool(c.key)} />
          const v = toolView(ctx, c.key)
          const d = toolDetail(data, c.key)
          const bad = v.state === 'disconnected'
          return (
            <button key={c.key} type="button" data-tool-row onClick={() => openTool(c.key)} className={ROW}>
              <LogoTile k={c.key} />
              <span className={`min-w-0 flex-1 ${NAME}`}>{d.name}</span>
              <span className={`flex items-center gap-1.5 text-xs whitespace-nowrap ${bad ? 'text-warning-text' : 'text-muted-foreground'}`}>
                <Dot className={DOT_OF[v.state]} size={6} />{v.listLine}
              </span>
              <Icon name="chevron_right" size={18} className="text-faint" />
            </button>
          )
        })}
      </CardGrid>
      {notConnected.length > 0 && rule}
      </>}

      {notConnected.length > 0 && <>
      <SectionHeader title="Not connected" count={notConnected.length} className={SECTION_HEAD} />
      <CardGrid size="lg" variant="rows" className={ONE(notConnected.length)}>
        {notConnected.map(r => {
          const d = Object.hasOwn(tools.details, r.key) ? tools.details[r.key] : undefined
          return (
            <NotConnectedRow key={r.key} row={r} logo={d?.connection?.logo} icon={iconOf(d?.connection)} personal={d?.connection?.personal === true}
              onOpen={d !== undefined ? () => openTool(r.key) : null} onAction={() => act(r)} onRemove={() => setRemoving(r)}
              busy={busy !== null || connecting !== null} removing={busy === r.key} tap={tap} />
          )
        })}
      </CardGrid>
      </>}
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
 * Slack's row, listed with the tools: how Inhouse in Slack stands when it's set up, else since when the team gets notices there.
 */
function ChannelRow({ name, channel, slack, onOpen }: { name: string; channel?: ToolChannel; slack: SlackTeammate | null; onOpen: () => void }) {
  const [dot, line] = slack !== null && slack.state !== SLACK_NOT_SET_UP
    ? slack.state === 'off' ? [GREY_DOT, 'Off'] : slack.working ? [INK_DOT, 'On'] : [AMBER_DOT, 'Not working']
    : [INK_DOT, channel ? `Connected ${fmtDay(channel.since, display())}` : '']
  return (
    <button type="button" data-channel-row onClick={onOpen} className={ROW}>
      <LogoTile k={SLACK_KEY} />
      <span className={`min-w-0 flex-1 ${NAME}`}>{name}</span>
      <span className={`flex items-center gap-1.5 text-xs whitespace-nowrap ${dot === AMBER_DOT ? 'text-warning-text' : 'text-muted-foreground'}`}><Dot className={dot} size={6} />{line}</span>
      <Icon name="chevron_right" size={18} className="text-faint" />
    </button>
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
    <div data-show-setup className="mb-4.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-muted py-2.5 pr-2.5 pl-4 text-sm text-foreground-2">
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
