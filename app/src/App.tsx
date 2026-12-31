import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { chunk, lazyRoute, type Chunk } from './lib/lazy-route'
import { chatListChunk } from './screens/chat/list-chunk'
import { agent, demo } from './agent'
import { isChatUnknown } from './state/chat-known'
import type { AgentErrorCode } from './agent/types'
import type { MemoryOf, Page } from './state/store'
import { readOnOpen } from './state/page-reads'
import { PAGE_SLUG } from './shell/page-slug'
import { settingsRoute } from './shell/settings-route'
import { reloadsForChunk, reloadsForVisit } from './shell/chunk-reload'
import { setPageChunks } from './shell/page-chunks'
import { FROM_SETTINGS_MENU, chatEntries, defaultChatId, newestChat, openChatKey, shownPanel, skillBySlug, takeReplaceEntry, useAgentData, useAgentState, useUi } from './state/store'
import { BannerSlot, PanelSlot } from './shell/panel-slot'
import { KEEP_AHEAD } from './state/history-keep'
import { AppSplit } from './shell/split'
import { usePanelFull } from './shell/panel-full'
import { isPluginsPage } from './shell/nav'
import { isRail } from './shell/rail'
import { Banner, TopBar } from './shell/TopBar'
import { Toasts } from './shell/Toasts'
import { NotConnected } from './shell/NotConnected'
import { handoffChunk } from './shell/handoff-chunk'
import { SignedOut } from './shell/SignedOut'
import { StartError } from './shell/StartError'
import { noteStartScreen, startScreen, wasSignedIn } from './shell/start-screen'
import type { StartScreen } from './shell/start-screen'
import { forgetChatSnapshot } from './state/chat-snapshot'
import { createHashSync } from './shell/route-sync'
import { hashBar, leaveSignInReturn } from './shell/hash-bar'
import { closeConnect, useConnectOver } from './screens/plugin-trail'
import { skillTitle } from './screens/skill-words'
import { parseConnectReturn, parseSlackArrival } from './screens/tools/connect-return'
import { chatConnectFor, rememberReturnRefusal, takeDialogReturn, takePending } from './screens/tools/connect/pending'
import { SLACK_KEY, toolName, toolRoute } from './shell/tool-route'
import { RouteBoundary } from './ErrorBoundary'
import { reportError } from './report-error'
import { cn } from '@/lib/utils'
import { Button, GooDefs, Icon, SkyspaceBackground, Window } from './ui'
import { Today } from './screens/Today'
import { Chats } from './screens/Chats'
import { useChatIsBlank } from './screens/chat/open-messages'
import { listsChunk } from './screens/chat/lists-chunk'
import { fanChunk, setsChunk } from './screens/chat/fan-chunk'
import { mediaChunk } from './screens/chat/media-chunk'
import { madeCode } from './screens/chat/card-code'
import { menuPanels } from './overlays/menu-panels'
import { SETTINGS_PAGES, settingsTabs, tabFor } from './screens/settings/menu'
import { useShortcuts } from './shell/shortcuts'
import { FramePage, PageFallback } from './shell/frame-page'
import { painted } from './lib/marks'

// Only the rendered route can claim a deferred failure. Idle and pointer prefetches use the raw chunk.
async function visit<M>(c: Chunk<M>): Promise<M> {
  const page = useUi.getState().page
  try { return await c.load() }
  catch (error) {
    if (page !== useUi.getState().page || !reloadsForVisit(page, error)) throw error
    reloadTab()
    return new Promise<never>(() => {})
  }
}

