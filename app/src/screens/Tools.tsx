// Tools list and the single tool page.
import { cn } from '@/lib/utils'
import { agent } from '../agent'
import { keepUnitsTogether } from '../agent/clock'
import { STAGE_TAGS, stageLocked, todayListsRead, toolAccess, toolDetail, toolView } from '../state/derive'
import type { ToolState } from '../state/derive'
import { useCtx, useUi } from '../state/store'
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { ToolChannel } from '../agent/types'
import { fmtDay, fmtTime } from '../lib/format'
import { toolRoute } from '../shell/tool-route'
import { display, nowOf } from '../state/display'
import { setupOpen, setupSteps, stepsLeft, stepsLeftText } from '../state/today'
import { setSetupHidden, useClearDoneSetup, useSetupHidden } from '../state/setup-hidden'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Button, CardGrid, DetailList, Dot, EmptyState, Icon, LogoTile, Page, PageHeader, SectionHeader, StageTag } from '../ui'
import { McpRow } from './tools/page/McpRow'
import { iconOf } from './tools/page/icon-src'
import { McpToolPage } from './tools/page/McpToolPage'
import { BusyLabel } from './tools/page/BusyLabel'
import { ShopifyAbilities } from './tools/page/ShopifyAbilities'
import { isReview, pausedText, whoIs } from './tools/page/view'
import { CHANNEL_LINE, connectedCount, toolsList } from './tools/list'
import type { NotConnectedRow as NotConnected } from './tools/list'
import { NotConnectedRow } from './tools/NotConnectedRow'
import { listedCatalog } from '../../shared/catalog'
import { Confirm, SearchBox, TAP } from '../ui/fields'
import { LoadError } from '../ui/retry'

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
const DESC = 'text-sm text-pretty text-muted-foreground'
const ROW = 'flex w-full items-center gap-3.5 rounded-xl p-3 text-left transition-colors hover:bg-card'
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

/**
 * Starts signing in at a tool and goes there. The agent has already told the person if it failed. In the demo the address is
 * this app's own: nothing to go to, so it says so, as every other action that isn't connected in the demo does.
 */
const CONNECT_FAILED = "We couldn't connect the tool. Try again."
/** Back from the tool's sign-in page can restore this page as it was (the browser's back-forward cache): run `reset` then. */
function useResetOnRestore(reset: () => void) {
  useEffect(() => {
    const on = (e: PageTransitionEvent) => { if (e.persisted) reset() }
    window.addEventListener('pageshow', on)
    return () => window.removeEventListener('pageshow', on)
  })
}

