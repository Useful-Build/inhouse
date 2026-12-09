import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { STAGE_TAGS, stageLocked, userName } from '../state/derive'
import { chatAnswering, chatEntries, openChatKey, useCtx, useUi } from '../state/store'
import { cn } from '@/lib/utils'
import { Avatar, Button, Icon, IconButton, InhouseMark, NavItem } from '../ui'
import { keepForToast } from '../ui/dialogs'
import { AccountMenu } from '../overlays/Menus'
import { useAsksCount, useWaiting } from './asks-count'
import { ChatRow } from '../ui/chat'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { AGENT, DAILY, mac, SHORTCUTS } from './nav'
import type { NavDef } from './nav'
import { TAP } from '../ui/fields'

// The account row while its menu is open: it holds its hover look (open is hover, never selected).
const OPEN_ROW = 'data-[state=open]:bg-side-hover data-[state=open]:text-foreground'

/**
 * Tells the marker where the selected row is (`side-marker` in index.css draws the line there). With no selected row
 * (See all, a page the sidebar doesn't list) the line is off.
 * The line glides only between two placed rows. Its first place, its place after being off and its place while the rows
 * scroll (`snap`) are set with no transition (`data-ready` off), so it never slides in from the top or lags a scroll.
 */
function placeMarker(el: HTMLElement, snap = false) {
  const box = el.parentElement
  if (!box) return
  // The open chat by its row, not its button: while its title is being renamed the button isn't there.
  const row = box.querySelector<HTMLElement>('[aria-current="page"]:not([data-chat-fallback], [data-chat-open]), [data-chat-row][data-current]')
  // A row in the scroller counts only as far as it shows there: scrolled out of it, the line never sits on the account
  // row pinned below.
  const b = box.getBoundingClientRect(), r = row?.getBoundingClientRect()
  const view = row?.closest('[data-side-scroll]')?.getBoundingClientRect()
  const top = r && view ? Math.max(r.top, view.top) : r?.top ?? 0
  const bottom = r && view ? Math.min(r.bottom, view.bottom) : r?.bottom ?? 0
  // The line is 14px shorter than its row (side-marker in index.css): less than that showing, and it's off.
  if (!row || bottom - top <= 14) { el.dataset.off = ''; delete el.dataset.ready; return }
  if (snap) delete el.dataset.ready
  el.style.setProperty('--side-marker-y', `${top - b.top - box.clientTop}px`)
  el.style.setProperty('--side-marker-h', `${bottom - top}px`)
  delete el.dataset.off
  if (el.dataset.ready === undefined) {
    // Reading its box applies the place above while the transition is still off; then the next change glides.
    el.getBoundingClientRect()
    el.dataset.ready = ''
  }
}