// The heavy routes load on first visit: Settings, Usage, the Library (its viewer and previews come with it) and
// the Trace window are the biggest source files after Chats, which Today's first send needs anyway. Approvals, Routines,
// Activity, Tools (and its tool page), Skills and Memory load on first visit too (to keep Today's first load under its
// budget: build-support/entry-without-zod.test.ts pins them). Only Today and Chats stay in the entry chunk.
// One chunk per file: Tools and its tool page, Skills and its skill page, share one, so neither flashes once the other loaded.
const approvalsChunk = chunk(() => import('./screens/Approvals'))
const routinesChunk = chunk(() => import('./screens/Routines'))
const activityChunk = chunk(() => import('./screens/Activity'))
const toolsChunk = chunk(() => import('./screens/Tools'))
const skillsChunk = chunk(() => import('./screens/Skills'))
const memoryChunk = chunk(() => import('./screens/Memory'))
const problemChunk = chunk(() => import('./overlays/ProblemPanel'))
const paletteChunk = chunk(() => import('./overlays/CommandPalette'))
const Approvals = lazyRoute(approvalsChunk, m => m.Approvals, visit)
const Routines = lazyRoute(routinesChunk, m => m.Routines, visit)
const Activity = lazyRoute(activityChunk, m => m.Activity, visit)
const Tools = lazyRoute(toolsChunk, m => m.Tools, visit)
const ToolPage = lazyRoute(toolsChunk, m => m.ToolPage, visit)
// Connecting a tool (an Admin's dialog over the Tools page). Today's first load never carries it; idle prefetch and hover warm it.
const connectChunk = chunk(() => import('./screens/tools/connect'))
const ConnectTool = lazyRoute(connectChunk, m => m.ConnectTool, visit)
const warmConnections = () => agent.connections.warm?.() ?? Promise.resolve()
const warmConnect = () => Promise.allSettled([connectChunk.load(), warmConnections()])
const warmTools = () => Promise.allSettled([toolsChunk.load(), warmConnections()])
/** What a refused sign-in's return says, for its toast: loaded only then, so its lines stay out of the first load. */
const returnWordsChunk = chunk(() => import('./screens/tools/connect/return-words'))
/** How linking a Slack account ended, for its toast: loaded only then, too. */
const slackWordsChunk = chunk(() => import('./screens/tools/slack/words'))
const Skills = lazyRoute(skillsChunk, m => m.Skills, visit)
const SkillPage = lazyRoute(skillsChunk, m => m.SkillPage, visit)
const Memory = lazyRoute(memoryChunk, m => m.Memory, visit)
// Once the shell has painted and the browser is idle, these load in the background, so a first visit finds its chunk
// already there and the page renders at once (U-10: the chunk remembers its module). Library, Usage and Settings stay on first visit: they are the big ones.
/** How many chats at the top of Recent tasks are read ahead at idle: the read-ahead keep's size (state/history-keep.ts). */
const WARM_CHATS = KEEP_AHEAD
const PREFETCH: (() => Promise<unknown>)[] = [
  approvalsChunk.load, routinesChunk.load, activityChunk.load, toolsChunk.load, connectChunk.load, warmConnections, skillsChunk.load, memoryChunk.load,
  problemChunk.load, paletteChunk.load, chatListChunk.load,
  // What an answer's steps line and sources row open to (screens/chat/StepsLists.tsx), so a first open never waits.
  listsChunk.load,
  // New Task's card fan and its cards (screens/chat/PickFan.tsx), so a first blank task deals at once, not after its slots.
  fanChunk.load, setsChunk.load,
  // The pictures and videos under an answer (screens/chat/OutputMedia.tsx), so an opened task draws them with its words.
  mediaChunk.load,
  // The cards an answer carries, so one that arrives live never waits for its code.
  madeCode.load,
]
// What the bell, the account row and the phone's Menu button open to: asked for now, beside the first render and not at idle, so a
// person who clicks straight away, or goes offline, still gets them. A failed read ahead is let go: the click loads it again (overlays/Menus.tsx).
menuPanels.load().catch(() => {})
const libraryChunk = chunk(() => import('./screens/Library'))
const resultsChunk = chunk(() => import('./screens/Results'))
const settingsChunk = chunk(() => import('./screens/Settings'))
const Library = lazyRoute(libraryChunk, m => m.Library, visit)
const Usage = lazyRoute(chunk(() => import('./screens/Usage')), m => m.Usage, visit)
const Results = lazyRoute(resultsChunk, m => m.Results, visit)
const Settings = lazyRoute(settingsChunk, m => m.Settings, visit)
// The sidebar loads a page's chunk on intent too: its nav item (the account row for Settings) under a resting pointer, a press or focus.
setPageChunks({
  approvals: approvalsChunk.load, routines: routinesChunk.load, activity: activityChunk.load, apps: warmTools, connect: warmConnect, skills: skillsChunk.load, memory: memoryChunk.load,
  library: libraryChunk.load, settings: settingsChunk.load,
})
// Drawn by then, the logo's code is loaded, so this never shows late.
const MarkFlight = lazyRoute(handoffChunk, m => m.MarkFlight)
const NotOnTeam = lazyRoute(chunk(() => import('./shell/NotOnTeam')), m => m.NotOnTeam)
const TraceWindow = lazyRoute(chunk(() => import('./overlays/TraceWindow')), m => m.TraceWindow)
// The problem window opens only on a click, so they load then (or with the idle prefetch above), not with Today.
const ProblemPanel = lazyRoute(problemChunk, m => m.ProblemPanel)
// Help loads when first opened too: Today doesn't need it (first-load budget, check-bundle).
const HelpWindow = lazyRoute(chunk(() => import('./overlays/HelpWindow')), m => m.HelpWindow)
const CheckRules = lazyRoute(chunk(() => import('./overlays/CheckRules')), m => m.CheckRules)
// The command palette (cmdk and its list) loads when ⌘K or Search first opens it, or with the idle prefetch: Today's first
// paint doesn't need it (check-bundle). Its shortcuts stay in the shell (shell/shortcuts.ts), so ⌘K works before it loads.
const CommandPalette = lazyRoute(paletteChunk, m => m.CommandPalette)
// The demo switches load when their button first opens them: a person never sees them (first-load budget, check-bundle).
const DevSwitcher = lazyRoute(chunk(() => import('./shell/DevSwitcher')), m => m.DevSwitcher)

/** True from the first render where `on` is: a lazy overlay stays mounted once it has opened, so its own state lives on as it did when it loaded with the page. */
function useOpenedOnce(on: boolean) {
  const [opened, setOpened] = useState(on)
  if (on && !opened) setOpened(true)
  return opened || on
}

/** A lazy window (the trace, a problem, help) whose chunk can't load closes and says so, instead of taking the app down. */
class OverlayBoundary extends Component<{ children: ReactNode; name: string; what: string; open: boolean; close: () => void }, { failed: boolean; wasOpen: boolean }> {
  state = { failed: false, wasOpen: this.props.open }
  static getDerivedStateFromError() { return { failed: true } }
  // The next open tries again (a window that stays mounted keeps its boundary). Only an open clears the failure, not the
  // close that follows it: rendering a lazy window whose chunk failed while it is closed would throw again in the same pass.
  static getDerivedStateFromProps(props: { open: boolean }, state: { failed: boolean; wasOpen: boolean }) {
    if (props.open === state.wasOpen) return null
    return { wasOpen: props.open, failed: props.open ? false : state.failed }
  }
  componentDidCatch(error: unknown) {
    console.error(`Inhouse: the ${this.props.name} window crashed and was closed.`, error instanceof Error ? error.message : error, error)
    reportError('boundary', error)
    this.props.close()
    useUi.getState().showToast(`Couldn't open ${this.props.what}. Reload and try again.`, { icon: 'info', tier: 'stays', key: `${this.props.name}-error` })
  }
  render() { return this.state.failed ? null : this.props.children }
}
const closeTrace = () => useUi.getState().patch({ traceId: null })
const closeProblem = () => useUi.getState().closeProblem()
const closePop = () => useUi.getState().patch({ pop: null })
const closePalette = () => useUi.getState().patch({ palette: false })

