// Managing chats: the "···" menu on a chat (sidebar rows, See all rows, the top bar), the inline rename field and
// the chat row itself, with its marks (working, Needs you, finished and not read yet) and a tooltip for a title that is cut off.
import { Fragment, memo, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { PointerEvent, ReactElement } from 'react'
import { cva } from 'class-variance-authority'
import { CHAT_TITLE_MAX } from '../agent/types'
import type { ChatEntry } from '../state/store'
import { useUi } from '../state/store'
import { fmtWhen } from '@/lib/format'
import { display, nowOf } from '../state/display'
import { cn } from '@/lib/utils'
import { REST_MS } from '@/lib/intent'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'
import { Icon, IconButton, MenuContent, MenuItem } from './index'
import { NO_CLOSE_MOTION } from './motion'
import { PromptBento } from './PromptBento'
import { ROW_MARK_WORDS, edgeLightDelay, rowMark } from './chat-row-state'
import type { SampleQuestion } from '../state/sample-questions'

/** Set by Pin and Delete for the menu's close, which may come after the row (and its menu) was replaced. One menu is open at a time. */
let restoreFocusAfterMenu: (() => void) | null = null
/** Set once the action itself has moved focus, so the menu's close doesn't send it back to the trigger. */
let focusMoved = false

/**
 * The menu for one chat: Rename, Pin or Unpin, Copy link, Export (only with `onExport`) and Delete.
 * `onRename` starts the caller's inline rename; focus then stays with the field instead of going back to the trigger.
 * `children` replaces the "···" button as the trigger (the top bar's title on a phone).
 * `focusAfter` (a row's) is asked before Pin or Delete for where focus goes once the rows have redrawn: the row that
 * had the menu may be gone or have moved, and focus would drop to the page.
 */
export function ChatMenu({ chat, onRename, onExport, focusAfter, box = 'icon', className, children }: {
  chat: ChatEntry; onRename: () => void; onExport?: () => void; focusAfter?: (kind: 'pin' | 'delete') => () => void
  box?: 'icon' | 'icon-sm'; className?: string; children?: ReactElement
}) {
  const [open, setOpen] = useState(false)
  // Set by Rename, so closing the menu leaves focus in the rename field. Cleared when the menu opens again, so a close
  // that never reached onCloseAutoFocus can't leave it set.
  const [renaming, setRenaming] = useState(false)
  const { pinChat, copyChatLink, deleteChats } = useUi.getState()
  // Asks where focus goes first (the rows are about to redraw), then makes the change.
  // Focus moves from here, a frame after the rows redraw, so it doesn't depend on the menu's close ever reaching onCloseAutoFocus.
  const change = (kind: 'pin' | 'delete', apply: () => void) => {
    const go = focusAfter?.(kind) ?? null
    restoreFocusAfterMenu = go
    focusMoved = false
    apply()
    if (go) requestAnimationFrame(() => { if (restoreFocusAfterMenu === go) { restoreFocusAfterMenu = null; focusMoved = true; go() } })
  }
  const items: { icon: string; t: string; go: () => void; destructive?: boolean; sep?: boolean }[] = [
    { icon: 'edit', t: 'Rename', go: () => { setRenaming(true); onRename() } },
    { icon: chat.pinned ? 'keep_off' : 'keep', t: chat.pinned ? 'Unpin' : 'Pin', go: () => change('pin', () => pinChat(chat.id, !chat.pinned)) },
    { icon: 'link', t: 'Copy link', go: () => copyChatLink(chat.id) },
    ...(onExport ? [{ icon: 'download', t: 'Export', go: onExport }] : []),
    { icon: 'delete', t: 'Delete', destructive: true, sep: true, go: () => change('delete', () => deleteChats([chat.id])) },
  ]
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={o => { if (o) { setRenaming(false); restoreFocusAfterMenu = null; focusMoved = false } setOpen(o) }}>
      <DropdownMenuTrigger asChild>
        {children ?? <IconButton icon="more_horiz" label="Task actions" tip={false} size={18} box={box} className={className} />}
      </DropdownMenuTrigger>
      <MenuContent align={children ? 'start' : 'end'} collisionPadding={16} aria-label="Task actions" aria-labelledby={undefined}
        // Rename closes the menu with no fade: a menu still fading out takes the next press on its trigger as a click
        // outside and closes the menu that press just opened, so a quick Rename, Escape, "···" opened nothing.
        className={cn('w-menu-message max-w-screen-gutter border-input', renaming && NO_CLOSE_MOTION)}
        onCloseAutoFocus={e => {
          if (renaming) { setRenaming(false); e.preventDefault() }
          else if (restoreFocusAfterMenu || focusMoved) { e.preventDefault(); const go = restoreFocusAfterMenu; restoreFocusAfterMenu = null; go?.() }
        }}
        // Escape closes only this menu, not the phone drawer behind it (App's window listener). Only while it's open.
        onEscapeKeyDown={e => { if (open) e.stopPropagation() }}>
        {items.map(it => (
          <Fragment key={it.t}>
            {it.sep && <DropdownMenuSeparator className="mx-0 my-1" />}
            <MenuItem variant={it.destructive ? 'destructive' : 'default'} onSelect={it.go}>
              <Icon name={it.icon} size={18} />
              <span className="flex-1">{it.t}</span>
            </MenuItem>
          </Fragment>
        ))}
      </MenuContent>
    </DropdownMenu>
  )
}

