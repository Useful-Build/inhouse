// The command palette (⌘K or Ctrl+K): run an action, or jump to a page, a task or a settings page, under filter tabs that
// Tab moves between (palette-view.ts decides what each tab lists). It loads the first time it opens (or when the browser is idle, App.tsx's prefetch), not with Today; the shortcuts that open it are in shell/shortcuts.ts.
import { Fragment, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useAllChats } from '../state/all-chats'
import { chatEntries, useCtx, useUi, type ChatEntry } from '../state/store'
import { display, nowOf } from '../state/display'
import { fmtShortAgo } from '../lib/format'
import { defaultFilter } from 'cmdk'
import { useTheme } from '@/lib/theme'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Icon, Kbd } from '../ui'
import { keepForToast } from '../ui/dialogs'
import { NO_MOTION } from '../ui/motion'
import { menuFor } from '../screens/settings/menu'
import { PAGES, SHORTCUTS } from '../shell/nav'
import { agent } from '../agent'
import { demoEnabled } from '../shell/demo'
import { emptyText, FILTER_LABEL, FILTERS, paletteGroups, stepFilter, type PaletteFilter } from './palette-view'

/** Words a settings page is also found by, by its tab: its earlier names and what is on it. */
const EXTRA: Record<string, string[]> = {
  'you-general': ['theme', 'dark mode', 'photo', 'dictation'],
  'you-permissions': ['always allowed', 'permissions'],
  'team-general': ['brand name', 'time zone', 'pause'],
  'team-modes': ['thinking', 'images'],
  'team-web': ['websites', 'internet'],
  'team-slack': ['slack', 'alerts', 'notices'],
  'team-spend': ['cap', 'budget', 'limit'],
  'team-data': ['access', 'export', 'delete'],
  'team-audit': ['audit log'],
}

/** Search matches what an item shows and its keywords, not its internal value (an id). */
const match = (_value: string, search: string, keywords?: string[]) => defaultFilter(keywords?.join(' ') ?? '', search)

/** Rows and group headings are each one 32px unit; the list is a whole number of them high (`--app-palette-list`) and
 *  scrolls a unit at a time, so no row is ever cut. */
const LIST = 'max-h-(--app-palette-list) snap-y snap-mandatory scroll-py-1.5 py-1.5'
const GROUP = 'py-0 [&_[cmdk-group-heading]]:flex [&_[cmdk-group-heading]]:h-8 [&_[cmdk-group-heading]]:snap-start [&_[cmdk-group-heading]]:items-end [&_[cmdk-group-heading]]:py-0 [&_[cmdk-group-heading]]:leading-6'
const ROW = 'h-8 snap-start rounded-md py-0'
const icon = (name: string) => <Icon name={name} size={18} className="text-foreground-3" />

export function CommandPalette() {
  const open = useUi(s => s.palette)
  const { patch } = useUi.getState()
  // What had focus when the palette opened: Escape gives focus back to it, and a window an item opens returns to it.
  const before = useRef<HTMLElement | null>(null)
  // Set when an item ran: its action decides where focus goes.
  const ran = useRef(false)

  /** Close first (no motion, so the dialog and its focus trap are gone at once), put focus back, then act. */
  const run = (fn: () => void) => {
    ran.current = true
    flushSync(() => patch({ palette: false }))
    if (before.current?.isConnected) before.current.focus()
    fn()
  }

  return (
    <Dialog open={open} onOpenChange={o => patch({ palette: o })}>
      <DialogContent showCloseButton={false} aria-describedby={undefined} overlayProps={{ className: NO_MOTION }}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast}
        // Escape closes only the palette, not the window, panel or Select mode under it (their window listeners).
        onEscapeKeyDown={e => e.stopPropagation()}
        className={`top-24 translate-y-0 gap-0 overflow-hidden rounded-2xl bg-popover p-0 shadow-menu sm:max-w-160 ${NO_MOTION}`}
        onOpenAutoFocus={() => { ran.current = false; before.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null }}
        onCloseAutoFocus={e => {
          e.preventDefault()
          if (ran.current) { ran.current = false; return }
          const back = before.current?.isConnected ? before.current : document.querySelector<HTMLElement>('main')
          back?.focus()
        }}>
        <DialogTitle className="sr-only">Search</DialogTitle>
        {/* Mounted only while open, so each opening starts on All with an empty search and New Task selected. */}
        <Palette run={run} close={() => patch({ palette: false })} />
      </DialogContent>
    </Dialog>
  )
}