/**
 * The sidebar has no surface of its own on desktop: it sits on the page's wall behind one hairline (App's `side-rule`).
 * The selected row (a page, the open chat, the account row) turns to ink, and one marker, a short ink line on the
 * sidebar's edge, glides to it. The other rows wait a step quieter until the pointer or the keyboard is in the sidebar
 * (`group/side`, NavItem's and ChatRow's `hush`). The phone drawer is the same rows on a card, never quiet (no hover).
 *
 * The `<aside>` fills the split's first pane, whose width eases on a collapse (shell/split.tsx). Inside it one scroller holds the rows at
 * the column's final width, so an expand reveals them without reflow, and a scrollbar that takes room narrows the rows
 * instead of covering them. Recent chats lists every chat the app has read (the chat list's first page), so the rows fill
 * the sidebar and scroll in it, with See all at their end; the account row sits under the scroller, always in view. The
 * marker sits on the column's own edge, so it rides that edge through a collapse; it is placed again as the rows scroll.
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
  const runs = useUi(s => s.runs)
  const views = useUi(s => s.views)
  // The icon rail is desktop only: the phone drawer always shows the full sidebar.
  const rail = useUi(s => s.sideCollapsed) && !phone
  // Windows portal to body and center in the room right of the sidebar: tell them how wide it is (index.css, --app-side-offset).
  const side = phone ? 'none' : rail ? 'rail' : 'full'
  useLayoutEffect(() => {
    document.documentElement.dataset.side = side
    return () => { delete document.documentElement.dataset.side }
  }, [side])
  const { go, newChat, openChat, openChatList, patch, toggleSidebar } = useUi.getState()
  // A blank new chat is the New chat row's page: the row is selected, and the marker glides to it.
  const newChatOpen = page === 'chats' && !chatList && fresh
  // The marker's line. It mounts with its tree (the rail, the full sidebar, or the drawer's content a commit after the
  // drawer opens), so the ref places it then and watches the sidebar's size; every render places it again, since the
  // selected row may have changed or moved (a chat pinned, a group added); a scroll of the rows places it too.
  const marker = useRef<HTMLElement | null>(null)
  const markerRef = useCallback((el: HTMLElement | null) => {
    marker.current = el
    const box = el?.parentElement
    if (!el || !box) return
    placeMarker(el)
    const ro = new ResizeObserver(() => placeMarker(el))
    ro.observe(box)
    return () => { ro.disconnect(); marker.current = null }
  }, [])
  useLayoutEffect(() => { if (marker.current) placeMarker(marker.current) })
  const line = <i ref={markerRef} aria-hidden="true" className="side-marker data-off:opacity-0" />
  const follow = () => { if (marker.current) placeMarker(marker.current, true) }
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
    return () => ro.disconnect()
  }, [measure, rail])
  // The phone drawer opens with focus on itself, so no row shows a focus ring until someone tabs.
  const drawer = useRef<HTMLDivElement>(null)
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
    <IconButton data-sidebar-toggle icon={rail ? 'left_panel_open' : 'left_panel_close'} label="Sidebar" tip={rail ? 'Expand sidebar' : 'Collapse sidebar'}
      tipSide={rail ? 'right' : undefined} shortcut={SHORTCUTS.sidebar} variant="chrome" size={18} aria-expanded={!rail} aria-controls="sidebar"
      onClick={() => { refocusToggle.current = true; toggleSidebar() }} />
  )
  const activeKey = page === 'app' || page === 'connect' ? 'apps' : page === 'skill' ? 'skills' : page
  // The agent's actions and questions waiting on this person count too, so a card never waits unseen.
  const asks = useAsksCount()
  const { count } = useWaiting(ctx)

  // The account row is selected on Settings and on Usage, which its menu opens.
  const meActive = page === 'settings' || page === 'usage'
  const name = userName(ctx)
  /** One nav row: a stage locks it (with its tag), and Approvals carries its waiting count. */
  const navItem = (n: NavDef, rail: boolean) => {
    const locked = stageLocked(ctx, n.need), active = activeKey === n.key
    const showCount = n.key === 'approvals' && (locked ? asks > 0 : count > 0)
    return <NavItem key={n.key} marked hush={!phone} rail={rail} icon={n.icon} label={n.label} active={active} locked={locked} onClick={() => go(n.key)}
      count={showCount ? (locked ? asks : count) : undefined} countLabel={`${locked ? asks : count} waiting`} tag={locked ? STAGE_TAGS[n.need] : undefined} />
  }
  const openChatId = openChatKey({ fresh, chatId }, ctx.data)
  const chats = chatEntries(ctx.data, started, ctx.agent)
  const pinned = chats.filter(c => c.pinned)
  const recent = chats.filter(c => !c.pinned)
  const chatRow = (c: (typeof chats)[number]) => (
    <ChatRow key={c.id} chat={c} open={page === 'chats' && !chatList && openChatId === c.id}
      running={chatAnswering({ runs, views }, c.id)} onClick={() => openChat(c.id)} />
  )

  // Collapsed on desktop: an icon rail with the same items, each named in a tooltip. Its icons sit where the full
  // sidebar's do (12px in, on one axis with the mark, Search and New chat), so on a collapse they hold their place
  // while the column narrows.
  if (rail) return (
    <aside id="sidebar" aria-label="Sidebar" className="group/side relative z-sidebar flex h-full w-full flex-col overflow-hidden">
      {line}
      <div onScroll={follow} className="box-border flex min-h-0 w-sidebar-rail flex-1 flex-col items-start gap-px overflow-x-hidden overflow-y-auto pt-2 pb-3 pl-3 scrollbar-soft">
      <span className="ml-2.25 flex h-14.5 flex-none items-center">
        <InhouseMark size={22} />
      </span>
      {/* New chat first, as in the full sidebar; Search under it. */}
      <IconButton data-new-chat icon="edit_square" label="New chat" shortcut={SHORTCUTS.newChat} size={18} onClick={() => newChat()} variant="chrome" aria-current={newChatOpen ? 'page' : undefined} className="mt-1.75 ml-1" />
      <IconButton icon="search" label="Search" shortcut={SHORTCUTS.palette} size={20} onClick={() => patch({ palette: true })} variant="chrome" className="mt-1 ml-1" />
      <nav aria-label="Main" className="mt-4.5 flex flex-col items-center gap-px">
        {DAILY.map(n => navItem(n, true))}
        <div role="group" aria-label="Inhouse agent" className="mt-1.5 flex flex-col items-center gap-px border-t border-divider pt-1.5">
          {AGENT.map(n => navItem(n, true))}
        </div>
      </nav>
      <div className="grow shrink-0 basis-3" />
      <div className="flex flex-none flex-col items-center gap-1.5">
        {toggle}
        <AccountMenu>
          <NavItem marked hush rail tone="quiet" label={name} tip={name} aria-label={`${name}, account and settings`} active={meActive} className={OPEN_ROW}
            leading={<Avatar who={ctx.data.meta.currentUser.id} size={24} fontSize={10} cssInitials />} />
        </AccountMenu>
      </div>
      </div>
    </aside>
  )

  // A group's label. Its box has a set height, so the rows under it don't move when its font arrives (the marker is
  // placed from where the rows are).
  const label = 'mono-label box-border flex h-10.75 flex-none items-end px-2.5 pb-1.5'
  // A quiet text control (See all): with the rows, it waits a step quieter.
  const hushed = phone ? '' : 'text-foreground-3 transition-colors group-hover/side:text-foreground group-has-focus-visible/side:text-foreground'
  const aside = (
      <aside id="sidebar" aria-label="Sidebar" className={cn('group/side relative box-border flex flex-col overflow-hidden',
        phone ? 'side-on-card my-2.5 mr-0 ml-2.5 min-h-0 w-sidebar flex-1 rounded-2xl border border-border bg-card shadow-float' : 'z-sidebar h-full w-full')}>
        {line}
        {/* The drawer's card has a border, so its scroller takes the room the card leaves. */}
        <div ref={scroller} data-side-scroll onScroll={() => { follow(); measure() }} className={cn('box-border flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-3 pt-2 pb-3 scrollbar-soft', phone ? 'w-full' : 'w-sidebar')}>
        {/* As tall as the top bar and level with it. The mark sits on the nav icons' axis and the name starts on the labels' line. */}
        <div className="flex h-14.5 flex-none items-center gap-2.5 pr-1 pl-2.25">
          <InhouseMark size={22} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold tracking-card">Inhouse</div>
            <div className="truncate text-xs text-muted-foreground">{ctx.data.meta.brand.name}</div>
          </div>
          {/* Search sits where New chat was; New chat is the first row, above Today. Its glyph is the nav icons' 20px. */}
          <IconButton icon="search" label="Search" shortcut={SHORTCUTS.palette} size={20} onClick={() => patch(phone ? { sideOpen: false, palette: true } : { palette: true })} variant="chrome" className={cn(phone && TAP)} />
        </div>

        <div className="mt-1.5 flex flex-col gap-px">
          {/* The keys show only while the pointer is on the row or a keyboard focus ring is (`group/new`): the row is clean at rest. */}
          <NavItem data-new-chat marked hush={!phone} className={cn('group/new', phone && TAP)} icon="edit_square" label="New chat" active={newChatOpen} aria-keyshortcuts={SHORTCUTS.newChat.aria}
            onClick={() => newChat()}
            trailing={!phone && (
              <span aria-hidden="true" data-new-chat-keys className={cn('invisible text-xs text-muted-foreground group-hover/new:visible group-focus-visible/new:visible', mac && 'inline-flex items-center gap-0.75')}>
                {mac ? <><span>⌘</span><span>⇧</span><span>O</span></> : SHORTCUTS.newChat.label}
              </span>
            )} />
          <nav aria-label="Main" className="flex flex-col gap-px">
            {DAILY.map(n => navItem(n, false))}
            <div role="group" aria-labelledby="side-agent" className="flex flex-col gap-px">
              <div id="side-agent" className={label}>Inhouse agent</div>
              {AGENT.map(n => navItem(n, false))}
            </div>
          </nav>
        </div>

        {pinned.length > 0 && (
          <div role="group" aria-labelledby="side-pinned" className="flex flex-none flex-col">
            <div id="side-pinned" className={label}>Pinned</div>
            {pinned.map(chatRow)}
          </div>
        )}
        {/* No chats yet (day one, or every one deleted): no heading over an empty list. */}
        {chats.length > 0 && <>
        <div className="box-border flex h-11.25 flex-none items-center px-2.5 pt-5.5 pb-1.5">
          <span className="mono-label">Recent chats</span>
        </div>
        <div role="group" aria-label="Recent chats" className="flex flex-none flex-col">{recent.map(chatRow)}</div>
        {/* At the list's end, on the titles' line: the Chats page, with search and every chat past what the app has read. */}
        <Button variant="link" size="sm" data-chat-fallback className={cn('mt-0.5 h-8 flex-none self-start px-2.5 text-xs font-medium', !(page === 'chats' && chatList) && hushed)} aria-current={page === 'chats' && chatList ? 'page' : undefined} onClick={openChatList}>See all</Button>
        </>}
        </div>

        {/* Under the scroller, so it stays in view however long the list: the account row and on desktop the collapse button, in line with New chat above. */}
        <div data-side-foot={under ? 'under' : undefined} className={cn('box-border flex flex-none items-center gap-1 border-t border-transparent pt-1 pr-4 pb-3 pl-3 transition-colors data-side-foot:border-divider', phone ? 'w-full' : 'w-sidebar')}>
          <AccountMenu>
            <NavItem marked hush={!phone} tone="quiet" avatar label={name} aria-label={`${name}, account and settings`} active={meActive} className={cn(OPEN_ROW, 'min-w-0 flex-1')} leading={<Avatar who={ctx.data.meta.currentUser.id} size={24} fontSize={10} cssInitials />}
              trailing={phone && <Icon name="unfold_more" size={16} className="text-faint" />} />
          </AccountMenu>
          {!phone && toggle}
        </div>
      </aside>
  )

  // On a desktop it is the split's first pane (shell/split.tsx), which sizes it and holds the handle on its edge.
  if (!phone) return aside
  return (
    <Sheet open={sideOpen} onOpenChange={open => patch({ sideOpen: open })}>
      <SheetContent ref={drawer} side="left" showCloseButton={false} aria-describedby={undefined}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast}
        onOpenAutoFocus={e => { e.preventDefault(); drawer.current?.focus() }}
        // Escape while renaming a chat cancels the rename only.
        onEscapeKeyDown={e => { if (e.target instanceof Element && e.target.closest('[data-chat-rename]')) e.preventDefault() }}
        className="w-auto max-w-none gap-0 border-0 bg-transparent shadow-none sm:max-w-none">
        <SheetTitle className="sr-only">Sidebar</SheetTitle>
        {aside}
      </SheetContent>
    </Sheet>
  )
}