/**
 * Renames a chat in place. Enter or leaving the field saves, Escape cancels; an empty title keeps the old one.
 * `onDone` gets the new title (null when cancelled) and whether a key ended it, so focus can go back to the row.
 */
export function ChatTitleInput({ title, size, className, onDone }: {
  title: string; size?: 'default' | 'sm'; className?: string; onDone: (title: string | null, byKey: boolean) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const finish = (save: boolean, byKey: boolean) => {
    if (done.current) return
    done.current = true
    onDone(save ? ref.current?.value ?? null : null, byKey)
  }
  return (
    // Room for the 3px focus halo inside the field's own box, so a parent that clips (the top bar's title) shows all of it (M13).
    <span className="-m-1 flex min-w-0 flex-1 p-1">
    <Input ref={ref} data-chat-rename size={size} aria-label="Task title" defaultValue={title} maxLength={CHAT_TITLE_MAX} autoComplete="off" spellCheck={false} className={className}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true, true) }
        // Escape cancels the rename only, not the drawer or a window around it.
        else if (e.key === 'Escape') { e.stopPropagation(); finish(false, true) }
      }}
      onBlur={() => finish(true, false)} />
    </span>
  )
}

const chatRowVariants = cva('group/chat relative flex flex-none items-center rounded-lg', {
  variants: {
    /** `sidebar` is a Recent chats or Pinned row; `list` a row in See all. */
    place: { sidebar: 'h-8', list: 'min-h-13' },
    open: { true: '', false: '' },
  },
  compoundVariants: [
    // See all: the open or picked chat has the nav's selected fill (NavItem), a step stronger than hover.
    { place: 'list', open: true, class: 'bg-fill-hover' },
    { place: 'list', open: false, class: 'hover:bg-accent has-focus-visible:bg-accent has-aria-expanded:bg-accent' },
    // The sidebar: the open task has the sidebar's selected fill (NavItem `side`); the others take its hover step.
    { place: 'sidebar', open: true, class: 'bg-fill-hover' },
    { place: 'sidebar', open: false, class: 'hover:bg-side-hover has-focus-visible:bg-side-hover has-aria-expanded:bg-side-hover' },
  ],
  defaultVariants: { place: 'sidebar', open: false },
})

