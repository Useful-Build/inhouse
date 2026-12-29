// See all: every chat, pinned first, then newest first grouped by day, with a search box that filters by title,
// a "···" menu on each row and Select for deleting several at once (the toast has Undo).
import { useCallback, useEffect, useRef, useState } from 'react'
import { chatAnswering, chatEntries, useCtx, useUi } from '../../state/store'
import { Button, EmptyState, Icon, Page, PageHeader, SectionHeader, SelectionBar } from '../../ui'
import { ChatRow, SuggestionChip } from '../../ui/chat'
import { useWaitingChats } from '../../shell/asks-count'
import { useAllChats } from '../../state/all-chats'
import { useUnread } from '../../state/unread'
import { SearchBox } from '../../ui/fields'
import { ListGate } from '../../ui/list-state'
import { selectAllWords, ShowMore, useReveal } from '../../ui/show-more'
import { gateOf } from '../list-gate'
import { fmtDayGroup } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { newTaskIdeas } from '../../state/new-task-ideas'
import { useChunk } from '@/lib/lazy-route'
import { setsChunk } from './fan-chunk'

export function ChatList() {
  const ctx = useCtx()
  const { data, agent: agentState } = ctx
  const chatsGate = gateOf(data, 'chat')
  // This page lists and searches every task, so it reads the pages past the first.
  const older = useAllChats(true)
  // The day's cards, for the suggestions under "No tasks yet": their own chunk, loaded with this list, not with Today.
  const sets = useChunk(setsChunk)
  const openChat = useUi(s => s.openChat)
  const newChat = useUi(s => s.newChat)
  const ask = useUi(s => s.ask)
  const deleteChats = useUi(s => s.deleteChats)
  const started = useUi(s => s.started)
  const phone = useUi(s => s.phone)
  // Every chat that is answering shows its dot, open or not (decision D9).
  const runs = useUi(s => s.runs)
  const views = useUi(s => s.views)
  const waitingChats = useWaitingChats()
  const unread = useUnread()
  const [q, setQ] = useState('')
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Record<string, true>>({})
  // The list the selection bar acts on: the bar centres on it.
  const content = useRef<HTMLDivElement>(null)
  const needle = q.trim().toLowerCase()
  const found = chatEntries(data, started, agentState).filter(c => c.title.toLowerCase().includes(needle))
  // Pinned lead the page, so the first page counts them first.
  const list = useReveal([...found.filter(c => c.pinned), ...found.filter(c => !c.pinned)], { resetKey: needle })
  const pinned = list.shown.filter(c => c.pinned)
  const rest = list.shown.filter(c => !c.pinned)
  // Grouped by the day each was last active: Today, Yesterday, Last 7 days, Earlier.
  const now = nowOf(), d0 = display()
  const dayOf = (c: (typeof found)[number]) => fmtDayGroup(c.at, now, d0)
  const groups: [string, typeof found][] = [
    ...(pinned.length ? [['Pinned', pinned] as [string, typeof found]] : []),
    ...[...new Set(rest.map(dayOf))].map(day => [day, rest.filter(c => dayOf(c) === day)] as [string, typeof found]),
  ]
  const pickedIds = found.filter(c => picked[c.id]).map(c => c.id)

  const endSelect = () => { setSelecting(false); setPicked({}) }
  // A pick only makes sense for what is on screen, so a new search clears it.
  const search = (v: string) => { setQ(v); setPicked({}) }
  // One handler for every row, the same until Select mode turns on or off, so a frame streaming into one chat redraws no other row.
  const onRow = useCallback((id: string) => {
    if (selecting) setPicked(p => { const n = { ...p }; if (n[id]) delete n[id]; else n[id] = true; return n })
    else openChat(id)
  }, [selecting, openChat])
  const remove = () => {
    deleteChats(pickedIds); endSelect()
    // The toolbar that had focus is gone: land on the first row left, else the list's fallback.
    requestAnimationFrame(() => {
      const main = document.querySelector('main')
      ;(main?.querySelector<HTMLElement>('[data-chat-row] [data-chat-open]') ?? main?.querySelector<HTMLElement>('[data-chat-fallback]'))?.focus()
    })
  }

  // Escape leaves Select mode, as in the Library.
  useEffect(() => {
    if (!selecting) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setSelecting(false); setPicked({}) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selecting])

  return (
    // The same Page column as every list page. Chats lays its screen out in a flex column, so the column takes the
    // full width (else it shrinks to its content). In Select mode the last row scrolls clear of the bar.
    <Page className="w-full pt-2">
      <div ref={content}>
        <PageHeader title="All tasks" className="mb-3.5" />
        <div className="flex items-center gap-2.5">
          <SearchBox value={q} onChange={search} placeholder="Search tasks" label="Search tasks" />
          <Button variant="outline" size="lg" aria-pressed={selecting} disabled={!selecting && found.length === 0} onClick={() => (selecting ? endSelect() : setSelecting(true))} className="flex-none">
            {selecting ? 'Done' : 'Select'}
          </Button>
          <Button variant="outline" size="lg" onClick={() => newChat()} className="flex-none gap-2">
            <Icon name="add" size={18} />New Task
          </Button>
        </div>
        <div ref={list.box}>
        {groups.map(([day, rows]) => (
          <section key={day} aria-label={day}>
            <SectionHeader title={day} className="mt-6 mb-2.5" />
            {/* A 2px gap, so two picked (or hovered) rows next to each other stay two rows. */}
            <div className="flex flex-col gap-0.5 rounded-2xl border border-border bg-card px-2 py-1">
              {rows.map(c => (
                <ChatRow key={c.id} chat={c} place="list" running={chatAnswering({ runs, views }, c.id)} picked={selecting ? !!picked[c.id] : undefined}
                  needsYou={waitingChats.has(c.id)} unread={unread.has(c.id)} onClick={onRow} />
              ))}
            </div>
          </section>
        ))}
        </div>
        <ShowMore of={list} />
        {/* What shows with no chats (M19): a search that found none, with Clear, or none at all, with questions to start one. */}
        {found.length === 0 && (
          <div tabIndex={-1} data-chat-fallback className="flex flex-col items-center outline-none">
            {chatsGate.state !== 'ready' ? (
              <div className="w-full"><ListGate {...chatsGate} what="your tasks" /></div>
            ) : older.state !== 'ready' ? null : needle ? (
              <>
                <EmptyState variant="inline" className="mb-3">No tasks match "{q.trim()}".</EmptyState>
                {/* The button goes with the empty state: focus goes back to the search box. */}
                <Button variant="outline" onClick={() => { search(''); content.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus() }}>Clear search</Button>
              </>
            ) : (
              <EmptyState className="mt-6 flex w-full flex-col items-center gap-3 py-8">
                <Icon name="forum" size={28} className="text-muted-foreground" />
                <span className="text-md font-medium text-foreground">No tasks yet</span>
                <span className="mt-1 flex flex-wrap justify-center gap-2">
                  {sets && sets.questionsOf(sets.setsOf(newTaskIdeas(ctx).deal)[0] ?? []).slice(0, 3).map(c => <SuggestionChip key={c.id} question={c.question} onAsk={x => { void ask(x) }} />)}
                </span>
              </EmptyState>
            )}
          </div>
        )}
        {/* The tasks past the first page, still being read or not read: under the rows found so far. */}
        <ListGate {...older} what="your older tasks" rows={1} />
        {/* Select mode: the last row scrolls clear of the bar, above a phone's home bar too. */}
        {selecting && <div aria-hidden="true" className="h-selection-room" />}
      </div>

      {selecting && (
        <SelectionBar label="Selected tasks" status={pickedIds.length ? `${pickedIds.length} selected` : 'Select tasks'} over={content}>
          {!phone && <Button variant="inverse" onClick={() => setPicked(Object.fromEntries(found.map(c => [c.id, true as const])))}>{selectAllWords(found.length, list.shown.length)}</Button>}
          <Button variant={pickedIds.length ? 'destructive' : 'inverse'} disabled={!pickedIds.length} onClick={remove}>
            <Icon name="delete" size={17} />Delete
          </Button>
        </SelectionBar>
      )}
    </Page>
  )
}
