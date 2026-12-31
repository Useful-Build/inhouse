import { useRef, useState } from 'react'
import { useChunk } from '@/lib/lazy-route'
import { undoAside } from '../state/today-visit'
import { stepLater } from './chat/step-data'
import { traceOf, useTraces } from './chat/traces'
import { plainSteps, sentence } from './activity/plain-steps'
import { useActivityActions } from './activity/ActionRows'
import { timeline } from './activity/timeline'
import type { ActionCard } from '../agent/types'
import { keepUnitsTogether, plainSpaces } from '../agent/clock'
import { activityRows, groupByDay } from '../state/derive'
import type { ActivityKind, ActivityRow } from '../state/derive'
import type { ActivityFilter } from '../state/store'
import { useCtx, useUi } from '../state/store'
import { daysBefore, fmtDayGroup, fmtWeekday } from '../lib/format'
import { display, nowOf } from '../state/display'
import { Sheet, SheetContent, SheetTitle } from '@/ui/sheet'
import { cn } from '@/lib/utils'
import { Button, EmptyState, Icon, IconButton, Page, PageHeader, SectionHeader } from '../ui'
import { Select } from '../ui/select-field'
import { SearchBox, TAP } from '../ui/fields'
import { NO_MOTION } from '../ui/motion'
import { claimTrigger, keepForToast, rememberTrigger, restoreFocus } from '../ui/dialogs'
import { ListGate } from '../ui/list-state'
import { ShowMore, useReveal } from '../ui/show-more'
import { agent } from '../agent'
import { LoadError } from '../ui/retry'
import { gateOf } from './list-gate'
import { goRoutine } from './routine-route'

// Approvals holds what needs you, so Activity only tells what happened.
const SHOW: Record<ActivityFilter, string> = { all: 'All activity', change: 'Changes' }
const SHOWS = Object.keys(SHOW) as ActivityFilter[]

/** What the sheet's top line calls a row: only "Needs you" asks for anything, so only it stands out. */
const STATUS: Record<ActivityKind, string> = { needs: 'Needs you', problem: 'Needs a look', change: 'Done', read: 'Checked' }

type Undo = NonNullable<ActivityRow['undo']>