function ConnectFallback() {
  return (
    <Window onClose={closeConnect} label="Add a connector" size="connect" keepTrigger>
      <div data-connect-dialog className="relative flex min-h-48 items-center justify-center px-7 pt-7 pb-6 text-sm text-muted-foreground">
        <Button variant="ghost" size="icon-sm" aria-label="Close" className="absolute top-3.5 right-3.5" onClick={closeConnect}><Icon name="close" size={18} /></Button>
        Opening…
      </div>
    </Window>
  )
}

/**
 * The connect dialog on its route, over the Connectors list or, opened there, over its connector's own page. One screen
 * with and without it, so opening and closing the dialog keeps the page as it was (its scroll, its search, its tab, and
 * focus back on the button that opened it).
 */
function Connecting() {
  const connecting = useUi(s => s.page === 'connect')
  return connecting && <Suspense fallback={<ConnectFallback />}><ConnectTool /></Suspense>
}
const ToolsWithConnect = () => <><Tools /><Connecting /></>
const ToolPageWithConnect = () => <><ToolPage /><Connecting /></>

const SCREENS: Record<Page, React.ComponentType> = {
  today: Today, library: Library, chats: Chats, approvals: Approvals, routines: Routines, activity: Activity,
  apps: ToolsWithConnect, app: ToolPageWithConnect, connect: ToolsWithConnect, skills: Skills, skill: SkillPage, memory: Memory, usage: Usage, results: Results, settings: Settings,
}

// Set right before the reload: a later failure in this same document (a CSS dependency, then the module) must not reach the screen's error boundary.
let reloading = false
function reloadTab() {
  reloading = true
  location.reload()
}
// A page chunk the new build no longer has: the tab reloads into the current one, unless that would lose something (shell/chunk-reload.ts).
window.addEventListener('vite:preloadError', e => {
  if (reloading) { e.preventDefault(); return }
  if (!reloadsForChunk(useUi.getState().page, e.payload)) return
  e.preventDefault()
  reloadTab()
})

/** The page's h1 (or main, for a page without one) takes focus on a route change, not on first load. Rendered inside the page's Suspense, so a lazy page is in the DOM first. */
let shownSlug: string | null = null
function RouteFocus({ slug }: { slug: string }) {
  // `slug` names the page plus what a click inside the page changes into another page (a tool, the phone's settings menu);
  // a chat id, a settings tab or a Library file is not part of it.
  useEffect(() => {
    painted('nav-painted')
    const prev = shownSlug
    shownSlug = slug
    if (prev === null || prev === slug) return
    const main = document.getElementById('main')
    if (!main || main.contains(document.activeElement)) return // the page already put focus somewhere (the composer)
    const target = main.querySelector<HTMLElement>('h1') ?? main
    target.tabIndex = -1
    target.classList.add('outline-none')
    target.focus({ preventScroll: true })
  }, [slug])
  return null
}


// ---------- hash routes: #/today, #/tools/shopify, #/skills/morning-check, #/memory/you, #/settings/team-audit, #/chats/all, #/chats/<id> ----------
// On a phone, #/settings alone is the settings menu, so Back from a settings page returns to it.
const toHash = (page: Page, appKey: string, setTab: string, chat: string, menu = false, skill = '', connect = '', memoryOf: string = 'team') =>
  '#/' + PAGE_SLUG[page] + (page === 'app' ? '/' + appKey : page === 'connect' ? '/connect' + (connect ? '/' + connect : '') : page === 'skill' ? '/' + skill : page === 'memory' ? (memoryOf === 'you' ? '/you' : '') : page === 'settings' ? (menu ? '' : '/' + setTab) : page === 'chats' ? '/' + encodeURIComponent(chat) : '')
const PAGE_LABEL: Record<Page, string> = { today: 'Today', library: 'Library', chats: 'Tasks', approvals: 'Approvals', routines: 'Routines', activity: 'Activity', apps: 'Connectors', app: 'Connectors', connect: 'Connectors', skills: 'Skills', skill: 'Skills', memory: 'Memory', usage: 'Usage', results: 'Results', settings: 'Settings' }
/** A link that names a page, tool or tab that doesn't exist lands where it did before, and says so. */
const notFound = (where: string) => useUi.getState().showToast(`That page doesn't exist. You're on ${where}.`, { icon: 'info', key: 'route-notice' })
const SETTINGS_DEFAULT = 'you-general'
/** A settings tab's label. */
const settingsLabel = (tab: string) => SETTINGS_PAGES.find(p => p.id === tab)?.label ?? 'Settings'
/** The hash names something (as opposed to an empty hash). */
const hasSlug = (hash: string) => hash.startsWith('#/') && !!hash.slice(2).split('/')[0]
/** `chat` is `all` (See all), `new` (a chat with nothing asked yet) or a chat id. */
type Route = Partial<{ page: Page; appKey: string; connectKey: string; skillKey: string; memoryOf: MemoryOf; toolTab: 'permissions'; setTab: string; chat: string; setMenu: boolean }>
/** A chat id as written in the hash: percent-encoded, like Copy link's URL. A malformed escape is read as typed, and names no chat. */
function chatIdFrom(raw: string | undefined): string | undefined {
  if (!raw) return raw
  try { return decodeURIComponent(raw) } catch { return raw }
}

/**
 * A route for the hash, or null for no hash or an unknown page. It reads no agent data, so it can run
 * before the first render. Unknown tools and tabs are caught at render (see `useHashRoute` and `App`).
 */
