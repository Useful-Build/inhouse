// Tools list and the single tool page.
import { agent } from '../agent'
import { loginExpiredAt, setupDue, stageLocked, todayListsRead, toolDetail, toolView } from '../state/derive'
import type { ToastTier } from '../state/store'
import { useCtx, useUi } from '../state/store'
import { useState, useSyncExternalStore } from 'react'
import type { ToolDetail } from '../agent/types'
import { CATEGORY_TITLE, TOOL_CATEGORIES } from '../../shared/tool-category'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { fmtDay, fmtLongDay } from '../lib/format'
import { intent } from '../lib/intent'
import { useResetOnRestore } from '../lib/use-reset-on-restore'
import { preloadPage } from '../shell/page-chunks'
import { rememberTrigger } from '../ui/dialogs'
import { SLACK_KEY, toolRoute } from '../shell/tool-route'
import { display } from '../state/display'
import { setupOpen, setupSteps, stepsLeft, stepsLeftText } from '../state/today'
import { setSetupHidden, useClearDoneSetup, useSetupHidden } from '../state/setup-hidden'
import { Button, EmptyState, Icon, MenuItem, PluginPage, Segmented } from '../ui'
import { PluginsHeader } from './view-header'
import { Count, NothingHere, PluginSection, SEARCH } from './plugin-card'
import { BuiltInRow, ChannelRow, McpRow } from './tools/page/McpRow'
import { McpToolPage } from './tools/page/McpToolPage'
import { connectTool } from './tools/reconnect'
import { adminNames, askAdmins } from '../lib/admins'
import { BuiltInPage } from './tools/page/BuiltInPage'
import { skillsUsing } from './tools/page/skills-using'
import { whoIs } from './tools/page/view'
import { countOf, sectionsOf, toolsList } from './tools/list'
import type { Card, CategoryPick, NeedsRow, OfferedRow, View } from './tools/list'
import { NeedsCard, OfferedCard, WaitsWindow } from './tools/NotConnectedRow'
import { CheckForUpdates, UpdatesPanel } from './tools/UpdatesPanel'
import { lineOf } from './tools/update-words'
import { checkable, useUpdates } from './tools/updates'
import { SlackPage } from './tools/slack/SlackPage'
import { useSlack } from './tools/slack/use-slack'
import { listedCatalog } from '../../shared/catalog'
import { SearchBox, TAP } from '../ui/fields'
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