export function Activity() {
  useTraces()
  const ctx = useCtx()
  const filter = useUi(s => s.actFilter)
  // The open line's sheet. Kept in the page, so coming back to Activity doesn't open the last line again.
  const [open, setOpen] = useState<string | null>(null)
  const patch = useUi(s => s.patch)
  const [query, setQuery] = useState('')
  // Both sides with plain spaces: a time typed as "6:04 AM" finds one written with a no-break space.
  const needle = plainSpaces(query.trim().toLowerCase())
  // The agent's actions (the demo's are its sample cards), listed under All and Changes alike.
  const actions = useActivityActions(needle)

  const all = activityRows(ctx)
  const rows = all.filter(r => (filter === 'all' || r.kind === filter) && (!needle || plainSpaces(`${r.text} ${r.who} ${r.why} ${r.result}`.toLowerCase()).includes(needle)))
  // The day's group as All chats names it: "Today", "Yesterday", else the row's own date ("Fri, Nov 13").
  const now = nowOf(), d0 = display()
  const dayName = (r: ActivityRow) => (r.day === 'Today' ? r.day : fmtDayGroup(r.at, now, d0) === 'Yesterday' ? 'Yesterday' : r.day)
  const actionDay = (a: ActionCard) => { const n = daysBefore(a.askedAt, now, d0); return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : fmtWeekday(a.askedAt, d0) }
  // Lines not read yet belong above any action older than the last one read, so those actions wait for them: Load more
  // then only ever adds below what's shown.
  const { today, earlier } = ctx.data.activity
  const readFrom = ctx.data.more.activity ? Math.min(...[...today, ...earlier].map(l => l.at.ms)) : -Infinity
  const days = timeline([
    ...groupByDay(rows).flatMap(d => d.rows.map(line => ({ day: dayName(d.rows[0]), entry: { at: line.at.ms, line } }))),
    ...(actions.rows ?? []).filter(a => a.askedAt.ms >= readFrom).map(action => ({ day: actionDay(action), entry: { at: action.askedAt.ms, action } })),
  ])
  // The page counts lines and actions together, newest first, across its days.
  const loadOlder = ctx.data.more.activity ? () => agent.loadMore('activity') : undefined
  const paged = useReveal(days.flatMap(d => d.entries.map(entry => ({ day: d.label, entry }))), { resetKey: `${filter}|${needle}`, load: loadOlder })
  const shownDays = days.map(d => ({ label: d.label, entries: paged.shown.filter(x => x.day === d.label).map(x => x.entry) })).filter(d => d.entries.length > 0)
  // The open row is looked up in every row, not just the shown ones, so a search typed behind the sheet doesn't close it.
  const openRow = open ? all.find(r => r.key === open) : undefined
  // Today's drafts are lines here too, so a page without them says so.
  const drafts = gateOf(ctx.data, 'problems')
  // The lines and the actions are separate reads that share the days by time: the days wait for both, so neither is drawn
  // and then moved by the other. A failed lines read still shows the actions, under its error.
  const reading = actions.rows === null
  const gate = gateOf(ctx.data, 'activity')
  const state = gate.state === 'ready' && reading ? 'loading' : gate.state
  // "Nothing here" only when neither the lines nor the actions show anything. While the server has more, held actions or
  // unread lines may still match, so the words cover only what was read.
  const readSoFar = loadOlder ? ' in the lines read so far' : ''
  const empty = filter === 'all' ? 'Nothing yet. Lines show here once your Inhouse agent starts working.'
    : loadOlder ? `No changes${readSoFar}.` : 'Nothing has been changed yet.'

  return (
    <Page>
      <PageHeader title="Activity" className="mb-5.5" />
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchBox value={query} onChange={setQuery} placeholder="Search activity" label="Search activity" className="grow basis-55" />
        <Select label="Filter activity" value={SHOW[filter]} options={SHOWS.map(k => SHOW[k])} onChange={v => { patch({ actFilter: SHOWS.find(k => SHOW[k] === v)! }); setOpen(null) }} minWidth={140} />
        <Button variant="outline" onClick={() => useUi.getState().go('results')}>Results</Button>
      </div>
      <ListGate {...gate} state={state} what="Activity">
        {days.length === 0 && !actions.failed && (needle
          ? <EmptyState variant="inline" className="mt-7">No lines match "{query.trim()}"{readSoFar}.</EmptyState>
          : <EmptyState className="mt-6">{empty}</EmptyState>)}
      </ListGate>
      {drafts.state === 'error' && <LoadError what="today's drafts" error={drafts.error} onRetry={drafts.onRetry} />}
      {actions.problem}
      {actions.around}
      {!reading && state !== 'loading' && <div ref={paged.box}>{shownDays.map(day => (
        <section key={day.label} aria-label={day.label}>
          <SectionHeader title={day.label} className="mt-6 mb-2.5" />
          {/* The All chats card: a 2px gap, so two hovered rows next to each other stay two rows. */}
          <ul className="m-0 flex list-none flex-col gap-0.5 rounded-2xl border border-border bg-card px-2 py-1">
            {day.entries.map(({ line: r, action }) => (r === undefined ? actions.row(action) : (
              <li key={r.key}>
                <button type="button" data-activity-row data-reveal aria-haspopup="dialog" onClick={() => setOpen(r.key)}
                  className={cn('flex min-h-13 w-full items-center gap-3.5 rounded-lg py-2 pr-3 pl-3 text-left transition-colors hover:bg-accent focus-visible:bg-accent',
                    open === r.key && 'bg-fill-hover hover:bg-fill-hover')}>
                  <Icon name="history" size={19} className="flex-none text-muted-foreground" />
                  <span className="min-w-0 flex-1 text-md text-pretty">{keepUnitsTogether(r.text)}</span>
                  {/* On the selected fill muted text falls under 4.5:1, so the open row's time steps up a level. */}
                  <span data-activity-time className={cn('flex-none text-sm whitespace-nowrap tabular-nums', open === r.key ? 'text-foreground-3' : 'text-muted-foreground')}>{r.t}</span>
                </button>
              </li>
            )))}
          </ul>
        </section>
      ))}<ShowMore of={paged} /></div>}
      {openRow && <ActivitySheet row={openRow} day={dayName(openRow)} onClose={() => setOpen(null)} />}
    </Page>
  )
}

