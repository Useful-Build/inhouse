import { useEffect, useRef, useState } from 'react'
import { agent } from '../agent'
import { traceOf, useTraces } from './chat/traces'
import { keepUnitsTogether } from '../agent/clock'
import type { RoutineDef } from '../agent'
import type { RoutineHistoryRun, RoutineRunOutcome } from '../agent/types'
import { flags, lastRunLine, routineRunLines, STAGE_TAGS, stageLocked, userName, whenOf } from '../state/derive'
import type { Instant } from '../agent/types'
import type { RoutineRunLine } from '../state/derive'
import { fmtNextRun, fmtWeekdayAt } from '../lib/format'
import { display, nowOf } from '../state/display'
import { useCtx, useUi } from '../state/store'
import { useChanged } from '../state/store-hooks'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { Button, EmptyState, Icon, IconButton, MenuItem, Page, PageHeader, StageTag, Switch } from '../ui'
import { Confirm, TAP } from '../ui/fields'
import { NO_MOTION } from '../ui/motion'
import { claimTrigger, rememberTrigger, restoreFocus, keepForToast } from '../ui/dialogs'
import { routineSwitch } from './routine-switch'
import { rowNextRun } from './routine-next-run'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'
import { RoutineRun } from './RoutineRun'

/** A routine as the page lists it: its id (the agent's), whether the demo's stage has it, and whether it is switched on. */
interface Item { r: RoutineDef; id: string; locked: boolean; on: boolean; key: string }