const chatButtonVariants = cva('flex h-full min-w-0 flex-1 items-center text-left', {
  variants: {
    place: {
      // The title (and in See all the time) gets the full width at rest. The row's "···" trigger is laid over its end
      // on hover and focus.
      sidebar: 'gap-2 rounded-lg pl-2.5 text-sm text-foreground-2',
      list: 'min-h-13 gap-3.5 rounded-lg py-2 pl-3',
    },
    // A phone or touch screen always shows the trigger, so the title leaves room for it.
    reserve: { true: '', false: '' },
    /** The sidebar's open task turns to ink; `hush` keeps the others a step quieter until the pointer or the keyboard is in the sidebar (`group/side`). */
    open: { true: '', false: '' },
    hush: { true: '', false: '' },
  },
  compoundVariants: [
    { place: 'sidebar', open: true, class: 'text-foreground' },
    { place: 'sidebar', open: false, hush: true, class: 'text-foreground-3 transition-colors group-hover/side:text-foreground-2 group-has-focus-visible/side:text-foreground-2' },
    { place: 'sidebar', reserve: true, class: 'pr-9' },
    { place: 'sidebar', reserve: false, class: 'pr-2.5 pointer-coarse:pr-9' },
    // See all: the time ends on the card's edge, 12px in; a phone or touch screen keeps the trigger's room after it.
    // A phone in Select mode shows no trigger, so the row gives that room back to the title (the time moves right);
    // a desktop keeps the time on one column in both views.
    { place: 'list', reserve: true, class: 'pr-12' },
    { place: 'list', reserve: false, class: 'pr-3 pointer-coarse:pr-12' },
  ],
  defaultVariants: { place: 'sidebar', reserve: false, open: false, hush: false },
})

// One tick a minute for every time label in the lists, so a label never needs the agent's whole state to stay current. A
// label's words change only at midnight (the time of day, then the day's name), so a minute late at most is fine.
const minutes = (() => {
  const heard = new Set<() => void>()
  let n = 0
  let timer: ReturnType<typeof setInterval> | undefined
  return {
    subscribe: (l: () => void) => {
      heard.add(l)
      timer ??= setInterval(() => { n++; for (const f of heard) f() }, 60_000)
      return () => { heard.delete(l); if (!heard.size) { clearInterval(timer); timer = undefined } }
    },
    now: () => n,
  }
})()

/** A chat's time in See all: the time of day for today, else the day. It reads the clock on the shared minute tick. */
function ChatTime({ at, className }: { at: ChatEntry['at']; className: string }) {
  useSyncExternalStore(minutes.subscribe, minutes.now)
  return <span className={className}>{fmtWhen(at, nowOf(), display())}</span>
}

type ChatRowProps = {
  chat: ChatEntry; place?: 'sidebar' | 'list'; open?: boolean; running?: boolean
  /** A card or question in this task waits on the person. */
  needsYou?: boolean
  /** A turn finished here while the task wasn't open, and the person hasn't opened it since. */
  unread?: boolean
  /** Select mode: whether this row is picked. Undefined outside Select mode. */
  picked?: boolean
  /** Gets the row's chat id, so one stable handler serves every row. */
  onClick: (id: string) => void
}

// How a row tells its chat changed: field by field, since the lists make new entries on every read. Typed over every
// field of ChatEntry, so one added later can't be missed (the row would keep showing the old value).
const SAME_CHAT: { [K in keyof ChatEntry]-?: (a: ChatEntry[K], b: ChatEntry[K]) => boolean } = {
  id: Object.is, title: Object.is, pinned: Object.is, naming: Object.is, made: Object.is, at: (a, b) => a.ms === b.ms,
}
const sameChat = (a: ChatEntry, b: ChatEntry) =>
  (Object.keys(SAME_CHAT) as (keyof ChatEntry)[]).every(k => (SAME_CHAT[k] as (x: unknown, y: unknown) => boolean)(a[k], b[k]))
/** A row renders again only when what it shows changed: a frame streaming into one chat, or any change to the agent's state, redraws no other row. */
const sameRow = (a: ChatRowProps, b: ChatRowProps) =>
  a.place === b.place && a.open === b.open && a.running === b.running && a.needsYou === b.needsYou && a.unread === b.unread && a.picked === b.picked
  && a.onClick === b.onClick && sameChat(a.chat, b.chat)

