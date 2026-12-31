import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { agent, demo } from '../agent'
import { mayPause } from '../lib/product-flow'
import { LOGIN_BY_US } from '../../shared/support-contact'
import { capStatus, flags, loginExpiredAt, lostTool, noCap, toolDetail } from '../state/derive'
import { display } from '../state/display'
import { chatEntries, openChatKey, useAgentState, useCtx, useUi } from '../state/store'
import { own } from '../state/store-types'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton, InhouseMark } from '../ui'
import { DemoButton } from './DemoButton'
import { ChatMenu, ChatTitleInput } from '../ui/chat'
import { TAP } from '../ui/fields'
import { isPluginsPage } from './nav'

export function TopBar() {
  const ctx = useCtx()
  const agentState = useAgentState()
  const page = useUi(s => s.page)
  const fresh = useUi(s => s.fresh)
  const chatId = useUi(s => s.chatId)
  const chatList = useUi(s => s.chatList)
  const started = useUi(s => s.started)
  const phone = useUi(s => s.phone)
  const sideOpen = useUi(s => s.sideOpen)
  const { patch, togglePause, renameChat, showToast, newChat } = useUi.getState()
  // The chat whose title is being edited in the bar, so moving to another chat ends it.
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const titleArea = useRef<HTMLDivElement>(null)
  // Set when a key ends the rename: focus then goes back to the chat's menu trigger (the title on a phone).
  const refocus = useRef(false)
  const f = flags(ctx)
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const offline = useSyncExternalStore(agent.subscribe, agent.offline)
  // Pause and Resume are Admin only (the server refuses a Member); everyone still sees the status.
  const canPause = mayPause(me?.can, demo === null)
  const paused = !!agentState.paused
  const openKey = openChatKey({ fresh, chatId }, ctx.data)
  const openChat = openKey === null ? undefined : chatEntries(ctx.data, started, agentState).find(c => c.id === openKey)
  const openReadFailed = useUi(s => openKey !== null && own(s.history, openKey)?.state === 'error')
  // Every other page shows its own h1 (All chats too), so the bar names only the open chat, and Today on a phone (Today's
  // own header names the day on a computer).
  const title = page === 'today' ? (phone ? 'Today' : '') : page === 'chats' && !chatList ? (fresh ? 'New Task' : openChat?.title ?? '') : ''
  // On Skyspace pages (Today and an open chat), keep the bar transparent so the skylight cove flows uninterrupted to the top edge.
  const onSkyspace = page === 'today' || (page === 'chats' && !chatList)
  // Over Settings and a Plugins page the bar floats (App.tsx): no fade, and the offline line has the page's colour behind it.
  const floats = !phone && (page === 'settings' || isPluginsPage(page))
  // The open conversation's own menu. Not for a new chat with nothing asked yet.
  // None while the app doesn't know who is signed in (the shell's frame on a reload): a chat started in this browser is the
  // saved session's, which may be another member's until then (state/store-session.ts).
  const memberKnown = ctx.data.resources.meta.status !== 'loading'
  const headerChat = page === 'chats' && !chatList && !fresh && memberKnown ? openChat : undefined
  const renaming = !!headerChat && renamingId === headerChat.id
  // On a phone the pill shows on Today only, so an open chat's title keeps the bar.
  const showPill = !f.cap && !f.noData && (ctx.S === 2 || (ctx.S === 1 && paused)) && !(phone && page !== 'today')
  useEffect(() => {
    if (renaming || !refocus.current) return
    refocus.current = false
    titleArea.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus()
  }, [renaming])
  // A quiet bar where the title goes, never an empty title or the first message: while the chat's short title is made
  // (`naming`); while the chat list is read, since until then a chat started in this browser has only the words it was
  // made with, and the server's title (the side model's) comes with the list; and while the open chat isn't listed yet
  // (the read of an older chat is on its way). A list, or the open chat's own read, that failed (a chat deleted or not
  // found) keeps no bar going: the chat's page says so.
  // And while the app doesn't know who is signed in (the shell's frame): no chat's title shows before then.
  const chatsRead = ctx.data.resources.chat.status
  const titlePending = page === 'chats' && !chatList && !fresh
    && (!memberKnown || chatsRead === 'loading' || (openChat ? !!openChat.naming : openKey !== null && chatsRead !== 'error' && !openReadFailed))
  const titleEl = titlePending
    ? <span data-topbar-title data-naming className="block h-4 w-40 animate-pulse rounded-md bg-fill">{memberKnown && openChat?.naming && <span className="sr-only">{title}</span>}</span>
    : <span data-topbar-title className="overflow-hidden font-semibold text-ellipsis text-foreground">{title}</span>

  return (
    // On a phone the bar is tighter: with the New Task icon an open task's title still fits at 360px. Each control
    // keeps a 44px tap area (TAP).
    <header className={cn('relative flex h-14.5 items-center', phone ? 'gap-0.5 pr-2.5 pl-4' : 'gap-1.5 pr-4.5 pl-6', !onSkyspace && !floats && 'bg-topbar-fade')}>
      {phone && (
        <IconButton data-drawer-opener icon="menu" label="Menu" tip={false} variant="chrome" size={21} aria-expanded={sideOpen} aria-controls={sideOpen ? 'sidebar' : undefined} onClick={() => patch({ sideOpen: true })} className={cn('-ml-2', TAP)} />
      )}
      <div ref={titleArea} className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-sm whitespace-nowrap text-muted-foreground">
        {headerChat && renaming ? (
          <ChatTitleInput key={headerChat.id} title={headerChat.title} size="sm" className="max-w-page-narrow font-semibold"
            onDone={(t, byKey) => { if (t !== null) renameChat(headerChat.id, t); refocus.current = byKey; setRenamingId(null) }} />
        ) : !(headerChat && phone) && titleEl}
        {headerChat && (
          <ChatMenu chat={headerChat} box="icon-sm" focusAfter={() => () => {
            // The open chat may be gone: land on the menu of the chat the bar shows now, else the new chat's composer.
            (titleArea.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? document.querySelector<HTMLElement>('main [data-composer] textarea'))?.focus()
          }} className={cn('flex-none', renaming && 'invisible')} onRename={() => setRenamingId(headerChat.id)}
            onExport={demo !== null ? () => showToast("Export isn't connected in this demo.", { icon: 'info' }) : undefined}>
            {/* On a phone the title opens the menu, so a "···" button doesn't take the title's room. */}
            {phone ? <button type="button" aria-label={`Task actions, ${headerChat.title}`} className={cn('-ml-1 flex min-h-11 min-w-0 items-center rounded-md px-1 focus-visible:-outline-offset-2', renaming && 'hidden')}>{titleEl}</button> : undefined}
          </ChatMenu>
        )}
      </div>
      {/* Always here, so a screen reader hears the words arrive once. The bar's height is fixed, so no work moves. */}
      <div role="status" data-offline-line className={cn('flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground', offline && 'mr-1.5', offline && floats && 'rounded-full bg-background px-2 py-1')}>
        {offline && (
          <>
            <Icon name="cloud_off" size={16} weight={400} />
            <span className="leading-tight">You're offline. This page shows what it last read.</span>
          </>
        )}
      </div>
      {showPill && (
        <div role="status" aria-label={paused ? 'Inhouse agent is paused' : 'Inhouse agent is running'} className={cn('mr-1.5 flex h-7.5 items-center gap-2 rounded-full py-0 pr-1 pl-2 text-xs font-strong whitespace-nowrap', paused ? 'bg-warning-tint text-warning-text' : 'bg-brand-tint text-brand-text')}>
          {paused ? <Icon name="pause_circle" size={16} weight={400} /> : <InhouseMark size={16} />}
          <span>{paused ? 'Paused' : 'Running'}</span>
          {canPause && (
            <Button variant="surface" size="xs" onClick={togglePause}>
              <Icon name={paused ? 'play_arrow' : 'pause'} size={14} />{paused ? 'Resume' : 'Pause'}
            </Button>
          )}
        </div>
      )}
      {/* On a phone, New Task is one tap from any task page. */}
      {phone && page === 'chats' && (
        <IconButton data-new-chat icon="add" label="New Task" variant="chrome" size={19} box="icon-sm" onClick={() => newChat()} className={cn('flex-none', TAP)} />
      )}
      <DemoButton />
    </header>
  )
}