export function Routines() {
  const ctx = useCtx()
  const { newChat, showToast, clearToast } = useUi.getState()
  const phone = useUi(s => s.phone)
  const { S, agent: st, data } = ctx
  const paused = flags(ctx).pausedEff
  // A chat's routine card opens its routine's panel here: taken once, so coming back to Routines opens none.
  const [openId, setOpenId] = useState<string | null>(() => useUi.getState().routineOpen)
  useEffect(() => { if (useUi.getState().routineOpen !== null) useUi.getState().patch({ routineOpen: null }) }, [])
  const [deleting, setDeleting] = useState<Item | null>(null)
  const all: RoutineDef[] = [
    ...data.routines,
    ...st.routinesExtra.map(r => ({ need: 1 as const, rev: 1, by: userName(ctx), ...r, what: `Created in a task: "${r.what}"` })),
  ]
  // The product has no stages: a routine there is never locked, so it shows no stage tag (the server runs it).
  const list: Item[] = all.filter(r => !st.routinesDeleted[r.id] && !(r.inChat && stageLocked(ctx, r.need))).map(r => {
    const locked = stageLocked(ctx, r.need)
    const key = `r:${r.id}`
    return { r, id: r.id, locked, key, on: !locked && (st.toggles[key] ?? true) }
  })
  const open = list.find(it => it.id === openId) ?? null

  const actions = {
    run: (it: Item) => {
      // Shown once the run is taken; a refused run (one still going, the stage) has its own notice from the agent instead.
      agent.runRoutine(it.id).then(() => showToast(`${it.r.name} is running now`, { icon: 'play_arrow', ms: 4000 }), () => {})
    },
    pause: (it: Item) => {
      // The toast once the switch is saved; a refusal has the agent's own notice instead.
      agent.setToggle(it.key, routineSwitch(it, paused).turnsTo)
        .then(() => showToast(it.on ? `Paused ${it.r.name}` : `${it.r.name} is back on its schedule`, { icon: it.on ? 'pause' : 'play_arrow', ms: 4000 }), (e: unknown) => console.warn('Inhouse: the change was not saved.', e))
    },
    edit: (it: Item) => { setOpenId(null); newChat(`Change the "${it.r.name}" routine: `) },
    remove: (it: Item) => {
      // From the sheet, which closes: Cancel gives focus back to the routine's row. From the row's menu, to its button.
      if (openId) rememberTrigger(document.querySelector<HTMLElement>(`[data-routine-open="${CSS.escape(it.id)}"]`))
      setOpenId(null)
      setDeleting(it)
    },
  }
  const confirmDelete = () => {
    if (!deleting) return
    const { id, r } = deleting
    setDeleting(null)
    agent.deleteRoutine(id).then(() => showToast(`Deleted ${r.name}`, { icon: 'delete', undo: () => { agent.restoreRoutine(id); clearToast() } }), (e: unknown) => console.warn('Inhouse: the change was not saved.', e))
  }

  return (
    <Page>
      <PageHeader title="Routines" description="Jobs your Inhouse agent runs on a schedule. Ask for a new one in a task."
        actions={(
          <Button size="lg" onClick={() => newChat('Every Monday at 7, ')}>
            <Icon name="add" size={18} />New routine
          </Button>
        )} />
      <ListGate {...gateOf(data, 'routines')} what="your routines">
        {list.length === 0 && <EmptyState className="mt-6">No routines yet. Ask for one in a task.</EmptyState>}
      </ListGate>
      <ul className="mt-6 flex list-none flex-col gap-2.5 p-0">
        {list.map(it => {
          const { r, locked } = it
          const mode = modeOf(r, S, locked)
          const next = rowNextRun(it, paused, () => fmtWeekdayAt(r.next, display()))
          return (
            <li key={it.id} className={cn('relative flex items-center rounded-2xl border border-border bg-card transition-colors hover:bg-accent', phone ? 'flex-wrap gap-x-3 px-4 py-4' : 'gap-4 px-5 py-4.5')}>
              <div className="min-w-0 flex-1">
                <div className={`flex flex-wrap items-center gap-2 text-md font-strong ${locked ? 'text-foreground-3' : ''}`}>
                  {/* The name opens the details; its tap area covers the whole row. */}
                  <button type="button" aria-haspopup="dialog" data-routine-open={it.id} onClick={() => { rememberTrigger(); setOpenId(it.id) }} className="text-left after:absolute after:inset-0 after:rounded-2xl">{r.name}</button>
                  {locked && <StageTag tag={STAGE_TAGS[r.need]} />}
                </div>
                <div className={`mt-px text-sm ${locked ? 'text-muted-foreground' : 'text-foreground-3'}`}>{r.what}</div>
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
                  <Badge variant="secondary">
                    <Icon name="schedule" size={16} />{whenOf(r)}
                  </Badge>
                  {mode && <span>{mode}</span>}
                </div>
                {!phone && !locked && <div className="mt-2 text-sm text-pretty text-muted-foreground">{keepUnitsTogether(lastOf(st.routineRuns, r, nowOf()) || 'Not run yet')}</div>}
              </div>
              <div className="relative flex flex-none flex-col items-end gap-2.5 text-right">
                {!phone && <div className="text-xs text-muted-foreground">Next run<span className={`block text-sm font-medium ${locked ? 'text-foreground-3' : 'text-foreground'}`}>{next}</span></div>}
                <div className="flex items-center gap-1.5">
                  {!locked && <RoutineMenu item={it} phone={phone} paused={paused} actions={actions} />}
                  {/* The server says who may switch it (`canManage`: its creator or an Admin); absent means yes. */}
                  {/* The routine's own setting, paused or not: the pause shows as "Paused" beside it. */}
                  <Switch on={routineSwitch(it, paused).on} label={`${r.name} on or off`} onChange={locked || !manages(it) ? undefined : () => agent.setToggle(it.key, routineSwitch(it, paused).turnsTo)} />
                </div>
              </div>
              {/* A phone has no room beside the switch: the last run and the next run take the row's full width under it. */}
              {phone && (
                <div className="basis-full">
                  {!locked && <div className="mt-2 text-sm text-pretty text-muted-foreground">{keepUnitsTogether(lastOf(st.routineRuns, r, nowOf()) || 'Not run yet')}</div>}
                  {next && <div className="mt-2 text-xs text-muted-foreground">Next run <span className={`text-sm font-medium whitespace-nowrap ${locked ? 'text-foreground-3' : 'text-foreground'}`}>{next}</span></div>}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {open && <RoutineSheet item={open} phone={phone} paused={paused} actions={actions} onClose={() => setOpenId(null)} />}
      {deleting && (
        <Confirm label="Delete routine" title={`Delete ${deleting.r.name}?`} action="Delete" onCancel={() => setDeleting(null)} onConfirm={confirmDelete}>
          It stops running for everyone on the team. You can undo it right after.
        </Confirm>
      )}
    </Page>
  )
}

/** The routine's last-run line: the newest Run now from this session (the sheet's first line), else the agent's last run. */
const lastOf = (runs: { routine: string; at: Instant; result?: string }[], r: RoutineDef, now: number) => {
  const run = runs.find(x => x.routine === r.id) ?? r.last
  return run ? lastRunLine(run, now) : undefined
}

const modeOf = (r: RoutineDef, S: number, locked: boolean) =>
  r.need === 0 ? (S === 0 ? 'Read only' : 'Always on') : locked ? '' : S === 2 && !r.money ? 'Runs by itself, within limits' : 'Drafts wait for your approval'

type Actions = Record<'run' | 'pause' | 'edit' | 'remove', (it: Item) => void>

/** Whether this person may switch or delete it: the server's `canManage` (its creator or an Admin); absent means yes. */
const manages = (it: Item) => it.r.canManage !== false

function RoutineMenu({ item, phone, paused, actions }: { item: Item; phone: boolean; paused: boolean; actions: Actions }) {
  const items: [string, string, () => void, boolean?][] = [
    ['play_arrow', 'Run now', () => actions.run(item), paused],
    [item.on ? 'pause' : 'play_circle', item.on ? 'Pause' : 'Resume', () => actions.pause(item), !manages(item)],
    ['edit', 'Edit in a task', () => actions.edit(item)],
  ]
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton icon="more_horiz" label={`Actions for ${item.r.name}`} tip={false} size={18} className={cn(phone && TAP)} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={16} aria-label="Routine actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input">
        {items.map(([icon, t, go, disabled]) => (
          <MenuItem key={t} disabled={disabled} onSelect={go}>
            <Icon name={icon} size={18} />{t}
          </MenuItem>
        ))}
        <DropdownMenuSeparator className="mx-0 my-1" />
        <MenuItem variant="destructive" disabled={!manages(item)} onSelect={() => actions.remove(item)}>
          <Icon name="delete" size={18} />Delete
        </MenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** How it works, in plain words: one line under the schedule. Empty for a routine this stage doesn't have yet. */
const howOf = (r: RoutineDef, S: number, locked: boolean): [icon: string, text: string] | null =>
  locked ? null
    : r.need === 0 ? ['visibility', S === 0 ? 'Read only at Watch. It never changes a tool.' : 'It reads your tools and never changes them.']
      : S === 2 && !r.money ? ['bolt', 'It acts by itself, within your run limits.']
        : ['task_alt', 'Anything it drafts waits for your approval.']

/** A run's outcome as a sentence: "Morning check: read 5 tools, found 3 things" reads "Read 5 tools, found 3 things" under its name. */
const outcomeOf = (text: string, name: string) => {
  const t = text.toLowerCase().startsWith(`${name.toLowerCase()}:`) ? text.slice(name.length + 1).trim() : text
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/**
 * The open routine's last runs (route 86): undefined while they load, 'failed' when they couldn't be read. Asked again
 * after each Run now (`runNows`), on Try again (`attempt`), when the stage changes, and when a `routines` notice says a
 * run started or ended anywhere (the schedule, another tab's Run now). A reconnect or the window coming back sends that
 * notice too (the catch-up), so no timer asks meanwhile.
 */
function useRunHistory(id: string, runNows: number, attempt: number, stage: number): readonly RoutineHistoryRun[] | 'failed' | undefined {
  const [got, setGot] = useState<{ id: string; runs: readonly RoutineHistoryRun[] | 'failed' }>()
  const changed = useChanged(['routines'])
  useEffect(() => {
    let live = true
    agent.routineRunHistory(id).then(h => { if (live) setGot({ id, runs: h.runs }) }, (e: unknown) => {
      console.warn('Inhouse: could not read the last runs.', e)
      // A failed recheck keeps the list on screen; only a first read that fails shows the error.
      if (live) setGot(prev => (prev?.id === id && prev.runs !== 'failed' ? prev : { id, runs: 'failed' }))
    })
    return () => { live = false }
  }, [id, runNows, attempt, stage, changed])
  return got?.id === id ? got.runs : undefined
}

const RUN_ICON: Record<RoutineRunOutcome, [string, string]> = {
  done: ['check_circle', 'text-success'],
  failed: ['error', 'text-warning-text'],
  skipped: ['do_not_disturb_on', 'text-foreground-3'],
  running: ['progress_activity', 'text-brand'],
}

function RoutineSheet({ item, phone, paused, actions, onClose }: { item: Item; phone: boolean; paused: boolean; actions: Actions; onClose: () => void }) {
  useTraces()
  const ctx = useCtx()
  const { openTrace, newChat, patch } = useUi.getState()
  const { r, locked, on } = item
  const [attempt, setAttempt] = useState(0)
  // The run opened from Last runs (its report, read-only) shows in the sheet in place of the routine.
  const [run, setRun] = useState<RoutineRunLine & { chatId: string } | null>(null)
  const history = useRunHistory(r.id, ctx.agent.routineRuns.filter(x => x.routine === r.id).length, attempt, ctx.S)
  const how = howOf(r, ctx.S, locked)
  const me = userName(ctx)
  // Closing gives focus back to the row that opened the sheet, as Window does.
  const before = useRef<HTMLElement | null>(null)
  // It opens with focus on the sheet itself, so Close shows no focus ring or tooltip until someone tabs to it.
  const panel = useRef<HTMLDivElement>(null)
  const next = locked ? `Starts in ${STAGE_TAGS[r.need]}` : paused ? 'Paused with your Inhouse agent' : on ? fmtNextRun(r.next, display()) : "Off. It won't run until you turn it on."
  // Moving between the routine and a run keeps focus in the sheet (the line or Back that was pressed is gone).
  const show = (line: typeof run) => { setRun(line); panel.current?.focus() }
  const stepsOf = (l: RoutineRunLine) => (l.trace && traceOf(l.trace) ? l.trace : undefined)
  // The person's own new chat, with the report as its quote: the run's chat stays the team's and read-only.
  const ask = (quote: string) => { onClose(); newChat(); patch({ replyTo: quote }) }
  const runSteps = run && stepsOf(run)
  return (
    <Sheet open onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent ref={panel} side={phone ? 'bottom' : 'right'} showCloseButton={false} aria-describedby={undefined}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast}
        overlayProps={{ className: NO_MOTION }}
        onOpenAutoFocus={e => { before.current = claimTrigger(); e.preventDefault(); panel.current?.focus() }}
        // Unless something the sheet opened (the steps window) has taken focus already.
        onCloseAutoFocus={e => { e.preventDefault(); if (document.activeElement === document.body) restoreFocus(before.current) }}
        data-surface="window"
        className={cn('gap-0 overflow-hidden rounded-2xl border bg-window-surface shadow-menu', NO_MOTION, phone ? 'inset-2.5 h-auto w-auto' : 'inset-y-2.5 right-2.5 h-auto w-problem-panel sm:max-w-none')}>
        <div className="flex items-center gap-2 pt-3.5 pr-3.5 pl-6 text-xs text-muted-foreground">
          <Icon name="event_repeat" size={16} />Routine
          <div className="flex-1" />
          {!locked && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <IconButton icon="more_horiz" label={`More for ${r.name}`} tip={false} className={cn(phone && TAP)} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" collisionPadding={16} aria-label="More routine actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input">
                <MenuItem variant="destructive" disabled={!manages(item)} onSelect={() => actions.remove(item)}>
                  <Icon name="delete" size={18} />Delete
                </MenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <IconButton icon="close" label="Close" tip={false} onClick={onClose} className={cn(phone && TAP)} />
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-6 pt-3 pb-6">
          {run ? (
            <RoutineRun routineId={r.id} name={r.name} line={run} tap={phone ? TAP : undefined} onBack={() => show(null)} onAsk={ask}
              onSteps={runSteps ? () => { onClose(); openTrace(runSteps) } : undefined} />
          ) : (
            <>
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle className="text-2xl leading-heading font-semibold tracking-heading">{r.name}</SheetTitle>
              {locked && <StageTag tag={STAGE_TAGS[r.need]} />}
            </div>
            <p className="mt-1.5 text-base leading-note text-pretty text-foreground-3">{r.what}</p>

            <div className="mt-5.5 rounded-2xl border border-border bg-card px-5 py-4.5">
              <div className="flex items-center gap-3.5">
                <div className="min-w-0 flex-1">
                  <div className={cn('text-lg font-semibold tracking-card', locked && 'text-foreground-3')}>{whenOf(r)}</div>
                  <div className="mt-1 text-sm text-muted-foreground">{next}</div>
                </div>
                {/* The same switch as the routine's row (the `r:<id>` toggle); the server says who may switch it (`canManage`). */}
                {!locked && <Switch on={routineSwitch(item, paused).on} label={`${r.name} on or off`} onChange={manages(item) ? () => actions.pause(item) : undefined} />}
              </div>
              {how && (
                <div className="mt-3.5 flex items-center gap-2.25 border-t border-divider pt-3.5 text-sm text-foreground-3">
                  <Icon name={how[0]} size={16} weight={400} className="flex-none text-brand" />{how[1]}
                </div>
              )}
            </div>

            {!locked && (
              <div className="mt-3.5 flex flex-wrap gap-2">
                <Button size="lg" disabled={paused} onClick={() => actions.run(item)}><Icon name="play_arrow" size={18} />Run now</Button>
                <Button variant="outline" size="lg" onClick={() => actions.edit(item)}><Icon name="edit" size={17} />Edit in a task</Button>
              </div>
            )}

            <h3 className="mt-7.5 mb-1 text-sm font-semibold">Last runs</h3>
            {history === 'failed' ? (
              <div role="status" className="mt-1 flex flex-wrap items-center gap-2 text-sm text-foreground-3">
                {"Couldn't load the last runs."}
                <Button variant="ghost" size="sm" onClick={() => setAttempt(n => n + 1)}>Try again</Button>
              </div>
            ) : history === undefined ? (
              // A small skeleton while the last runs are read, so "Made by" below doesn't move when they land.
              <div role="status" data-runs-loading className="mt-2 flex flex-col gap-2">
                <span className="sr-only">Loading the last runs</span>
                <Skeleton aria-hidden="true" className="h-3.5 w-3/5 animate-none rounded-sm" />
                <Skeleton aria-hidden="true" className="h-3.5 w-2/5 animate-none rounded-sm" />
              </div>
            ) : history.length === 0 ? <p className="mt-2 text-sm text-foreground-3">Not run yet.</p> : (
              <ul aria-label="Last runs" className="m-0 list-none p-0">
                {routineRunLines(history, nowOf()).map((l, i) => {
                  const trace = stepsOf(l)
                  const [icon, tone] = RUN_ICON[l.outcome]
                  const { chatId } = l
                  const body = (
                    <>
                      <Icon name={icon} size={18} weight={400} className={cn('flex-none', tone)} />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium tabular-nums">{l.when}</div>
                        <div className={cn('mt-0.5 text-sm text-pretty', l.outcome === 'failed' ? 'text-warning-text' : 'text-muted-foreground')}>{outcomeOf(l.text, r.name)}</div>
                      </div>
                    </>
                  )
                  return (
                    <li key={l.key} data-run-line className={cn('flex items-center gap-3 py-3', i > 0 && 'border-t border-divider')}>
                      {/* A run with a chat opens it: its report, read-only. */}
                      {chatId
                        ? <button type="button" data-run-open onClick={() => show({ ...l, chatId })}
                            className="-mx-2 -my-1.5 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent">{body}</button>
                        : body}
                      {trace && <Button variant="ghost" size="sm" className="flex-none" onClick={() => { onClose(); openTrace(trace) }}>Steps<Icon name="chevron_right" size={16} /></Button>}
                    </li>
                  )
                })}
              </ul>
            )}

            {r.by && (
              <>
                <h3 className="mt-7 mb-1.5 text-sm font-semibold">Made by</h3>
                <p className="text-base text-foreground-2">{r.by === me ? 'You' : r.by}</p>
              </>
            )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