/** One line, opened: what happened in one paragraph, its one action, and the steps behind it on request. */
function ActivitySheet({ row: r, day, onClose }: { row: ActivityRow; day: string; onClose: () => void }) {
  useTraces()
  useChunk(stepLater)
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  const { openProblem, undoHandled } = useUi.getState()
  const [stepsOpen, setStepsOpen] = useState(false)
  // Closing gives focus back to the row that opened the sheet, as Window does.
  const before = useRef<HTMLElement | null>(null)
  // It opens with focus on the sheet itself, so Close shows no focus ring or tooltip until someone tabs to it.
  const panel = useRef<HTMLDivElement>(null)
  const tap = phone ? TAP : undefined
  const trace = r.trace ? traceOf(r.trace) : null
  const steps = trace ? plainSteps(ctx.data, trace) : []
  const story = [r.why, r.result, r.by, r.fix ?? ''].map(sentence).filter(Boolean).join(' ')
  const undo = ({ type, id }: Undo) => {
    onClose()
    if (type === 'handled') undoHandled(id)
    else undoAside(id)
  }
  // The sheet and its button go away, so the review window gives focus back to the Activity row that opened the sheet
  // (after openProblem, which remembers what has focus now: this button).
  const review = (id: string) => { onClose(); openProblem(id); rememberTrigger(before.current) }

  return (
    <Sheet open onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent ref={panel} side={phone ? 'bottom' : 'right'} showCloseButton={false} aria-describedby={undefined}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast}
        overlayProps={{ className: NO_MOTION }}
        onOpenAutoFocus={e => { before.current = claimTrigger(); e.preventDefault(); panel.current?.focus() }}
        // Unless what the sheet opened (the review panel) has taken focus already.
        onCloseAutoFocus={e => { e.preventDefault(); if (document.activeElement === document.body) restoreFocus(before.current) }}
        data-surface="window"
        className={cn('gap-0 overflow-hidden bg-window-surface', NO_MOTION, phone ? 'inset-x-2.5 bottom-2.5 h-auto max-h-window-max w-auto rounded-2xl border shadow-menu' : 'w-activity-panel')}>
        <div className="flex items-center gap-1.5 pt-3.5 pr-3.5 pl-6 text-sm">
          <span className={cn('font-medium', r.kind === 'needs' ? 'text-warning-text' : 'text-foreground-2')}>{STATUS[r.kind]}</span>
          <span className="text-muted-foreground">· {day}, {r.t}</span>
          <div className="flex-1" />
          <IconButton icon="close" label="Close" tip={false} onClick={onClose} className={tap} />
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-6 pt-3 pb-6">
          <SheetTitle className="text-2xl leading-heading font-medium tracking-heading text-pretty">{keepUnitsTogether(r.text)}</SheetTitle>
          <p className="mt-3 text-base leading-prose text-foreground-2">{keepUnitsTogether(story)}</p>
          {(r.review || r.undo) && (
            <div className="mt-5 flex flex-wrap gap-2">
              {r.review
                ? <Button size="lg" className={tap} onClick={() => review(r.review!)}>Review the draft</Button>
                : <Button variant="outline" size="lg" className={tap} onClick={() => undo(r.undo!)}>Undo</Button>}
            </div>
          )}
          {/* A routine run's line opens its report on Routines, with the routine and list under it for Back. */}
          {r.run && !r.review && !r.undo && (
            <div className="mt-5 flex flex-wrap gap-2">
              <Button variant="outline" size="lg" className={tap} onClick={() => { onClose(); goRoutine(r.run!.routineId, r.run!.chatId) }}>Open run report<Icon name="chevron_right" size={16} /></Button>
            </div>
          )}
          {steps.length > 0 && (
            <div className="mt-7 border-t border-divider pt-5">
              <Button variant="ghost" aria-expanded={stepsOpen} aria-controls="activity-steps" onClick={() => setStepsOpen(o => !o)}
                className={cn('-ml-2.5 gap-1 px-2.5 font-medium text-foreground', tap)}>
                How your Inhouse agent worked it out<Icon name={stepsOpen ? 'expand_less' : 'expand_more'} size={18} className="text-muted-foreground" />
              </Button>
              {stepsOpen && (
                <ol id="activity-steps" className="m-0 mt-3 flex list-decimal flex-col gap-2 pl-5 text-base leading-normal text-foreground-2">
                  {steps.map((s, i) => <li key={i} className={s.failed ? 'text-destructive' : undefined}>{s.text}</li>)}
                </ol>
              )}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