/** Tool disconnected and cap reached banners (not on Settings). */
export function Banner() {
  const ctx = useCtx()
  const page = useUi(s => s.page)
  const { openTool, openSettings } = useUi.getState()
  const f = flags(ctx)
  // Only an Admin has the page that raises it.
  const mayRaise = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.editBrandSettings === true)
  if (page === 'settings') return null
  // The disconnected tool, its time and the cap's amounts come from the agent's data and Settings.
  const lost = lostTool(ctx)
  const lostName = lost ? toolDetail(ctx.data, lost.key).name : ''
  // Only a built-in tool is ever `lost`. Where the app can't start its login, the banner says who does and offers nothing.
  const signsIn = agent.signsInBuiltIns()
  const cap = capStatus(ctx)
  const unset = noCap(cap.cap)
  const b = lost
    ? { cls: 'bg-warning-tint text-warning-on-tint', icon: 'link_off', title: `${lostName} is disconnected.`, text: `The login expired ${loginExpiredAt(lost.since, display())}. Your Inhouse agent can't read ${lostName}${signsIn ? ` until it's reconnected.` : `. ${LOGIN_BY_US}`}`, ...(signsIn ? { cta: 'Reconnect', go: () => openTool(lost.key) } : {}) }
    : f.cap
      ? { cls: 'bg-destructive-tint text-destructive-text', icon: 'savings', title: unset ? 'No spending limit is set.' : 'Spending limit reached.', text: cap.bannerText, ...(mayRaise ? { cta: unset ? 'Set spending limit' : 'Raise spending limit', go: () => openSettings('team-spend') } : {}) }
      : null
  if (!b) return null
  return (
    <div className="relative z-raised mx-auto mt-0 mb-1.5 max-w-page-wide px-(--app-pad-x)">
      <div role="alert" className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl py-2.5 pr-3 pl-3.5 text-sm', b.cls)}>
        <Icon name={b.icon} size={18} weight={400} />
        <span className="min-w-0 grow basis-65"><b className="font-semibold">{b.title}</b> {b.text}</span>
        {b.cta && <Button variant="surface" onClick={b.go}>{b.cta}</Button>}
      </div>
    </div>
  )
}