/** Resolves true when the browser is on its way to the tool (stay disabled), false when there is nothing to wait for. */
async function connectTool(key: string, label: string, say: (text: string) => void): Promise<boolean> {
  try {
    const { authorizeUrl } = await agent.connectTool(key)
    if (authorizeUrl.startsWith('/')) { say(`${label} isn't connected in this demo.`); return false }
    let https = false
    try { https = new URL(authorizeUrl).protocol === 'https:' } catch { /* not an address */ }
    if (!https) { say(CONNECT_FAILED); return false }
    location.assign(authorizeUrl)
    return true
  } catch { return false /* told by the agent's notice */ }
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
  const { manage } = useToolControls()
  // An Admin connects a tool by its address (a dialog over Tools), in the demo too (it skips the sign-in). A Member never sees the button.
  const byAddress = manage
  // Each row's state and line come from the agent's data (toolView), so the list, the count and the tool page agree (M17).
  const { connected, notConnected } = toolsList({
    who, byAddress, tools, hit, listed: listedCatalog(), locked: need => stageLocked(ctx, need),
    view: k => toolView(ctx, k),
    failedAt: k => { const at = tools.details[k]?.loginFailedAt; return at === undefined ? null : fmtTime(at, display()) },
  })
  const [connecting, setConnecting] = useState<string | null>(null)
  useResetOnRestore(() => setConnecting(null))
  const say = (text: string) => { showToast(text, { icon: 'info', ms: 4000 }) }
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
      showToast(revoked || !signedIn ? `${r.name} is removed.` : `${r.name} is removed, but its access wasn't removed on its side. Remove the app there too.`, revoked || !signedIn ? undefined : { icon: 'info', ms: 8000 })
    } catch { /* told by the agent's notice: every code tells one */ } finally { setBusy(null) }
  }
  const act = (r: NotConnected) => {
    const does = r.action?.does
    if (does === 'resume') go('connect', { connectKey: r.key.slice('mcp:'.length) })
    else if (does === 'catalog') go('connect', { connectKey: '', connectEntry: r.key })
    else if (does === 'signin') void connect(r.key)
  }

  return (
    <Page>
      <PageHeader title="Tools" description="Every tool you use is included, and we connect them one at a time." />
      <div className={cn('mt-5.5 flex gap-2.5', byAddress && 'flex-wrap')}>
        <SearchBox value={query} onChange={setQuery} placeholder="Search tools" label="Search tools" className={byAddress ? 'basis-55' : undefined} />
        {byAddress && (
          <Button variant="outline" size="lg" onClick={() => go('connect', { connectKey: '', connectEntry: '' })}>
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

      {needle && connected.length + notConnected.length === 0 && (
        <EmptyState variant="inline">No tools match "{query.trim()}".</EmptyState>
      )}
      {connected.length > 0 && <>
      <SectionHeader title="Connected" count={connectedCount(connected, needle !== '')} className={SECTION_HEAD} />
      <CardGrid size="lg" variant="rows" className={ONE(connected.length)}>
        {connected.map(c => {
          if (c.kind === 'mcp') return <McpRow key={c.key} detail={tools.details[c.key]!} connection={tools.details[c.key]!.connection!} who={who} onOpen={() => openTool(c.key)} />
          if (c.kind === 'channel') return <ChannelRow key={c.key} channel={tools.channels.find(x => x.key === c.key)!} onOpen={() => openTool(c.key)} />
          const v = toolView(ctx, c.key)
          const d = toolDetail(data, c.key)
          const bad = v.state === 'disconnected'
          return (
            <button key={c.key} type="button" data-tool-row onClick={() => openTool(c.key)} className={ROW}>
              <LogoTile k={c.key} />
              <span className="min-w-0 flex-1">
                <span className={`block ${NAME}`}>{d.name}</span>
                <span className={`block ${DESC}`}>{d.desc}</span>
              </span>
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
          const offer = r.kind === 'listed' ? listedCatalog().find(e => e.key === r.key)?.line : tools.catalog.find(c => c.k === r.key)?.desc
          return (
            <NotConnectedRow key={r.key} row={r} desc={offer ?? d?.desc ?? ''} logo={d?.connection?.logo} icon={iconOf(d?.connection)} personal={d?.connection?.personal === true}
              onOpen={d !== undefined ? () => openTool(r.key) : null} onAction={() => act(r)} onRemove={() => setRemoving(r)}
              busy={busy !== null || connecting !== null} removing={busy === r.key} tap={tap} />
          )
        })}
      </CardGrid>
      </>}
      {removing !== null && (
        <Confirm label={`Remove ${removing.name}`} title={`Remove ${removing.name}?`} action="Remove" onCancel={() => setRemoving(null)} onConfirm={() => { void remove(removing) }}>
          It wasn't finished, so your Inhouse agent never used it. Removing it deletes the setup. You can connect it again any time.
        </Confirm>
      )}

    </Page>
  )
}

/** The channel the team talks to the agent on (Slack): listed with the tools, and its line says how it differs from the tool. */
function ChannelRow({ channel: c, onOpen }: { channel: ToolChannel; onOpen: () => void }) {
  const ctx = useCtx()
  const locked = stageLocked(ctx, c.need)
  return (
    <button type="button" data-channel-row onClick={onOpen} className={ROW}>
      <LogoTile k={c.key} className={locked ? 'grayscale' : undefined} />
      <span className="min-w-0 flex-1">
        <span className={`flex items-center gap-2 ${NAME} ${locked ? 'text-foreground-3' : ''}`}>{c.name}{locked && <StageTag tag={STAGE_TAGS[c.need]} />}</span>
        <span className={`block ${DESC}`}>{CHANNEL_LINE}</span>
      </span>
      <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
        {locked ? `Included from ${STAGE_TAGS[c.need]}` : <><Dot className={INK_DOT} size={6} />Connected {fmtDay(c.since, display())}</>}
      </span>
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
  const steps = setupSteps(ctx, { now: nowOf(), d: display(), admin })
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
  const { data } = useCtx()
  const { channels, details } = data.tools
  const channel = channels.find(c => c.key === key)
  // A link to a tool that arrives before the tools have been read (the sign-in's return) waits for them, not for a redirect.
  const route = toolRoute(data.tools, key, data.resources.tools.status)
  if (route === 'wait') return <ToolsLoading />
  if (route === 'failed') return <ToolsFailed />
  // A tool connected by address has its own page (the hub's word, by the viewer's role).
  const found = Object.hasOwn(details, key) ? details[key] : undefined
  if (found?.connection !== undefined) return <McpToolPage key={key} toolKey={key} detail={found} connection={found.connection} />
  // A channel that is also a tool the agent reads (Slack) gets the tool page, which carries the controls.
  return channel && !Object.hasOwn(details, key) ? <ChannelPage channel={channel} /> : <ToolDetailPage />
}

function ToolsLoading() {
  return (
    <Page className="pt-4.5">
      <PageHeader title="Tools" description="Every tool you use is included, and we connect them one at a time." />
      <EmptyState className="mt-6" variant="inline">Loading your tools.</EmptyState>
    </Page>
  )
}

/** The tools couldn't be read: the link stays, and the page says so with a way to try again. */
function ToolsFailed() {
  const [again, setAgain] = useState(false)
  return (
    <Page className="pt-4.5">
      <PageHeader title="Tools" description="Every tool you use is included, and we connect them one at a time." />
      <EmptyState className="mt-6" variant="inline">We couldn't load your tools.</EmptyState>
      <Button className="mt-4" size="lg" disabled={again} onClick={() => { setAgain(true); void agent.retry('tools').finally(() => setAgain(false)) }}>Try again</Button>
    </Page>
  )
}

/** A channel's page (Slack): where the team hears from the agent. Not a tool it reads, so no abilities or questions. */
function ChannelPage({ channel: c }: { channel: ToolChannel }) {
  const ctx = useCtx()
  const go = useUi(s => s.go)
  const locked = stageLocked(ctx, c.need)
  const status = locked ? `Included from ${STAGE_TAGS[c.need]}` : `Connected · ${fmtDay(c.since, display())}`
  // Before Act the channel isn't live, so only the website shows.
  const info: [string, ReactNode][] = []
  if (!locked && c.channel) info.push(['Channel', c.channel])
  if (!locked && c.sends?.length) info.push(['What it sends', <ul key="sends">{c.sends.map(x => <li key={x}>{x}</li>)}</ul>])
  info.push(['Website', <a key="site" href={`https://${c.site}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-3">{c.site} ↗</a>])
  return (
    <Page className="pt-4.5">
      <Button variant="quiet" onClick={() => go('apps')} className="gap-1">
        <Icon name="arrow_back" size={17} />Tools
      </Button>
      <PageHeader className="mt-4" title={c.name} description={c.desc}
        leading={<LogoTile k={c.key} size="xl" className={cn('shadow-card', locked && 'grayscale')} />}
        tag={<Badge variant="status" size="md">{status}</Badge>} />
      <SectionHeader title="Details" className={LABEL} />
      <DetailList variant="relaxed" items={info} className={`${CARD} px-5 py-2.5 text-base`} />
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
  const reconnect = async () => {
    setSigningIn(true)
    if (!(await connectTool(key, connectLabel, text => showToast(text, { icon: 'info', ms: 4000 })))) setSigningIn(false)
  }
  // The pause or disconnect on its way: its button says so and neither can be pressed again until it settles.
  const [working, setWorking] = useState<'pause' | 'disconnect' | null>(null)
  useResetOnRestore(() => setWorking(null))
  const disconnect = async () => {
    setConfirming(false)
    setWorking('disconnect')
    try {
      const { revoked } = await agent.disconnectTool(key)
      showToast(revoked ? `${A.name} is disconnected.` : `${A.name} is disconnected, but its access wasn't removed on its side. Remove the app there too.`, revoked ? undefined : { icon: 'info', ms: 8000 })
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
    ['Last read', view.lastRead],
    ['Where the data stays', `In your ${A.name} account. Your Inhouse agent reads what its jobs need.`],
    ['Website', <a key="site" href={`https://${A.site}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-3">{A.site} ↗</a>],
  ]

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
      {view.state === 'paused' && <EmptyState className="mt-6">{pausedText(manage ? 'admin' : 'member', A.name)}</EmptyState>}

      <SectionHeader title={`What your Inhouse agent can do with ${A.name}`} className={LABEL} />
      {key === 'shopify' ? <ShopifyAbilities readTag={view.abilities.find(ab => ab.key === 'read')!.tag} /> : (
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
      )}

      <SectionHeader title="Connection" className={LABEL} />
      <div className={`${CARD} flex flex-wrap items-center gap-3.5 px-5 py-4.5`}>
        <LogoTile k={key} />
        <div className="min-w-0 grow basis-55">
          <div className={NAME}>{A.conn}</div>
          <div className={DESC}>The login stays in your account. Remove access any time and your Inhouse agent stops.</div>
        </div>
        {manage && (
          <div className="flex flex-wrap gap-2">
            {(bad || view.state === 'off') && <Button size="lg" className={tap} disabled={signingIn} onClick={() => { void reconnect() }}>{connectLabel}</Button>}
            {(view.state === 'connected' || view.state === 'paused' || bad) && (
              <Button variant="secondary" size="lg" className={tap} disabled={working !== null} onClick={onPause}><BusyLabel busy={working === 'pause'} idle={pauseLabel} doing={off ? 'Resuming' : 'Pausing'} /></Button>
            )}
            {A.canDisconnect && <Button variant="outline" size="lg" className={tap} disabled={working !== null} onClick={() => setConfirming(true)}><BusyLabel busy={working === 'disconnect'} idle="Disconnect" doing="Disconnecting" /></Button>}
          </div>
        )}
        {bad && manage && A.canDisconnect && <div className={`basis-full ${DESC}`}>If Reconnect doesn't work, disconnect it, then connect again.</div>}
        {A.revokeFailed && <div className="basis-full text-sm text-pretty text-warning-text">{`${A.name}'s access wasn't removed on its side when it was last disconnected. Remove the app there too.`}</div>}
      </div>
      {confirming && (
        <Confirm label={`Disconnect ${A.name}`} title={`Disconnect ${A.name}?`} action="Disconnect" onCancel={() => setConfirming(false)} onConfirm={() => { void disconnect() }}>
          Your Inhouse agent stops reading {A.name} and its access is removed. You can connect it again any time.
        </Confirm>
      )}

      <SectionHeader title="Details" className={LABEL} />
      <DetailList variant="relaxed" items={info} className={`${CARD} px-5 py-2.5 text-base`} />
    </Page>
  )
}
