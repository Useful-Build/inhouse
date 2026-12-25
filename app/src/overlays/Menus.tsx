import { Fragment, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { agent, demo } from '../agent'
import type { AgentNotification } from '../agent'
import { showHelpAndGuides } from '../lib/product-flow'
import { TEAM_SETTINGS_TAB } from '../screens/settings/menu'
import { useAgentData, useAgentState, useUi } from '../state/store'
import { endSession } from '../state/store-session'
import { listState, userName } from '../state/derive'
import { fmtWhen } from '../lib/format'
import { display, nowOf } from '../state/display'
import { Avatar, EmptyState, Icon, IconTile, MenuItem } from '../ui'
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { PHONE_QUERY } from '../components/Composer'
import { cn } from '@/lib/utils'
import { signOutAction } from './account'
import { SUPPORT_EMAIL, SUPPORT_NAME } from '../../shared/support-contact'
import { goRoutine } from '../screens/routine-route'

type Notice = AgentNotification & { go: () => void }
/** A role as the menu names it. */
const ROLE_NAMES = { admin: 'Admin', member: 'Member' } as const

/** The bell's notifications, newest first, as the agent sends them. Opening one marks it read; Mark all as read marks every one listed now. */
// oxlint-disable-next-line react/only-export-components -- the sidebar reads the unread count for the bell's name.
export function useNotices(): Notice[] {
  const list = useSyncExternalStore(agent.subscribe, agent.listNotifications)
  const { go, openTool, openChat, openSettings } = useUi.getState()
  // A routine's "is ready" opens its run's report (#/routines/<id>/runs/<chatId>), with the routine and list under it for Back.
  const goTo = (link: AgentNotification['link']) =>
    link.to === 'tool' ? () => openTool(link.key) : link.to === 'chat' ? () => openChat(link.id)
      : link.run ? () => goRoutine(link.run!.routineId, link.run!.chatId) : link.settings ? () => openSettings(link.settings!) : () => go(link.page)
  return list.map(n => ({ ...n, go: goTo(n.link) }))
}

/**
 * One notice: its row, and under it the words it carries, as plain text cut to three lines until Show more. The fixed
 * headline and who sent it stay above them, so the agent's words never read as Inhouse's own.
 */
function NoticeRow({ n, onRead }: { n: Notice; onRead: () => void }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [cut, setCut] = useState(false)
  const text = useRef<HTMLParagraphElement>(null)
  // Measured while closed, and again when the width changes.
  useLayoutEffect(() => {
    const el = text.current
    if (open || !el) return
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [n.body, open])
  // A message sent with no link gets Today's (shared/notify/links.ts `bellLink`), which says nothing of it: its row opens the message.
  const opensHere = n.body !== undefined && n.link.to === 'page' && n.link.page === 'today'
  const toggle = () => { onRead(); if (cut) setOpen(o => !o) }
  return (
    <div>
      <button type="button" className={cn('flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-accent focus-within:bg-accent focus-visible:-outline-offset-2', n.body !== undefined && 'pb-1')}
        onClick={opensHere ? toggle : () => { onRead(); n.go() }}>
        {n.person
          ? <Avatar who={n.person} size={34} fontSize={13} />
          : <IconTile icon={n.icon} />}
        <span className="min-w-0 flex-1">
          <span className="block text-base leading-menu">{n.text}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">{n.who} · {fmtWhen(n.at, nowOf(), display())}</span>
        </span>
        {n.unread && <><span className="sr-only">Unread</span><i aria-hidden="true" className="mt-1.75 size-1.75 flex-none rounded-full bg-foreground" /></>}
      </button>
      {n.body !== undefined && (
        // Under the headline, past the icon's column.
        <div className="pr-3 pb-2.5 pl-14.5 text-sm text-foreground-2">
          <p ref={text} id={id} data-notice-body className={cn('whitespace-pre-line wrap-anywhere', !open && 'line-clamp-3')}>{n.body}</p>
          {cut && (
            <button type="button" className="mt-1 rounded-xs font-medium text-foreground focus-visible:-outline-offset-2" aria-expanded={open} aria-controls={id} onClick={toggle}>
              {open ? 'Show less' : 'Show more'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The notifications pop-up. `children` is the bell: the pop-up opens from it and focus returns to it on close. The bell
 * sits in the sidebar's header, so the pop-up opens under it (`side` right in the collapsed rail).
 */
export function Notifications({ side = 'bottom', children }: { side?: 'bottom' | 'right'; children: ReactNode }) {
  const pop = useUi(s => s.pop)
  const patch = useUi(s => s.patch)
  const items = useNotices()
  const unread = items.filter(n => n.unread).length
  // Never "all caught up" above a line that says something is waiting.
  // And never before the list is read (U-03): while it loads the pop-up shows two quiet rows; a failed read says so, with Retry.
  const noticeState = listState(useAgentData(), 'notifications')
  const caughtUp = noticeState === 'ready' && unread === 0 && !items.some(n => n.waiting)
  const markRead = (ids: string[]) => { agent.markNoticesRead(ids).catch(e => console.warn('Inhouse: could not mark notifications read.', e)) }
  return (
    <Popover open={pop === 'notif'} onOpenChange={o => patch({ pop: o ? 'notif' : null })}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      {/* As tall as its list, up to the room under the bell (less the 16px collision padding) or a fixed cap. The header
          stays put and the list scrolls under it. */}
      <PopoverContent side={side} align="start" collisionPadding={16} aria-label="Notifications" className="flex max-h-notifications-height w-popover-notifications flex-col p-2"
        // Escape closes only this popover. Only while it's open: a closing one still hears keys during its exit animation.
        onEscapeKeyDown={e => { if (useUi.getState().pop === 'notif') e.stopPropagation() }}>
        <div className="flex items-center px-3 pt-2.5 pb-2">
          <h2 className="flex-1 text-md font-semibold">Notifications</h2>
          {unread > 0 && <button type="button" className="rounded-xs text-sm text-foreground-3" onClick={() => markRead(items.map(n => n.id))}>Mark all as read</button>}
        </div>
        {/* The list clips its overflow on every side, so its focus rings draw inside their rows. */}
        <div data-notices-scroll className="max-h-list-cap min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {noticeState === 'loading' && items.length === 0 && (
          <div role="status" data-list-loading className="flex flex-col">
            <span className="sr-only">Loading notifications</span>
            {[0, 1].map(i => (
              <div key={i} aria-hidden="true" className="flex items-start gap-3 px-3 py-2.5">
                <Skeleton className="size-8.5 flex-none animate-none rounded-full" />
                <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1.5">
                  <Skeleton className="h-3.5 w-3/5 animate-none rounded-sm bg-fill-hover" />
                  <Skeleton className="h-2.5 w-2/5 animate-none rounded-sm" />
                </div>
              </div>
            ))}
          </div>
        )}
        {caughtUp && <EmptyState variant="inline" className="my-0 px-3 pt-0 pb-2.5 text-left text-sm">You're all caught up</EmptyState>}
        {noticeState === 'error' && (
          <div role="alert" className="flex items-center gap-3 px-3 pt-0 pb-2.5 text-sm text-foreground-2">
            <span className="min-w-0 flex-1">Couldn't load notifications.</span>
            <button type="button" className="rounded-xs font-medium text-foreground focus-visible:-outline-offset-2" onClick={() => { agent.retry('notifications').catch((e: unknown) => console.warn('Inhouse: could not read notifications again.', e)) }}>Retry</button>
          </div>
        )}
        {items.map(n => <NoticeRow key={n.id} n={n} onRead={() => markRead([n.id])} />)}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** The account menu. `children` is the trigger button (Settings in the sidebar); the menu opens above it. */
export function AccountMenu({ children }: { children: ReactNode }) {
  const pop = useUi(s => s.pop)
  const patch = useUi(s => s.patch)
  const openSettings = useUi(s => s.openSettingsMenu)
  const openPop = useUi(s => s.openPop)
  const showToast = useUi(s => s.showToast)
  const data = useAgentData()
  const meta = data.meta.currentUser
  // Who is signed in comes from `me()`; before it loads (and in tests of the shell) the data's own current user stands in.
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const id = me?.memberId ?? meta.id
  const name = userName({ agent: useAgentState(), data })
  const role = me ? ROLE_NAMES[me.role] : meta.role
  const email = me ? me.email ?? '' : meta.email
  const go = useUi(s => s.go)
  type Item = [icon: string, label: string, run: () => void, trailing?: ReactNode]
  // A window an item opens gives focus back to the button that opened this menu, not to the menu item about to close:
  // focus that button first, so the window remembers it as its trigger.
  const focusTrigger = () => document.querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-expanded="true"]')?.focus()
  const groups: Item[][] = [[
    ['person', 'Your settings', () => openSettings('you-general')],
    ['admin_panel_settings', 'Team settings', () => openSettings(TEAM_SETTINGS_TAB)],
    ['history', 'Activity', () => go('activity')],
    ['monitoring', 'Usage', () => go('usage')],
  ], [
    ...(showHelpAndGuides(demo !== null) ? [['menu_book', 'Help and guides', () => { focusTrigger(); openPop('help') }] as Item] : []),
  ], [
    // The product signs out through Access (`signOutUrl()`); the demo has no sign-in.
    ['logout', 'Sign out', () => {
      const out = signOutAction(agent.signOutUrl())
      // The chat socket closes first, so nothing is followed while the sign-in ends, and no chat page stays in memory for a page restored from the browser's back-forward cache.
      // The saved session (drafts, view choices) goes from this browser; a storage that refuses still signs out, and its error is reported.
      if ('go' in out) { agent.disconnect(); useUi.getState().dropKeptChats(); try { endSession() } finally { window.location.assign(out.go) } return }
      patch({ pop: null, sideOpen: false }); showToast("Sign out isn't connected in this demo.", { icon: 'info' })
    }],
  ]]
  // The pop only clears if it is still 'me': an item may have opened another one (Help) already.
  // Where the menu opened: an item that moves to another page leaves focus there (the page focuses its heading).
  const openedOn = useRef('')
  // What RouteFocus (App.tsx `focusKey`) treats as a route: the page, plus a tool's key, plus the phone Settings menu.
  const focusSlug = () => {
    const [s, sub] = location.hash.slice(2).split('/')
    const menu = s === 'settings' && useUi.getState().setMenu && window.matchMedia(PHONE_QUERY).matches
    return s === 'tools' && sub ? `${s}/${sub}` : menu ? `${s}/menu` : s
  }
  // Whether the phone drawer holding the Settings button was open when the menu opened.
  const inDrawer = useRef(false)
  const onOpenChange = (o: boolean) => { if (o) { openedOn.current = focusSlug(); inDrawer.current = useUi.getState().sideOpen; openPop('me') } else if (useUi.getState().pop === 'me') patch({ pop: null }) }
  // Where focus goes when the menu closes. A window an item opened takes it, and so does a page an item moved to (its
  // heading). An item that closed the phone drawer holding the Settings button gives it to the Menu button that opened
  // the drawer. Otherwise it returns to the Settings button.
  const onCloseAutoFocus = (e: Event) => {
    const { pop: p, sideOpen } = useUi.getState()
    if (p === 'help' || focusSlug() !== openedOn.current) { e.preventDefault(); return }
    // The drawer may still be animating out here, so its state says whether the Settings button is going away.
    if (inDrawer.current && !sideOpen) {
      e.preventDefault()
      document.querySelector<HTMLElement>('[data-drawer-opener]')?.focus()
    }
  }
  return (
    <DropdownMenu modal={false} open={pop === 'me'} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" aria-label="Account" aria-labelledby={undefined} className="w-menu-account p-2"
        onCloseAutoFocus={onCloseAutoFocus}
        // Escape closes only this menu, not the phone drawer behind it (App's window listener).
        // Only while it's open: a closing menu still hears keys during its exit animation, and the window an item opened needs this Escape.
        onEscapeKeyDown={e => { if (useUi.getState().pop === 'me') e.stopPropagation() }}>
        <DropdownMenuLabel className="flex items-center gap-3 px-2.5 pt-2.5 pb-3 text-foreground">
          <Avatar who={id} size={38} fontSize={13} />
          <div className="min-w-0">
            <div className="flex items-center gap-2"><span className="truncate text-base font-semibold">{name}</span>{role && <Badge variant="secondary" className="flex-none font-medium">{role}</Badge>}</div>
            <div className="truncate text-xs font-normal text-muted-foreground">{email}</div>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="mx-1.5 mt-0" />
        {/* A group with nothing in it goes (the product's menu has no Help and guides). */}
        {groups.filter(items => items.length > 0).map((items, g) => (
          <Fragment key={items[0][1]}>
            {g > 0 && <DropdownMenuSeparator className="mx-1.5" />}
            {items.map(([icon, t, fn, trailing]) => (
              <MenuItem key={t} className="gap-2.75 py-0" onSelect={fn}>
                <Icon name={icon} size={18} className="text-foreground-3" />{t}{trailing && ' '}{trailing}
              </MenuItem>
            ))}
          </Fragment>
        ))}
        {/* Where to write when the app can't help: plain text, nothing to click. */}
        <DropdownMenuSeparator className="mx-1.5" />
        <p data-support-line className="px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">{SUPPORT_NAME} · {SUPPORT_EMAIL}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