function Palette({ run, close }: { run: (fn: () => void) => void; close: () => void }) {
  const started = useUi(s => s.started)
  const ctx = useCtx()
  const { resolved, setTheme } = useTheme()
  const { go, openSettings, openChat, newChat, showToast, resetDemo } = useUi.getState()
  const [filter, setFilter] = useState<PaletteFilter>('all')
  const [search, setSearch] = useState('')
  // The selected row, held here so a new tab starts with none: its rows then mount afresh and cmdk selects the first one,
  // as it does on opening. Left to cmdk alone, a tab change could leave no row selected, so Enter did nothing.
  const [selected, setSelected] = useState('')
  const showFilter = (next: PaletteFilter) => { if (next !== filter) { setFilter(next); setSelected('') } }
  const now = nowOf(), d = display()

  const groups = paletteGroups(filter, search, chatEntries(ctx.data, started, ctx.agent))
  // A search, and the Tasks tab, are over every task, not only the newest page.
  const older = useAllChats(filter === 'tasks' || (filter === 'all' && search.trim() !== ''))
  // Until the first list is in, an empty result says nothing about the person's tasks.
  const listStatus = ctx.data.resources.chat.status
  const first = (filter === 'all' || filter === 'tasks') && listStatus !== 'ready' ? listStatus : null
  const tasksState = first ?? older.state
  const retryTasks = first === 'error' ? () => { agent.retry('chat').catch(e => console.warn('Inhouse: could not read the tasks.', e)) } : older.onRetry
  const theme = resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'

  const draw = (kind: 'actions' | 'pages' | 'settings', heading?: string): ReactNode => {
    if (kind === 'actions') return (
      <CommandGroup key={kind} heading={heading} className={GROUP}>
        <CommandItem value="action:new-chat" keywords={['New Task']} className={ROW} onSelect={() => run(() => newChat())}>
          {icon('add')}<span className="flex-1">New Task</span>
          <span className="flex gap-1">{SHORTCUTS.newChat.keys.map(k => <Kbd key={k}>{k}</Kbd>)}</span>
        </CommandItem>
        <CommandItem value="action:theme" keywords={[theme, 'Theme', 'Dark', 'Light']} className={ROW} onSelect={() => run(() => setTheme(resolved === 'dark' ? 'light' : 'dark'))}>
          {icon(resolved === 'dark' ? 'light_mode' : 'dark_mode')}<span className="flex-1">{theme}</span>
        </CommandItem>
        {demoEnabled() && (
          <CommandItem value="action:reset" keywords={['Reset demo']} className={ROW} onSelect={() => run(() => { resetDemo(); showToast('Demo reset. Every change is cleared.') })}>
            {icon('restart_alt')}<span className="flex-1">Reset demo</span>
          </CommandItem>
        )}
      </CommandGroup>
    )
    if (kind === 'pages') return (
      <CommandGroup key={kind} heading={heading} className={GROUP}>
        {PAGES.map(n => (
          <CommandItem key={n.key} value={`page:${n.key}`} keywords={[n.label, ...(n.words ?? [])]} className={ROW} onSelect={() => run(() => go(n.key))}>
            {icon(n.icon)}<span className="flex-1">{n.label}</span>
          </CommandItem>
        ))}
      </CommandGroup>
    )
    return (
      <CommandGroup key={kind} heading={heading} className={GROUP}>
        {menuFor(agent.me()?.role).flatMap(sec => sec.pages).map(({ id: tab, icon: name, label }) => (
          <CommandItem key={tab} value={`settings:${tab}`} keywords={[label, 'Settings', ...(EXTRA[tab] ?? [])]} className={ROW} onSelect={() => run(() => openSettings(tab))}>
            {icon(name)}<span className="flex-1">{label}</span>
          </CommandItem>
        ))}
      </CommandGroup>
    )
  }
  const drawTasks = (tasks: ChatEntry[], heading?: string) => tasks.length > 0 && (
    <CommandGroup key="tasks" heading={heading} className={GROUP}>
      {tasks.map(c => (
        <CommandItem key={c.id} value={`chat:${c.id}`} keywords={[c.title]} className={ROW} onSelect={() => run(() => openChat(c.id))}>
          {icon(c.pinned ? 'keep' : 'chat_bubble')}
          <span className="min-w-0 flex-1 truncate">{c.title}</span>
          <span className="shrink-0 text-xs text-foreground-3 tabular-nums">{fmtShortAgo(c.at, now, d)}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  )

  return (
    // Escape closes the palette itself: a tooltip still opening on the button that opened it can otherwise take that
    // Escape. Tab and Shift+Tab move between the filter tabs and keep focus in the field, so typing goes on.
    <Command label="Search pages, tasks and settings" loop filter={match} value={selected} onValueChange={setSelected} onKeyDown={e => {
      // A key that ends an IME composition (picking a candidate) is the composition's, never the palette's.
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
      if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); showFilter(stepFilter(filter, e.shiftKey ? -1 : 1)) }
    }}>
      <div className="flex h-13 items-center gap-2 border-b border-divider pr-4 **:data-[slot=command-input-wrapper]:h-full **:data-[slot=command-input-wrapper]:flex-1 **:data-[slot=command-input-wrapper]:border-0 **:data-[slot=command-input-wrapper]:px-4">
        <CommandInput placeholder="Search pages, tasks and settings" value={search} onValueChange={setSearch} className="h-full text-md" />
        <span className="flex gap-1">{SHORTCUTS.palette.keys.map(k => <Kbd key={k}>{k}</Kbd>)}</span>
      </div>
      {/* The tabs never take focus (the field keeps it); a press on one leaves focus in the field too. */}
      <div role="tablist" aria-label="Filter" onMouseDown={e => e.preventDefault()} className="flex gap-1 border-b border-divider px-3 py-2">
        {FILTERS.map(f => (
          <button key={f} type="button" role="tab" id={`palette-tab-${f}`} aria-controls="palette-panel" aria-selected={f === filter} tabIndex={-1} data-filter={f}
            onMouseDown={e => e.preventDefault()} onClick={() => showFilter(f)}
            className={`rounded-md px-2.5 py-1 text-sm ${f === filter ? 'bg-fill-hover font-medium text-foreground' : 'text-foreground-3 hover:text-foreground'}`}>
            {FILTER_LABEL[f]}
          </button>
        ))}
      </div>
      {/* Focus stays in the field, so the tab change is said aloud here. */}
      <span role="status" className="sr-only">{`${FILTER_LABEL[filter]} tab`}</span>
      <div id="palette-panel" role="tabpanel" aria-labelledby={`palette-tab-${filter}`}>
      <CommandList className={LIST}>
        {tasksState === 'ready' && <CommandEmpty>{emptyText(filter, search)}</CommandEmpty>}
        {/* Keyed by the tab, so a new tab mounts its rows afresh and its first row is selected. */}
        <Fragment key={filter}>
          {groups.map(g => (g.kind === 'tasks' ? drawTasks(g.tasks, g.heading) : draw(g.kind, g.heading)))}
        </Fragment>
        {/* Shown whatever was typed: a search that couldn't look through every task says so. */}
        {tasksState === 'error' && (
          <CommandItem forceMount value="tasks:retry" className={ROW} onSelect={retryTasks}>
            {icon('refresh')}<span className="flex-1">Couldn't load your {first ? '' : 'older '}tasks. Try again</span>
          </CommandItem>
        )}
      </CommandList>
      {/* Outside the list, which holds only its options. */}
      {tasksState === 'loading' && <div role="status" className="px-4 pb-2 text-sm text-foreground-3">Loading your {first ? '' : 'older '}tasks…</div>}
      </div>
      <div onMouseDown={e => e.preventDefault()} className="flex flex-wrap items-center gap-4 border-t border-divider px-4 py-2 text-xs text-foreground-3">
        {([['↑↓', 'Navigate'], ['Enter', 'Open'], ['Tab', 'Filter'], ['Esc', 'Close']] as const).map(([k, what]) => (
          <span key={what} className="flex items-center gap-1.5"><Kbd>{k}</Kbd>{what}</span>
        ))}
      </div>
    </Command>
  )
}