function fromHash(hash: string): Route | null {
  // Routes are "#/page". A plain anchor ("#main", the skip link's, opened in a new tab) names no page.
  if (!hash.startsWith('#/')) return null
  const [slug, rawSub, rawThird] = hash.replace(/^#\/?/, '').split('/')
  if (!slug) return null
  const sub = slug === 'chats' ? chatIdFrom(rawSub) : rawSub
  // `#/tools/connect` is the connect dialog, `#/tools/connect/<slug>` a connection already prepared.
  if (slug === 'tools' && sub === 'connect') return { page: 'connect', connectKey: rawThird ?? '' }
  if (slug === 'tools') return sub ? { page: 'app', appKey: sub } : { page: 'apps' }
  if (slug === 'skills') return sub ? { page: 'skill', skillKey: sub } : { page: 'skills' }
  if (slug === 'memory') return { page: 'memory', memoryOf: sub === 'you' ? 'you' : 'team' }
  if (slug === 'settings') return sub ? settingsRoute(sub) : { page: 'settings', setMenu: true }
  if (slug === 'chats') return sub ? { page: 'chats', chat: sub } : { page: 'chats' }
  const page = (Object.keys(PAGE_SLUG) as Page[]).find(p => PAGE_SLUG[p] === slug)
  return page ? { page } : null
}

/** Put a route into the UI state. `#/chats` and a chat id that doesn't exist open the newest chat (see `useHashRoute`). */
function applyRoute(r: Route, first: boolean) {
  const ui = useUi.getState()
  const { chat, ...rest } = r
  if (r.page !== 'chats') { ui.patch({ ...rest, ...(first ? {} : { openId: null, pop: null, sideOpen: false, traceId: null, editing: null }) }); return }
  // The first route goes through the same actions as a later one, so a chat's saved additions come out of the stash.
  if (!first) ui.patch({ traceId: null, editing: null })
  if (chat === 'all') ui.openChatList()
  else if (chat === 'new') { if (!(ui.page === 'chats' && ui.fresh && !ui.chatList)) ui.newChat() }
  else {
    const id = chat ?? defaultChatId(agent.read())
    if (id === null) ui.newChat() // no chats at all
    else ui.openChat(id) // the open chat just shows
  }
}

// Apply a deep link before the first render.
// The sign-in at a tool sends the browser back to /tools/<tool>?connected=1 (or ?connect_error=<code>): open that tool, say what
// happened from a closed list of lines, and drop the query from the address.
/** What the sign-in's return names for a connection by address: the callback's `connectorOf` of `mcp:<slug>`. */
const MCP_RETURN = 'mcp'
const connectReturn = parseConnectReturn(location.pathname, location.search)
// The return's own route wins over any hash in the same address: one consistent place, and the hash is rewritten to it.
// A tool connected by address comes back to `/tools/mcp`: the callback names a connector by what comes before the
// colon of its account id, so the slug is the one the connect dialog (or the tool's own page, for an Admin) left in the session
// before it went to sign in. A sign-in the connect dialog started opens the dialog again where the connection stands; one
// the tool's page started lands back on that page, which says what happens next, by who is looking.
const returnedTo = connectReturn?.key === MCP_RETURN ? takePending() : null
const toDialog = returnedTo !== null && takeDialogReturn(returnedTo)
// A sign-in a chat's connect card started goes back to that chat (a catalog tool: the card finishes it) or to the connect
// page's review (an address Inhouse doesn't know).
const fromChat = returnedTo ? chatConnectFor(returnedTo) : null
// A refused sign-in goes back to the connect dialog, which says why beside its "Sign in" step (a toast would pass unread).
const returnError = connectReturn?.error ?? null
const refused = returnError !== null && returnedTo !== null && fromChat?.kind !== 'catalog'
if (refused) rememberReturnRefusal({ slug: returnedTo, ...returnError })
const mcpRoute: Route = fromChat ? (fromChat.kind === 'catalog' ? { page: 'chats', chat: fromChat.chatId } : { page: 'connect', connectKey: fromChat.slug })
  : returnedTo ? (refused || toDialog ? { page: 'connect', connectKey: returnedTo } : { page: 'app', appKey: `mcp:${returnedTo}` }) : { page: 'apps' }
const returnRoute: Route | null = !connectReturn ? null : connectReturn.key === MCP_RETURN ? mcpRoute : connectReturn.key ? { page: 'app', appKey: connectReturn.key } : { page: 'apps' }
// The private link in Slack, or Slack's sign-in back from linking an account: Slack's page either way.
const slackArrival = connectReturn ? null : parseSlackArrival(location.pathname, location.search)
const initialRoute: Route | null = connectReturn ? returnRoute : slackArrival ? { page: 'app', appKey: SLACK_KEY } : fromHash(location.hash)
if (initialRoute) applyRoute(initialRoute, true)
if (connectReturn) {
  leaveSignInReturn(!returnRoute ? '#/tools' : returnRoute.page === 'app' ? `#/tools/${returnRoute.appKey}` : returnRoute.page === 'chats' ? `#/chats/${encodeURIComponent(returnRoute.chat!)}`
    : returnRoute.page === 'connect' ? `#/tools/connect/${returnRoute.connectKey}` : '#/tools')
  hashBar.adopt()
  // The dialog says what the return did itself (it opens on the connection), so only a return elsewhere gets the toast.
  if (!refused && !(toDialog && fromChat === null)) {
    const { text, error } = connectReturn
    if (text !== null) useUi.getState().showToast(text, { key: 'connect-return' })
    else if (error !== null) void returnWordsChunk.load().then(m => useUi.getState().showToast(m.returnLine(error), { icon: 'error', key: 'connect-return' }))
  }
}
if (slackArrival) {
  leaveSignInReturn(`#/tools/${SLACK_KEY}`)
  hashBar.adopt()
  const { outcome } = slackArrival
  if (outcome !== null) void slackWordsChunk.load().then(m => useUi.getState().showToast(m.linkEnded(outcome), { key: 'slack', ...(m.isLinked(outcome) ? {} : { icon: 'info', tier: 'error' }) }))
}
/** The first link named a page that doesn't exist: App says so once it has mounted. */
const bootUnknownPage = !initialRoute && hasSlug(location.hash)

const hashSync = createHashSync(hashBar, {
  toHash: p => toHash(p.page as Page, p.appKey, p.setTab, p.chatKey, p.menu, p.skillKey, p.connectKey, p.memoryOf), fromHash, takeReplaceEntry, fromMenuState: FROM_SETTINGS_MENU,
})

function useHashRoute() {
  const page = useUi(s => s.page)
  const appKey = useUi(s => s.appKey)
  const connectKey = useUi(s => s.connectKey)
  const skillKey = useUi(s => s.skillKey)
  const memoryOf = useUi(s => s.memoryOf)
  const setTab = useUi(s => s.setTab)
  const chatId = useUi(s => s.chatId)
  const chatList = useUi(s => s.chatList)
  const fresh = useUi(s => s.fresh)
  const started = useUi(s => s.started)
  // Only a phone shows the settings menu on its own; desktop always shows a page.
  const phone = useUi(s => s.phone)
  const setMenu = useUi(s => s.setMenu)
  const menu = phone && setMenu
  const data = useAgentData()
  const agentState = useAgentState()
  // Null while signing in: a workspace page's address waits for the person's role.
  const role = useSyncExternalStore(agent.subscribe, () => agent.me()?.role ?? null)
  const openKey = openChatKey({ fresh, chatId }, data)
  const chatKey = chatList ? 'all' : openKey ?? 'new'
  // Unknown also covers a deleted chat, and the newest sample chat (`#/chats`) once it was deleted.
  const ids = chatEntries(data, started, agentState).map(c => c.id)
  // The list is one page: a chat it lacks may be an older one. The thread reads it as it opens (a chat the address names is
  // stored until the server says otherwise: chat/notes.ts `chatSource`), and that one read is the look: found, it joins the
  // list; a 404 or a deleted chat marks it gone, and it is unknown. A failed read (offline) judges nothing.
  const looked = useUi(s => openKey !== null && s.history[openKey]?.gone === true)
  const chatUnknown = isChatUnknown({ page, chatList, openKey, ids, serverList: demo ? null : data.resources.chat.status, looked })
  const fallbackChat = newestChat(data, started, agentState)?.id ?? null
  const chatIsNew = started.some(c => c.id === chatKey)
  const skillKnown = !!skillBySlug(data, agentState, skillKey)
  const skillsStatus = data.resources.skills.status
  // The cleanups below judge the route the app is on; one that read a hash the person has since replaced must not rewrite it.
  // They stand aside while a newer hash waits, and run again (this tick) once the listener has read it.
  const [readTick, setReadTick] = useState(0)
  useEffect(() => {
    const apply = () => {
      const r = fromHash(location.hash)
      const ui = useUi.getState()
      hashBar.adopt()
      setReadTick(t => t + 1)
      if (r) { applyRoute(r, false); return }
      const named = hasSlug(location.hash)
      hashBar.replace(toHash(ui.page, ui.appKey, ui.setTab, ui.chatList ? 'all' : openChatKey(ui, agent.read()) ?? 'new', ui.phone && ui.setMenu, ui.skillKey, ui.connectKey, ui.memoryOf))
      if (named) notFound(ui.page === 'app' ? toolName(agent.read().tools, ui.appKey) ?? 'Connectors' : ui.page === 'settings' ? settingsLabel(ui.setTab) : PAGE_LABEL[ui.page])
    }
    window.addEventListener('hashchange', apply)
    // A hash changed before this listener existed (a link or Back while the loading screen showed, before the shell
    // mounted) has had its event already: read it now. Like the event, after this commit's effects, so the sync effect
    // below leaves that hash alone instead of putting the first route back.
    const missed = location.hash !== hashBar.written() ? setTimeout(apply) : undefined
    return () => { clearTimeout(missed); window.removeEventListener('hashchange', apply) }
  }, [])
  // A chat id that doesn't exist (a stale or typed link, a deleted chat, or a chat from before a reload) opens the newest
  // chat left, or a new chat when every chat was deleted, replacing the entry.
  useEffect(() => {
    if (chatUnknown && !hashBar.pending()) {
      // Said only for a link that named the chat, not for `#/chats` once the newest chat was deleted, nor for a chat
      // that exists but isn't in this scenario (First day or Loading picked from the demo switches).
      const named = fromHash(location.hash)?.chat
      if (named && named !== 'all' && named !== 'new' && (!agent.allChatIds().includes(named) || agent.getSnapshot().chatDeleted[named])) useUi.getState().showToast("That task isn't available. It may have been deleted.", { icon: 'info', key: 'route-notice' })
      hashBar.replace(toHash('chats', appKey, setTab, fallbackChat ?? 'new'))
      if (fallbackChat) useUi.getState().openChat(fallbackChat) // restores what was added to it, if anything
      else useUi.getState().newChat()
    }
  }, [chatUnknown, appKey, setTab, fallbackChat, readTick])
  useEffect(() => {
    if (hashBar.pending()) return
    // An unknown tool or settings tab (a stale or typed link) is replaced in place, so it adds no history entry.
    // Not before the tools read has answered: a link to a tool (the sign-in's return among them) is judged on what the
    // server says, not on the empty list the app starts with.
    if (page === 'app' && toolRoute(data.tools, appKey, data.resources.tools.status) === 'unknown') {
      hashBar.replace(toHash('apps', appKey, setTab, chatKey))
      useUi.getState().patch({ page: 'apps' })
      if (useUi.getState().removingTool !== appKey) notFound('Connectors')
      return
    }
    // An unknown skill likewise, once the skills themselves have loaded (the product reads them after the first paint,
    // and the app as a whole can be ready while they're still on their way). A read that failed says nothing about it: the
    // address stays, and Retry opens it.
    if (page === 'skill' && !skillKnown && skillsStatus === 'ready') {
      hashBar.replace(toHash('skills', appKey, setTab, chatKey))
      useUi.getState().patch({ page: 'skills' })
      notFound('Skills')
      return
    }
    if (page === 'settings' && !settingsTabs.includes(setTab)) {
      hashBar.replace(toHash('settings', appKey, SETTINGS_DEFAULT, chatKey))
      useUi.getState().patch({ setTab: SETTINGS_DEFAULT })
      notFound(settingsLabel(SETTINGS_DEFAULT))
      return
    }
    // A workspace page is an Admin's: a Member who follows a link to one lands on what they can read of it.
    if (page === 'settings' && tabFor(setTab, role) !== setTab) {
      const own = tabFor(setTab, role)
      hashBar.replace(toHash('settings', appKey, own, chatKey, menu))
      useUi.getState().patch({ setTab: own })
      return
    }
    if (chatUnknown) return // replaced above
    // The hash follows the app unless someone else just set one (see shell/route-sync.ts).
    hashSync.sync({ page, appKey, connectKey, skillKey, memoryOf, setTab, chatKey, menu, phone, chatIsNew, defaultChat: defaultChatId(data) })
  }, [page, appKey, connectKey, skillKey, skillKnown, skillsStatus, data.status, memoryOf, setTab, role, data.tools, data.resources.tools.status, chatKey, chatUnknown, chatIsNew, menu, phone, readTick])
}

/**
 * The app's frame and pages. `frame`: the first read (`meta`) is still loading in a browser that was signed in, so the
 * frame shows (the sidebar and top bar with their skeletons, the chat's skeleton or a page's) in place of the page, inert,
 * until the app knows who is signed in. Then the same Shell carries on with the page: nothing in the frame remounts.
 */
function Shell({ frame = false }: { frame?: boolean }) {
  useShortcuts()
  useEffect(() => {
    const go = () => { for (const load of PREFETCH) load().catch(() => {}) }
    if (typeof requestIdleCallback === 'function') { const id = requestIdleCallback(go, { timeout: 4000 }); return () => cancelIdleCallback(id) }
    const t = setTimeout(go, 2000)
    return () => clearTimeout(t)
  }, [])
  const page = useUi(s => s.page)
  // The demo's "View as": the screen starts again under the other view, so every list it read is read as that person.
  const viewAs = useUi(s => s.viewAs)
  // A list page reads its list again when it opens (state/page-reads.ts). Not the page the app starts on: the first reads cover it.
  // Compared with the start page, not "has this effect run": StrictMode runs it twice on mount in development.
  const startPage = useRef(page)
  const moved = useRef(false)
  useEffect(() => {
    // A link followed while the frame shows is still the page the app starts on: the first reads cover it.
    if (frame) { startPage.current = page; return }
    if (!moved.current && page === startPage.current) return
    moved.current = true
    readOnOpen(page, agent.refresh)
  }, [page, frame])
  // From the frame on, so a link straight to the Library doesn't wait for who is signed in before its first read leaves.
  useEffect(() => (page === 'library' ? agent.showLibrary() : undefined), [page])
  // The top of Recent tasks is read ahead once the chat list is in and the page is idle, so a tap, a shortcut or the search
  // opens those chats from memory as a resting pointer would.
  const chatsIn = useAgentData().resources.chat.status === 'ready'
  useEffect(() => {
    if (!chatsIn) return
    const go = () => {
      const ui = useUi.getState()
      ui.warmChats(chatEntries(agent.read(), ui.started, agent.getSnapshot()).filter(c => !c.pinned).slice(0, WARM_CHATS).map(c => c.id))
    }
    if (typeof requestIdleCallback === 'function') { const id = requestIdleCallback(go, { timeout: 4000 }); return () => cancelIdleCallback(id) }
    const t = setTimeout(go, 2000)
    return () => clearTimeout(t)
  }, [chatsIn])
  const appKey = useUi(s => s.appKey)
  const connectKey = useUi(s => s.connectKey)
  const shellData = useAgentData()
  // The speed marks (lib/marks.ts): the shell shows and every first read has settled (loaded or failed). The Library isn't
  // one of them: it's read when its page opens.
  const settled = Object.entries(shellData.resources).every(([list, r]) => list === 'library' || r.status !== 'loading')
  useEffect(() => { if (settled) painted('app-ready') }, [settled])
  const route = toolRoute(shellData.tools, appKey, shellData.resources.tools.status)
  const toolKnown = route === 'known'
  const skillKey = useUi(s => s.skillKey)
  const skill = skillBySlug(shellData, useAgentState(), skillKey)
  const phone = useUi(s => s.phone)
  const rail = useUi(isRail)
  const chatList = useUi(s => s.chatList)
  const traceId = useUi(s => s.traceId)
  const problemOpen = useUi(s => s.openId) !== null
  const helpOpen = useUi(s => s.pop) === 'help'
  const rulesOpen = useUi(s => s.pop) === 'rules'
  const demoOpen = useUi(s => s.demoOpen)
  const problemOpened = useOpenedOnce(problemOpen)
  const paletteOpen = useUi(s => s.palette)
  const paletteOpened = useOpenedOnce(paletteOpen)
  const chatId = useUi(s => s.chatId)
  const fresh = useUi(s => s.fresh)
  const chatBlank = useChatIsBlank()
  const mainRef = useRef<HTMLElement>(null)
  // The chat's side panel portals into its pane's slot, beside the page's column (Chats). At full screen it covers the
  // column, which is hidden and inert under it but kept as it is (the thread's place, a live answer).
  const [panelSlot, setPanelSlot] = useState<HTMLDivElement | null>(null)
  const panelShown = useUi(s => shownPanel(s) !== null)
  const panelFull = usePanelFull().full
  const setTab = useUi(s => s.setTab)
  const setMenu = useUi(s => s.setMenu)
  const tools = useAgentData().tools
  useHashRoute()

  // On load: a link to a page that doesn't exist says so.
  useEffect(() => {
    // A newer link followed while loading is judged by the hash sync itself.
    if (bootUnknownPage && !hashBar.pending()) notFound(PAGE_LABEL[useUi.getState().page])
  }, [])

  // Esc closes any panel, window or menu (the trace first, alone).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') useUi.getState().closeOverlays() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A file dropped outside a drop target is ignored, so the browser never leaves the app to open it (on any page).
  // The Composer takes its own drops and Settings' photo input its own picks; neither depends on this.
  useEffect(() => {
    const files = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')
    const stop = (e: DragEvent) => { if (files(e)) e.preventDefault() }
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => { window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop) }
  }, [])

  // Phone layout at 760 px and below: sidebar becomes a drawer.
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)')
    const on = () => {
      const { pop, patch } = useUi.getState()
      // The account menu opens from the drawer, so it goes with it.
      patch({ phone: mq.matches, sideOpen: false, ...(pop === 'me' ? { pop: null } : {}) })
    }
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])

  // The connect dialog sits over a page: the same screen, so it neither scrolls nor refocuses it.
  const connectOver = useConnectOver()
  const screenPage: Page = page !== 'connect' ? page : connectOver !== null ? 'app' : 'apps'
  useEffect(() => { mainRef.current?.scrollTo({ top: 0 }) }, [screenPage])

  // The tab's title names the page ("Usage · Inhouse"), a tool or a settings page by its own name.
  // Settings pages read "<Page> · Settings · Inhouse". A layout effect runs before RouteFocus's effect, so the title is
  // already the new page's when its h1 takes focus.
  const label = screenPage === 'app' ? toolName(tools, appKey) ?? 'Connectors' : page === 'connect' ? 'Add a connector' : page === 'skill' ? skill !== undefined ? skillTitle(skill) : 'Skills' : page === 'settings' ? (phone && setMenu ? 'Settings' : `${settingsLabel(settingsTabs.includes(setTab) ? setTab : SETTINGS_DEFAULT)} · Settings`) : PAGE_LABEL[page]
  useLayoutEffect(() => { document.title = `${label} · Inhouse` }, [label])
  const focusKey = PAGE_SLUG[screenPage] + (screenPage === 'app' ? (toolKnown ? `/${appKey}` : '') : page === 'skill' ? (skill ? `/${skillKey}` : '') : page === 'settings' && phone && setMenu ? '/menu' : '')

  // An unknown tool key shows the Tools list until `useHashRoute` has moved the route there.
  // While the tools are still being read, the tool page itself says so (it knows nothing of the key yet).
  const Screen = page === 'app' && route === 'unknown' ? Tools : page === 'skill' && !skill ? Skills : SCREENS[screenPage]
  const subKey = screenPage === 'app' ? appKey : page === 'connect' ? connectKey : page === 'skill' ? skillKey : page === 'settings' ? setTab : page === 'chats' ? (chatList ? 'all' : fresh ? 'new' : chatId ?? '') : ''
  // Full-shell Turrell Skyspace behind both the sidebar and main: hero on Today and blank New chat, softly quieted in an active chat, off on other pages.
  const plugins = isPluginsPage(page)
  const skyspace = page === 'today' || (page === 'chats' && !chatList && chatBlank) ? 'hero' : page === 'chats' && !chatList ? 'subtle' : null
  const skyspaceOffset = phone ? 'none' : rail ? 'rail' : 'full'
  return (
    <PanelSlot value={panelSlot}>
    <BannerSlot value={<Banner />}>
    {/* `isolation` here (not on main) keeps the Skyspace layer (zIndex -1) above the page colour and behind the sidebar and cards, while modals inside main still stack above the Sidebar. */}
    {/* The frame is inert: nothing in it acts before the app knows who is signed in (a wrong hint ends on the signed-out screen). */}
    <div inert={frame || undefined} aria-busy={frame || undefined} className="relative isolate flex h-dvh overflow-hidden bg-background">
      {skyspace && <SkyspaceBackground mode={skyspace} offset={skyspaceOffset} />}
      {/* First in the tab order: past the sidebar to the page (L18). An anchor's own jump would change the hash route. */}
      <a href="#main" onClick={e => { e.preventDefault(); mainRef.current?.focus() }}
        className="fixed top-2.5 left-2.5 z-dev rounded-lg bg-primary px-3.5 py-2 text-sm font-strong text-primary-foreground not-focus:sr-only">
        Skip to content
      </a>
      <AppSplit panel={panelShown} slot={setPanelSlot} column={
      // On desktop one hairline stands between the sidebar and the page (side-rule), and the top bar keeps the same 8px of air above it as the sidebar's head, so the mark and the page's title share a line.
      <div data-page-column inert={panelFull || undefined} className={cn('relative flex h-full min-w-0 flex-col', !phone && 'side-rule pt-2', panelFull && 'invisible')}>
        {/* The top bar is the banner landmark: a header outside main, so it stays put while main scrolls. On Today, Settings and
            the Plugins pages on a computer it floats over the page with no title (their own headers start at the top, as the
            approved boards draw them); only its buttons take the pointer. */}
        <div className={!phone && (page === 'today' || page === 'settings' || plugins) ? 'pointer-events-none absolute inset-x-0 top-2 z-raised [&_button]:pointer-events-auto' : 'flex-none'}><TopBar /></div>
        <main id="main" ref={mainRef} tabIndex={-1} className="relative flex min-h-0 flex-1 flex-col overflow-auto outline-none">
          {/* On a computer, Today shows the banner under its own header (TodayHeader). */}
          {/* On a Plugins page and in Settings the banner starts under the floating bar's buttons. */}
          {(phone || page !== 'today') && <div className={cn('flex-none', !phone && (plugins || page === 'settings') && 'not-empty:pt-14.5')}><Banner /></div>}
          {/* Chats, and on desktop Settings, the Library, Approvals and Today, fill what is left under the banner and scroll inside (their
              side menus and Today's docked composer stay put); other pages scroll in main. */}
          <div className={cn(page === 'chats' || (!phone && (page === 'settings' || page === 'library' || page === 'today' || page === 'approvals')) ? 'flex min-h-0 flex-1 basis-0 flex-col' : 'flex-none')}>
            {/* Keyed by page; the sub-key (tool, chat, settings tab) resets it too, so moving away clears an error screen.
                It sits outside Suspense, so a lazy screen that fails to load shows this screen's error, not the app's.
                The frame shows no page: the page's own loading shape where it has one (frame-page.tsx). */}
            {frame ? <FramePage page={page} chatList={chatList} fresh={fresh} /> : <RouteBoundary key={`${screenPage}|${viewAs}`} resetKey={subKey} name={PAGE_LABEL[page]}>
              <Suspense fallback={<PageFallback />}>
                <Screen />
                <RouteFocus slug={focusKey} />
              </Suspense>
            </RouteBoundary>}
          </div>
        </main>
      </div>
      } />
      {!frame && problemOpened && <OverlayBoundary name="problem" what="this problem" open={problemOpen} close={closeProblem}><Suspense fallback={null}><ProblemPanel /></Suspense></OverlayBoundary>}
      {!frame && traceId && <OverlayBoundary name="trace" what="the trace" open close={closeTrace}><Suspense fallback={null}><TraceWindow /></Suspense></OverlayBoundary>}
      {!frame && helpOpen && <OverlayBoundary name="help" what="help" open close={closePop}><Suspense fallback={null}><HelpWindow /></Suspense></OverlayBoundary>}
      {!frame && rulesOpen && <OverlayBoundary name="check-rules" what="the rules" open close={closePop}><Suspense fallback={null}><CheckRules /></Suspense></OverlayBoundary>}
      {!frame && paletteOpened && <OverlayBoundary name="palette" what="search" open={paletteOpen} close={closePalette}><Suspense fallback={null}><CommandPalette /></Suspense></OverlayBoundary>}
      <Toasts />
      {demoOpen && <Suspense fallback={null}><DevSwitcher /></Suspense>}
      <GooDefs />
    </div>
    </BannerSlot>
    </PanelSlot>
  )
}