/**
 * One chat in the sidebar or in See all: a button that opens it, and its "···" menu as a separate button next to it
 * (shown on hover and focus, always on a phone or touch screen). It shows one mark, by priority: a "Needs you" pill
 * (`needsYou`), a light running round its edge while its turn works (`running`), a sapphire dot for a finished turn not
 * read yet (`unread`; never on the open task). The pill and the dot turn the title to ink.
 * In See all's Select mode (`picked` set) a click picks the row instead, and the menu is hidden.
 */
export const ChatRow = memo(function ChatRow({ chat, place = 'sidebar', open = false, running = false, needsYou = false, unread = false, picked, onClick }: ChatRowProps) {
  const phone = useUi(s => s.phone)
  const renameChat = useUi(s => s.renameChat)
  const prefetchChat = useUi(s => s.prefetchChat)
  const [editing, setEditing] = useState(false)
  const [tip, setTip] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLButtonElement>(null)
  const titleEl = useRef<HTMLSpanElement>(null)
  const refocus = useRef(false)
  const markId = useId()
  const selecting = picked !== undefined
  const mark = rowMark({ needsYou, running, unread: unread && !open })
  const ink = mark === 'needs-you' || mark === 'unread'
  // The pill or dot ends the title's line; where the sidebar's "···" trigger shows over the row's end, it steps left of
  // the trigger, so the title's end gives way and its start never moves.
  const markEnd = cn('flex-none', place === 'sidebar' && !phone && !selecting
    && 'pointer-fine:group-hover/chat:mr-6 pointer-fine:group-has-focus-visible/chat:mr-6 pointer-fine:group-has-aria-expanded/chat:mr-6')

  useEffect(() => { if (!editing && refocus.current) { refocus.current = false; row.current?.focus() } }, [editing])

  // The chat's newest page is read ahead when the pointer rests on the row, when the keyboard reaches it, and on the press
  // that is about to open it, so the click paints from memory. Select mode only picks rows, so it reads nothing.
  const resting = useRef<number>(0)
  useEffect(() => () => window.clearTimeout(resting.current), [])
  const ahead = selecting ? {} : {
    onPointerEnter: (e: PointerEvent<HTMLButtonElement>) => {
      window.clearTimeout(resting.current)
      if (e.pointerType !== 'touch') resting.current = window.setTimeout(() => prefetchChat(chat.id), REST_MS)
    },
    onPointerLeave: () => window.clearTimeout(resting.current),
    onPointerDown: () => prefetchChat(chat.id),
    onFocus: () => prefetchChat(chat.id),
  }

  // The full title shows on hover or focus only when the row cuts it off, counting the end the "···" trigger covers
  // then (laid over the title in the sidebar).
  const cut = () => {
    const t = titleEl.current
    if (!t) return false
    const r = t.getBoundingClientRect()
    const menu = box.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.getBoundingClientRect()
    const shown = menu && menu.left < r.right && menu.right > r.left ? menu.left - r.left : r.width
    // The text's own laid-out width (scrollWidth is never less than the box, so it can't tell a short title).
    const range = document.createRange()
    range.selectNodeContents(t)
    return range.getBoundingClientRect().width > shown + 0.5
  }
  // Faded out, not `invisible`: it stays focusable and in the accessibility tree, so Tab and Shift+Tab reach it.
  // In the sidebar it shows with the row's hover fill (hover, a focus ring, an open menu), never on the focus a click
  // leaves behind, so a row at rest shows only its title.
  const reveal = phone ? '' : cn('opacity-0 group-hover/chat:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100',
    place === 'sidebar' ? 'group-has-focus-visible/chat:opacity-100' : 'group-focus-within/chat:opacity-100')

  // The sidebar trigger sits over the title's end, so it carries the hovered row's own fill (solid, to cover the text).
  // Only with a fine pointer: on a touch screen it always shows and the title leaves it room, so a fill would sit on
  // every row as a lone square.
  const trigger = cn(open ? 'pointer-fine:bg-fill-hover' : 'pointer-fine:bg-side-hover', 'pointer-fine:hover:bg-fill-strong')

  // Where focus goes after Pin (the same chat, redrawn in its new group) or Delete: the next row, else the previous. A
  // pin or unpin into a folded sidebar group leaves no row for that chat, so it takes the same neighbours; with none, the
  // folded group's heading. Read from the page before the change, applied after it, by the menu.
  const focusAfter = (kind: 'pin' | 'delete') => {
    const scope = box.current?.closest('aside, main')
    const rows = scope ? [...scope.querySelectorAll<HTMLElement>('[data-chat-row]')] : []
    const at = rows.indexOf(box.current as HTMLElement)
    const near = [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).reverse()].map(r => r.dataset.chatRow ?? '')
    const ids = kind === 'pin' ? [chat.id, ...near] : near
    const heading = (group: 'pinned' | 'recent') => scope?.querySelector<HTMLElement>(`[aria-controls="side-${group}-rows"]:enabled`)
    return () => {
      if (!scope?.isConnected) return
      const now = [...scope.querySelectorAll<HTMLElement>('[data-chat-row]')]
      for (const id of ids) {
        const btn = now.find(r => r.dataset.chatRow === id)?.querySelector<HTMLElement>('[data-chat-open]')
        if (btn) { btn.focus(); return }
      }
      // The destination's heading is read now: Pinned has none until its first pin has drawn.
      const moved = kind === 'pin' ? heading(chat.pinned ? 'recent' : 'pinned') : null
      // See all goes with folded rows, and with no chats left there is no Recent Tasks at all: New Task takes focus.
      ;(moved ?? scope.querySelector<HTMLElement>('[data-chat-fallback]') ?? heading('recent') ?? scope.querySelector<HTMLElement>('[data-new-chat]'))?.focus()
    }
  }

  return (
    <div ref={box} data-chat-row={chat.id} data-current={open ? '' : undefined} className={chatRowVariants({ place, open: open || !!picked })}>
      {editing ? (
        <ChatTitleInput title={chat.title} size={place === 'sidebar' ? 'sm' : 'default'} className={place === 'list' ? 'mx-1.5' : undefined}
          onDone={(t, byKey) => { if (t !== null) renameChat(chat.id, t); refocus.current = byKey; setEditing(false) }} />
      ) : (
        <Tooltip open={tip} onOpenChange={o => setTip(o && cut())}>
          <TooltipTrigger asChild>
            <button ref={row} data-chat-open data-reveal type="button" onClick={() => onClick(chat.id)} {...ahead} aria-current={open ? 'page' : undefined} aria-pressed={selecting ? picked : undefined}
              aria-describedby={mark ? markId : undefined}
              className={cn(chatButtonVariants({ place, reserve: phone, open, hush: !phone && !ink }), ink && 'text-foreground', place === 'list' && phone && selecting && 'pr-3')}>
              {selecting && (
                <span aria-hidden="true" className={cn('box-border flex size-5 flex-none items-center justify-center rounded-full text-primary-foreground', picked ? 'bg-primary' : 'border-hairline border-border-strong bg-card')}>
                  {picked && <Icon name="check" size={14} weight={500} />}
                </span>
              )}
              {place === 'list' && <Icon name={chat.pinned ? 'keep' : 'chat_bubble'} size={19} className="flex-none text-muted-foreground" />}
              {chat.naming
                ? <span data-naming className={cn('h-3.5 w-28 animate-pulse rounded-md bg-fill', place === 'list' ? 'flex-1' : 'flex-none')}><span className="sr-only">{chat.title}</span></span>
                : <span ref={titleEl} data-chat-title className={cn('ellipsis min-w-0 flex-1', place === 'list' && 'text-md font-medium')}>{chat.title}</span>}
              {mark === 'needs-you' && <span aria-hidden="true" data-needs-you className={cn(markEnd, 'h-4.5 rounded-full bg-warning-tint px-1.75 text-2xs leading-4.5 font-strong text-warning-text')}>Needs you</span>}
              {/* Fades in as the turn ends (the light stops at the same moment); with reduced motion it's just there. */}
              {mark === 'unread' && <span aria-hidden="true" data-unread className={cn(markEnd, 'size-1.5 rounded-full bg-brand animate-in duration-220 ease-out fade-in motion-reduce:animate-none')} />}
              {/* On the selected fill muted text falls under 4.5:1, so a picked or open row's time steps up a level. */}
              {/* Where the "···" trigger shows over it (hover, focus, an open menu; not on a phone or touch screen), the time fades. */}
              {place === 'list' && <ChatTime at={chat.at} className={cn('flex-none text-sm tabular-nums transition-opacity duration-120', open || picked ? 'text-foreground-3' : 'text-muted-foreground',
                !phone && !selecting && 'pointer-fine:group-hover/chat:opacity-0 pointer-fine:group-focus-within/chat:opacity-0 pointer-fine:group-has-[[aria-expanded=true]]/chat:opacity-0')} />}
            </button>
          </TooltipTrigger>
          <TooltipContent side={place === 'sidebar' ? 'right' : 'top'} className="max-w-72">{chat.title}</TooltipContent>
        </Tooltip>
      )}
      {/* Working: a light runs round the row's edge, its lap's start taken from the task, so working rows don't move in step. */}
      {mark === 'working' && <span aria-hidden="true" data-edge-light className="edge-light" style={{ animationDelay: edgeLightDelay(chat.id) }} />}
      {mark && <span id={markId} hidden>{ROW_MARK_WORDS[mark]}</span>}
      {!selecting && (
        <ChatMenu chat={chat} onRename={() => setEditing(true)} focusAfter={focusAfter} box={place === 'sidebar' ? 'icon-sm' : 'icon'}
          className={cn(editing ? 'invisible' : reveal, 'absolute top-1/2 -translate-y-1/2', place === 'sidebar' ? 'right-0.5' : 'right-1.5', place === 'sidebar' && !phone && trigger)} />
      )}
    </div>
  )
}, sameRow)

