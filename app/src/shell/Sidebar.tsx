import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { userName } from '../state/derive'
import { chatAnswering, chatEntries, openChatKey, useCtx, useUi } from '../state/store'
import { cn } from '@/lib/utils'
import { Avatar, Button, CountBadge, Icon, IconButton, InhouseMark, NavItem } from '../ui'
import { AccountMenu, Notifications, usePanels } from '../overlays/Menus'
import { useAsksCount, useWaiting, useWaitingChats } from './asks-count'
import { useUnread } from '../state/unread'
import { agent, demo } from '../agent'
import { dropOtherMembersSnapshot, paintedChats, saveChatSnapshot, SNAPSHOT_MAX } from '../state/chat-snapshot'
import { ChatRow, ChatRowsLoading } from '../ui/chat'
import { intent } from '../lib/intent'
import { preloadPage } from './page-chunks'
import { itemOf, mac, SHORTCUTS, SIDEBAR } from './nav'
import { isRail } from './rail'
import { HiddenMarks, SideGroupHeading, SideGroupRows, useSideFold } from './side-group'
import { rowMark } from '../ui/chat-row-state'
import type { NavDef } from './nav'
import { TAP } from '../ui/fields'

// The account row while its menu is open: it holds its hover look (open is hover, never selected).
const OPEN_ROW = 'data-[state=open]:bg-side-hover data-[state=open]:text-foreground'

const closeDrawer = () => useUi.getState().patch({ sideOpen: false })

/** The notifications bell, beside Search: its pop-up opens from it, and its count badge sits on its corner. */
function Bell({ rail, className }: { rail?: boolean; className?: string }) {
  const pop = useUi(s => s.pop)
  const phone = useUi(s => s.phone)
  const unread = useSyncExternalStore(agent.subscribe, agent.listNotifications).filter(n => n.unread).length
  return (
    <div className={cn('relative flex-none', className)}>
      <Notifications side={rail ? 'right' : 'bottom'}>
        <IconButton icon="notifications" label={unread ? `Notifications, ${unread} unread` : 'Notifications'} tip="Notifications" variant="chrome" size={20} tipSide={rail ? 'right' : undefined}
          aria-expanded={pop === 'notif'} className={cn('aria-expanded:bg-accent', phone && TAP)} />
      </Notifications>
      <CountBadge count={unread} max={9} className="pointer-events-none absolute -top-0.5 -right-0.5 h-4.5 min-w-4.5 border-hairline border-background px-1" />
    </div>
  )
}

/**
 * The sidebar has no surface of its own on desktop: it sits on the page's wall behind one hairline (App's `side-rule`).
 * Its header holds the mark and name, then Search and the bell; under it, New Task as a soft button. A hovered row takes
 * the sidebar's hover step and the selected row (a page, the open task, the account row) a soft fill one step stronger
 * (NavItem's `side`). The other rows wait a step quieter until the pointer or the keyboard is in the sidebar
 * (`group/side`, NavItem's and ChatRow's `hush`). The phone drawer is the same rows on a card, never quiet (no hover).
 *
 * The `<aside>` fills the split's first pane, whose width eases on a collapse (shell/split.tsx). Inside it one scroller holds the rows at
 * the column's final width, so an expand reveals them without reflow, and a scrollbar that takes room narrows the rows
 * instead of covering them. Recent tasks lists every chat the app has read (the chat list's first page), so the rows fill
 * the sidebar and scroll under its heading, with See all at their end; everything above them (the name, New Task, the
 * pages, Pinned) stays put, and the account row sits under the scroller, always in view. Pinned and Recent Tasks each fold
 * under their heading (side-group.tsx).
 */