// Read once, as the page loads: whether this browser was signed in (start-screen.ts), so the shell's frame stands in for
// the loading screen while the first read is in flight.
const shellFirst = demo === null && wasSignedIn()

/**
 * The product build shows one screen in place of the pages until its first read (`meta`) is in (start-screen.ts): while
 * it loads, the shell's frame in a browser that was signed in, else a neutral loading screen; then "You're not on this
 * team", the signed-out screen, or the load error with Retry. The demo has `demo` set and never shows them.
 */
export default function App() {
  const data = useAgentData()
  useEffect(() => { painted('app-shell') }, [])
  const screen = demo === null ? startScreen(data) : 'app'
  // Retry sets `meta` loading again: the load error stays up while it reads, with the last error's words and Retry
  // disabled, rather than flashing back to the initial loading screen.
  // `drawn`: the loading screen's logo finished drawing itself. It holds only straight into the app, where the logo then
  // moves to the sidebar (MarkFlight): any other screen in between drops it.
  const [last, setLast] = useState<{ screen: StartScreen; error?: AgentErrorCode; drawn?: boolean }>({ screen })
  const onDrawn = useCallback(() => setLast(l => ({ ...l, drawn: true })), [])
  const retrying = screen === 'not-connected' && last.screen === 'load-error'
  const shown = retrying ? 'load-error' : screen
  const error = retrying ? last.error : data.resources.meta.error
  if (shown !== last.screen || error !== last.error) setLast({ screen: shown, error, drawn: last.drawn && shown === 'app' })
  useEffect(() => { if (demo === null) noteStartScreen(shown) }, [shown])
  // Signed out or off the team: the saved chat list goes with the hint (a 401 already removed it as it came in).
  useEffect(() => { if (shown === 'signed-out' || shown === 'not-on-team') forgetChatSnapshot() }, [shown])
  if (shown === 'not-on-team') return <Suspense fallback={null}><NotOnTeam /></Suspense>
  if (shown === 'signed-out') return <SignedOut />
  if (shown === 'load-error') return <StartError error={error} retrying={retrying} />
  // The frame and the app are one Shell in one place, so the app takes over the frame without remounting it.
  const frame = shown === 'not-connected'
  if (frame && !shellFirst) return <NotConnected onDrawn={onDrawn} />
  return <><Shell frame={frame} />{last.drawn && <MarkFlight />}</>
}