// Varied, so the rows read as titles of different lengths, not a grid.
const SKELETON_WIDTHS = ['w-32', 'w-24', 'w-36', 'w-28', 'w-20', 'w-30']

/**
 * Recent tasks while the chat list is read: a row's height and its title's inset each, so the rows that replace them
 * take the same lines. Quiet (no pulse), and a hidden status line a screen reader hears once.
 */
export function ChatRowsLoading({ count = 6 }: { count?: number }) {
  return (
    <div role="status" className="flex flex-none flex-col">
      <span className="sr-only">Loading tasks</span>
      {Array.from({ length: count }, (_, i) => SKELETON_WIDTHS[i % SKELETON_WIDTHS.length]!).map((w, i) => (
        <div key={i} aria-hidden="true" data-chat-skeleton className="flex h-8 flex-none items-center pl-2.5">
          <span className={cn('h-3.5 rounded-sm bg-fill', w)} />
        </div>
      ))}
    </div>
  )
}

/** A suggested question as a chip: the off-script answer's suggestions (decision D8) and All chats' empty state. Clicking asks it. */
export function SuggestionChip({ question, onAsk }: { question: string; onAsk: (q: string) => void }) {
  return (
    <button type="button" onClick={() => onAsk(question)}
      className="inline-flex min-h-9 items-center rounded-full border border-border bg-card px-3.5 py-1.5 text-center text-sm hover:border-border-strong">{question}</button>
  )
}

/**
 * PromptBento, loaded with the screen (not lazily): blank New chat centres its composer between the heading and these
 * cards, so cards that arrived a moment after the first paint made the composer drop and then jump up on every load.
 */
export function PromptBentoSlot(props: {
  questions: readonly SampleQuestion[]; routine: string | null; onAsk: (q: string) => void; onRoutine: (text: string) => void; className?: string
}) {
  if (!props.questions.length && !props.routine) return null
  return <PromptBento {...props} />
}