export function Sidebar() {
  const ctx = useCtx()
  const page = useUi(s => s.page)
  const fresh = useUi(s => s.fresh)
  const chatId = useUi(s => s.chatId)
  const chatList = useUi(s => s.chatList)
  const started = useUi(s => s.started)
  const phone = useUi(s => s.phone)
  const sideOpen = useUi(s => s.sideOpen)
  // Only the phone's drawer opens with `sideOpen`.
  const panels = usePanels(phone && sideOpen, 'the menu', closeDrawer)
  const runs = useUi(s => s.runs)
  const views = useUi(s => s.views)
  // The icon rail is desktop only: the phone drawer always shows the full sidebar.
  const rail = useUi(isRail)
  // Windows portal to body and center in the room right of the sidebar: tell them how wide it is (index.css, --app-side-offset).
  const side = phone ? 'none' : rail ? 'rail' : 'full'
  useLayoutEffect(() => {
    document.documentElement.dataset.side = side
    return () => { delete document.documentElement.dataset.side }
  }, [side])
  const { go, newChat, openChat, openChatList, patch, toggleSidebar } = useUi.getState()
  // A blank new chat is New Task's page: the button is selected.
  const newChatOpen = page === 'chats' && !chatList && fresh
  // Whether the rows go on under the account row: then a divider shows between them, so the last row seen isn't cut
  // by nothing. Read after every render (a chat added) and when the sidebar's height changes.
  const scroller = useRef<HTMLDivElement>(null)
  const [under, setUnder] = useState(false)
  const measure = useCallback(() => {
    const el = scroller.current
    if (el) setUnder(el.scrollTop + el.clientHeight < el.scrollHeight - 1)
  }, [])
  useLayoutEffect(measure)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    // The rows' box too: a fold changes their height, not the scroller's.
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [measure, rail])
  // The rail and the full sidebar are different trees, so the collapse button is a new element after a click on it:
  // focus moves to the new one. The shortcut doesn't move focus.
  const refocusToggle = useRef(false)
  useLayoutEffect(() => {
    if (!refocusToggle.current) return
    refocusToggle.current = false
    // preventScroll: mid-expand the button is still past the column's edge, and scrolling to it would slide the rows in.
    document.querySelector<HTMLElement>('#sidebar [data-sidebar-toggle]')?.focus({ preventScroll: true })
  }, [rail])
  // Desktop only: on a phone the drawer closes instead, and the top bar's menu button opens it.
  const toggle = (
    <IconButton data-sidebar-toggle icon="side_panel" label="Sidebar" tip={rail ? 'Expand sidebar' : 'Collapse sidebar'}
      tipSide={rail ? 'right' : undefined} shortcut={SHORTCUTS.sidebar} variant="chrome" size={20} aria-expanded={!rail} aria-controls="sidebar" className="hover:bg-side-hover hover:text-foreground"
      onClick={() => { refocusToggle.current = true; toggleSidebar() }} />
  )
  const activeKey = itemOf(page)
  // The agent's actions and questions waiting on this person count too, so a card never waits unseen: this keeps their
  // lists current, and `useWaiting` reads the number.
  useAsksCount()
  const { count } = useWaiting(ctx)
  const waitingChats = useWaitingChats()
  const unread = useUnread()
  const pinnedFold = useSideFold('pinned')
  const recentFold = useSideFold('recent')

  // The account row is selected on Settings and on Usage, which its menu opens.
  const meActive = page === 'settings' || page === 'usage' || page === 'activity'
  const name = userName(ctx)
  /** One nav row: Approvals carries its waiting count. */
  const navItem = (n: NavDef, rail: boolean) => {
    const active = activeKey === n.key
    const showCount = n.key === 'approvals' && count > 0
    return <NavItem key={n.key} side hush={!phone} rail={rail} icon={n.icon} label={n.label} active={active} onClick={() => go(n.key)} {...intent(() => preloadPage(n.key))}
      count={showCount ? count : undefined} countLabel={`${count} waiting`} />
  }
  const openChatId = openChatKey({ fresh, chatId }, ctx.data)
  // The chat list is still being read (a reload, a first visit): once `/api/me` has named the member, Recent tasks shows the
  // list the last load read for them (a snapshot of ids and titles, state/chat-snapshot.ts) or, with none, holds quiet rows
  // where the tasks will be, and no row at all until the list is in, so the rows paint once, in their final order. The
  // live list replaces the snapshot when it lands. Before the member is known (the shell's frame on a reload, App.tsx)
  // only the quiet rows show: a saved list or a started chat may be another member's until then (state/store-session.ts).
  // The chats started in this browser wait for the list too: mixed in early, they showed other titles and moved as the
  // server's rows sorted in around them. The demo keeps no snapshot: its list is local.
  const list = ctx.data.resources.chat.status
  const listLoading = list === 'loading' || ctx.data.resources.meta.status === 'loading'
  // The Pinned group arrives with the list: while it loads, its height is held with quiet rows for the last count read
  // here (the same label and row heights), so Recent tasks doesn't move when the pins land.
  const member = ctx.data.resources.meta.status === 'ready' && ctx.data.meta.currentUser.id
  const saved = useMemo(() => (listLoading && demo === null && member ? paintedChats(member) : []), [listLoading, member])
  const chats = listLoading ? saved : chatEntries(ctx.data, started, ctx.agent)
  const pinned = chats.filter(c => c.pinned)
  // All tasks and a search read the pages past the first into the same list; here it stays the newest ones, and the open task.
  const recent = chats.filter(c => !c.pinned).filter((c, i) => i < SNAPSHOT_MAX || c.id === openChatId)
  // The count is "member|pins" in one key, never a title; another member's holds none, and the frame (member unknown) trusts it.
  // Only a list that was read counts: one that failed (offline) shows no pins, and saving that would drop the next hold.
  const [who, pinCount] = (localStorage.getItem('inhouse.ui.pins') ?? '|0').split('|')
  const heldPins = listLoading && saved.length === 0 && (!member || member === who) ? +pinCount : 0
  const listRead = list === 'ready'
  useLayoutEffect(() => { if (listRead && member) localStorage.setItem('inhouse.ui.pins', `${member}|${pinned.length}`) }, [member, pinned.length, listRead])
  // What the next load paints: the list as read and shown, only the chats the server lists (not one started here and not
  // yet created), by the member it was read for.
  const listed = new Set(ctx.data.chat.chats.map(c => c.id))
  const kept = demo === null && listRead && member ? chats.filter(c => listed.has(c.id)).slice(0, SNAPSHOT_MAX) : null
  const keptSig = kept && JSON.stringify([member, kept.map(c => [c.id, c.title, c.at.ms, !!c.pinned])])
  const lastKept = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!kept || !member || keptSig === lastKept.current) return
    lastKept.current = keptSig
    saveChatSnapshot(member, kept)
  })
  // Someone else signing in on this browser: the list saved for the last member goes.
  useLayoutEffect(() => { if (demo === null && member) dropOtherMembersSnapshot(member) }, [member])
  // The store's own action as every row's handler: a row's props stay equal while another chat streams, so it doesn't redraw.
  const chatRow = (c: (typeof chats)[number]) => (
    <ChatRow key={c.id} chat={c} open={page === 'chats' && !chatList && openChatId === c.id}
      running={chatAnswering({ runs, views }, c.id)} needsYou={waitingChats.has(c.id)} unread={unread.has(c.id)} onClick={openChat} />
  )
  const needsHidden = recent.filter(c => waitingChats.has(c.id)).length
  // By the rows' own rule, so the dot stands for a row that would show one.
  const unreadHidden = recent.some(c => rowMark({ needsYou: waitingChats.has(c.id), running: chatAnswering({ runs, views }, c.id),
    unread: unread.has(c.id) && !(page === 'chats' && !chatList && openChatId === c.id) }) === 'unread')
  // Settings is the account menu's: its chunk loads on the account row's intent.
  const settingsAhead = intent(() => preloadPage('settings'))

  // Collapsed on desktop: an icon rail with the same items, each named in a tooltip. Its icons sit where the full
  // sidebar's do (12px in, on one axis with the mark and the nav icons), so on a collapse they hold their place while
  // the column narrows.
  if (rail) return (
    <aside id="sidebar" aria-label="Sidebar" className="group/side relative z-sidebar flex h-full w-full flex-col overflow-hidden">
      <div className="box-border flex min-h-0 w-sidebar-rail flex-1 flex-col items-start gap-px overflow-x-hidden overflow-y-auto pt-2 pb-3 pl-3">
      <span className="ml-2.25 flex h-14.5 flex-none items-center">
        <InhouseMark size={26} landing className="-m-0.5" />
      </span>
      {/* New Task first, as in the full sidebar; Search and the bell under it. */}
      <IconButton data-new-chat icon="add" label="New Task" shortcut={SHORTCUTS.newChat} size={20} onClick={() => newChat()} variant="chrome" aria-current={newChatOpen ? 'page' : undefined} className={cn('mt-1.75 ml-1', newChatOpen && 'bg-fill-hover')} />
      <IconButton icon="search" label="Search" shortcut={SHORTCUTS.palette} size={20} onClick={() => patch({ palette: true })} variant="chrome" className="mt-1 ml-1" />
      <Bell rail className="mt-1 ml-1" />
      <nav aria-label="Main" className="mt-4.5 flex flex-col items-center gap-px">
        {SIDEBAR.map(n => navItem(n, true))}
      </nav>
      <div className="grow shrink-0 basis-3" />
      <div className="flex flex-none flex-col items-center gap-1.5">
        {toggle}
        <AccountMenu>
          <NavItem side hush rail tone="quiet" label={name} tip={name} aria-label={`${name}, account and settings`} active={meActive} className={OPEN_ROW} {...settingsAhead}
            leading={<Avatar who={ctx.data.meta.currentUser.id} size={24} fontSize={10} cssInitials />} />
        </AccountMenu>
      </div>
      </div>
    </aside>
  )

  // A quiet text control (See all): with the rows, it waits a step quieter.
  const hushed = phone ? '' : 'text-foreground-3 transition-colors group-hover/side:text-foreground group-has-focus-visible/side:text-foreground'
  const aside = (
      <aside id="sidebar" aria-label="Sidebar" className={cn('group/side relative box-border flex flex-col overflow-hidden',
        phone ? 'side-on-card my-2.5 mr-0 ml-2.5 min-h-0 w-sidebar flex-1 rounded-2xl border border-border bg-card shadow-float' : 'z-sidebar h-full w-full')}>
        {/* The drawer's card has a border, so its column takes the room the card leaves. The column itself scrolls only
            when what stays put is taller than the window (many pins on a short screen). */}
        <div className={cn('box-border flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-3 pt-2', phone ? 'w-full' : 'w-sidebar')}>
        {/* The mark sits on the nav icons' axis with the name on its line, level with the top bar's title; the subtitle
            hangs under the name, on the labels' line. Search and the bell sit on the name's line, at its end. */}
        <div className="mt-0.75 flex-none pl-2.25">
          <div className="flex h-9 items-center gap-2.5">
            <InhouseMark size={26} landing className="-m-0.5" />
            <div className="min-w-0 flex-1 truncate text-base font-semibold tracking-card">Inhouse</div>
            <IconButton icon="search" label="Search" shortcut={SHORTCUTS.palette} size={20} onClick={() => patch(phone ? { sideOpen: false, palette: true } : { palette: true })} variant="chrome" className={cn('-mr-1', phone && TAP)} />
            <Bell />
          </div>
          {/* One line's height (1lh, as a name takes) while the name isn't read yet (the shell's frame), so the rows under it don't move when it comes. */}
          <div className="-mt-1.5 h-lh truncate pl-8 text-xs text-muted-foreground">{ctx.data.meta.brand.name}</div>
        </div>

        {/* New Task: a soft button, full width; its 1px border plus 9px puts the glyph on the nav icons' axis. Its keys show
            only while the pointer is on it or a keyboard focus ring is (`group/new`). */}
        <button type="button" data-new-chat aria-current={newChatOpen ? 'page' : undefined} aria-keyshortcuts={SHORTCUTS.newChat.aria} onClick={() => newChat()}
          className={cn('group/new mt-3 mb-2 flex h-9 w-full flex-none items-center gap-2.75 rounded-lg border border-border px-2.25 text-left text-base font-book text-foreground transition-colors',
            newChatOpen ? 'bg-fill-hover' : 'bg-card hover:bg-accent', phone && TAP)}>
          <span className="flex w-5 flex-none justify-center"><Icon name="add" size={20} /></span>
          <span className="min-w-0 flex-1 truncate">New Task</span>
          {!phone && (
            <span aria-hidden="true" data-new-chat-keys className={cn('invisible text-xs text-muted-foreground group-hover/new:visible group-focus-visible/new:visible', mac && 'inline-flex items-center gap-0.75')}>
              {mac ? <><span>⌘</span><span>⇧</span><span>O</span></> : SHORTCUTS.newChat.label}
            </span>
          )}
        </button>

        <nav aria-label="Main" className="flex flex-none flex-col gap-px">
          {SIDEBAR.map(n => navItem(n, false))}
        </nav>

        {(pinned.length > 0 || heldPins > 0) && (
          <div role="group" aria-labelledby="side-pinned" className="flex flex-none flex-col">
            <SideGroupHeading group="pinned" labelId="side-pinned" label="Pinned" open={pinnedFold.open} onToggle={pinnedFold.toggle} phone={phone} />
            <SideGroupRows group="pinned" open={pinnedFold.open}>
              {heldPins ? <ChatRowsLoading count={heldPins} /> : pinned.map(chatRow)}
            </SideGroupRows>
          </div>
        )}
        {/* No tasks yet (day one, or every one deleted): no heading over an empty list. A list that couldn't be read is not
            one, so it says so. */}
        {(chats.length > 0 || list === 'error' || listLoading) && (
          <SideGroupHeading group="recent" label="Recent Tasks" open={recentFold.open} onToggle={recentFold.toggle} phone={phone} empty={chats.length === 0 && !listLoading}
            summary={<HiddenMarks unread={unreadHidden} needs={needsHidden} />} />
        )}
        {/* Only the tasks scroll, under their heading; at least a few rows' room before the column itself scrolls. */}
        <div ref={scroller} data-side-scroll onScroll={measure} className={cn('-mx-3 box-border flex flex-1 flex-col overflow-x-hidden overflow-y-auto px-3 pb-3', recentFold.open && (chats.length > 0 || listLoading) ? 'min-h-30' : 'min-h-0')}>
        <div className="flex flex-none flex-col">
        {list === 'error' && (
          <div role="status" className="flex items-center gap-1.5 pl-2.5 text-sm text-muted-foreground">
            Couldn't load your tasks.
            <Button variant="link" size="sm" onClick={() => { agent.retry('chat').catch(() => {}) }}>Retry</Button>
          </div>
        )}
        {(chats.length > 0 || listLoading) && <SideGroupRows group="recent" open={recentFold.open}>
        <div role="group" aria-label="Recent Tasks" className="flex flex-none flex-col">{recent.map(chatRow)}</div>
        {listLoading && saved.length === 0 && <ChatRowsLoading />}
        {/* At the list's end, on the titles' line: the Tasks page, with search and every task past these. */}
        {!listLoading && <Button variant="link" size="sm" data-chat-fallback className={cn('mt-0.5 h-8 flex-none self-start px-2.5 text-xs font-medium', !(page === 'chats' && chatList) && hushed)} aria-current={page === 'chats' && chatList ? 'page' : undefined} onClick={openChatList}>See all</Button>}
        </SideGroupRows>}
        </div>
        </div>
        </div>

        {/* Under the scroller, so it stays in view however long the list: the account row and on desktop the collapse button. */}
        <div data-side-foot={under ? 'under' : undefined} className={cn('box-border flex flex-none items-center gap-1 border-t border-transparent pt-1 pr-4 pb-3 pl-3 transition-colors data-side-foot:border-divider', phone ? 'w-full' : 'w-sidebar')}>
          <AccountMenu>
            <NavItem side hush={!phone} tone="quiet" avatar label={name} aria-label={`${name}, account and settings`} active={meActive} className={cn(OPEN_ROW, 'min-w-0 flex-1')} {...settingsAhead} leading={<Avatar who={ctx.data.meta.currentUser.id} size={24} fontSize={10} cssInitials />}
              trailing={phone && <Icon name="unfold_more" size={16} className="text-faint" />} />
          </AccountMenu>
          {!phone && toggle}
        </div>
      </aside>
  )

  // On a desktop it is the split's first pane (shell/split.tsx), which sizes it and holds the handle on its edge.
  if (!phone) return aside
  return panels && <panels.Drawer open={sideOpen}>{aside}</panels.Drawer>
}