/** Which kind of tool the list shows, with how many of each the open view holds. */
function CategoryMenu({ value, onPick, countIn }: { value: CategoryPick; onPick: (c: CategoryPick) => void; countIn: (c: CategoryPick) => number | null }) {
  const picked = value !== 'all'
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" data-category-menu className={cn('group/category h-8.5 gap-1.75 text-base font-normal text-foreground hover:bg-fill', picked ? 'bg-brand-tint text-brand-text hover:bg-brand-tint' : '-mr-1')}>
          {titleOf(value)}<Icon name="expand_more" size={18} className="-mr-1 transition-transform duration-150 group-aria-expanded/category:rotate-180 motion-reduce:transition-none" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={16} className="w-59 rounded-plugin-tile p-1.25">
        {(['all', ...TOOL_CATEGORIES] as const).map(c => {
          const n = countIn(c)
          return (
            <MenuItem key={c} role="menuitemradio" aria-checked={value === c} className="h-8.5 gap-2.5 rounded-md py-0" onSelect={() => onPick(c)}>
              <span className="flex-1">{titleOf(c)}</span>
              {value === c && <Icon name="check" size={18} />}
              {n !== null && <span className="min-w-4 text-right text-sm text-muted-foreground tabular-nums">{n}</span>}
            </MenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
const titleOf = (c: CategoryPick) => c === 'all' ? 'All categories' : CATEGORY_TITLE[c]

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
  const [category, setCategory] = useState<CategoryPick>('all')
  /** The long sections someone folded, by title. */
  const [folded, setFolded] = useState<readonly string[]>([])
  /** The offered tool whose "who connects it" is open. */
  const [asking, setAsking] = useState<OfferedRow | null>(null)
  const needle = query.trim().toLowerCase()
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const who = whoIs(me?.can)
  // An Admin connects a tool by its address (a dialog over this page), in the demo too (it skips the sign-in). A Member never sees the button.
  const { manage } = useToolControls()
  const { slack } = useSlack()
  const gate = gateOf(data, 'tools')
  const detailOf = (k: string) => Object.hasOwn(tools.details, k) ? tools.details[k] : undefined
  // A built-in tool's state is its page's own (toolView), so the list and the page agree.
  const stateOf = (k: string) => toolView(ctx, k).state
  const listOf = (hit: (name: string, desc: string) => boolean) => toolsList({
    who, byAddress: manage, tools, slack, hit, listed: listedCatalog(), read: data.resources.tools.status === 'ready', locked: need => stageLocked(ctx, need),
    stateOf, signsInBuiltIns: agent.signsInBuiltIns(),
    liveBy: k => { const at = detailOf(k)?.liveBy; return setupDue(data, k) ?? (at === undefined ? 'Being set up' : `Live by ${fmtDay(at, display())}`) },
    failedAt: k => { const at = detailOf(k)?.loginFailedAt; return at === undefined ? null : loginExpiredAt(at, display()) },
  })
  // The switch and the menu count the whole list, whatever the search holds.
  const whole = listOf(() => true)
  const found = needle ? listOf((name, desc) => `${name} ${desc}`.toLowerCase().includes(needle)) : whole
  const sections = sectionsOf(found, { who, view, category, searching: needle !== '', folded })
  // The connections by address couldn't be read, so nothing may be counted or called missing: the load error speaks for them.
  const unreadable = tools.connectionsUnreadable === true
  const counted = gate.state === 'ready' && !unreadable
  const nothing = !unreadable && sections.length === 0
  // The view or the category hides what the search did find.
  const elsewhere = countOf(found, 'all', 'all') > 0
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
  const openConnect = (connectKey: string, connectEntry = '') => {
    // The loading dialog can take focus before the real dialog claims its trigger.
    rememberTrigger()
    go('connect', { connectKey, connectEntry })
  }
  const act = (r: NeedsRow | OfferedRow) => {
    const does = r.action?.does
    if (does === 'resume') openConnect(r.key.slice('mcp:'.length))
    else if (does === 'permissions') go('app', { appKey: r.key, toolTab: 'permissions' })
    else if (does === 'catalog') openConnect('', r.key)
    else if (does === 'signin') void connect(r.key, 'Connect')
    else if (does === 'reconnect') void connect(r.key, 'Reconnect')
  }
  const cardOf = ({ at, row }: Card) => {
    const detail = detailOf(row.key)
    const open = () => openTool(row.key)
    const shared = { onOpen: detail && open, busy: connecting !== null, mine: connecting === row.key, tap }
    if (at === 'needs') return <NeedsCard key={row.key} row={row} detail={detail} who={who} {...shared} onAction={() => act(row)} checking={shownRun?.busy.has(row.key) === true} />
    // One being set up has details but nothing on its page yet that its few words don't say.
    if (at === 'offered') return <OfferedCard key={row.key} row={row} {...shared} onOpen={row.waits === 'live' ? undefined : shared.onOpen} onAsk={() => { rememberTrigger(); setAsking(row) }} onAction={() => act(row)} />
    if (row.kind === 'channel') return <ChannelRow key={row.key} name={row.name} slack={row.key === SLACK_KEY ? slack : null} onOpen={open} />
    if (row.kind === 'mcp') return <McpRow key={row.key} detail={detail!} connection={detail!.connection!} who={who} onOpen={open} checking={shownRun?.busy.has(row.key) === true} found={foundIn(row.key)} />
    return <BuiltInRow key={row.key} toolKey={row.key} detail={toolDetail(data, row.key)} state={stateOf(row.key)} who={who} onOpen={open} />
  }
  const addByAddress = manage && (
    <Button variant="outline" size="lg" className="gap-1.75" {...intent(() => preloadPage('connect'))} onClick={() => openConnect('')}>
      <Icon name="link" size={18} />Add by address
    </Button>
  )
  const count = (of: View) => counted && <Count n={countOf(whole, of, 'all')} />
  const seeAll = <Button variant="outline" size="lg" onClick={() => { setView('all'); setCategory('all') }}>See all connectors</Button>

  return (
    <PluginPage>
      <PluginsHeader view="apps" actions={<>
        <SearchBox size="plugin" value={query} onChange={setQuery} placeholder="Search connectors" label="Search connectors" className={SEARCH} />
        {addByAddress}
      </>} />
      <div className="mt-7 flex min-h-9 flex-wrap items-center justify-between gap-3">
        <Segmented label="Show connectors" value={view} onChange={setView} options={[
          ['all', <>All{count('all')}</>],
          ['connected', <>Connected{count('connected')}</>],
        ]} />
        <div className="flex items-center gap-1">
          {canCheck && <CheckForUpdates run={shownRun} />}
          <CategoryMenu value={category} onPick={setCategory} countIn={c => counted ? countOf(whole, view, c) : null} />
        </div>
      </div>
      {manage && <UpdatesPanel run={shownRun} details={tools.details} />}
      <ShowSetup />
      {unreadable && (
        <div data-connections-unreadable className="mt-4.5"><LoadError what="your custom tools" onRetry={retryTools} busy={retrying} /></div>
      )}

      {/* Until the tools read answers, which tools are connected isn't known: cards wait, and a failed read offers Retry. */}
      <ListGate {...gate} what="your tools" rows={6}>
        <div key={`${view} ${category}`} className="animate-in duration-240 fade-in-0 motion-reduce:animate-none">
          {nothing && (needle && elsewhere
            ? <NothingHere title={`Nothing ${view === 'connected' ? 'connected ' : ''}${category === 'all' ? '' : `in ${CATEGORY_TITLE[category]} `}matches "${query.trim()}"`}
                text={category === 'all' ? "A connector that isn't connected yet does." : 'Another connector does.'}>{seeAll}</NothingHere>
            : needle
            ? <NothingHere title={`Nothing matches "${query.trim()}"`} text={manage ? 'If the tool has an MCP address, you can add it yourself.' : 'Try another name.'}>{addByAddress}</NothingHere>
            : <NothingHere title="Nothing connected here yet" text={manage ? 'Connect one and Inhouse can start reading it.' : 'An admin connects the tools your team uses.'}>
                {elsewhere && seeAll}
              </NothingHere>)}
          {sections.map(({ title, count: n, cards, open }) => (
            <PluginSection key={title} title={title} count={unreadable ? undefined : n}
              fold={open === null ? undefined : { open, toggle: () => setFolded(f => open ? [...f, title] : f.filter(t => t !== title)) }}>
              {cards.map(cardOf)}
            </PluginSection>
          ))}
        </div>
      </ListGate>
      {asking !== null && <WaitsWindow row={asking} text={waitsText(asking, detailOf(asking.key)?.liveBy, adminNames(data.people.members))} onClose={() => setAsking(null)} />}
    </PluginPage>
  )
}

/** Who connects an offered tool with nothing to press, and when. */
function waitsText({ waits }: OfferedRow, liveBy: ToolDetail['liveBy'], admins: readonly string[]): string {
  if (waits === 'admin') return `Only an admin can connect it. ${askAdmins(admins)}`
  if (waits === 'us') return "Inhouse support sets this one up for you, so there's nothing to connect yourself."
  return `Inhouse support is setting this up.${liveBy === undefined ? '' : ` It goes live by ${fmtLongDay(liveBy, display())}.`}`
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
