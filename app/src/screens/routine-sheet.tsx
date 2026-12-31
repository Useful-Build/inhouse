// A routine's side sheet, opened from its row or a link to it (#/routines/<id>): its schedule and switch, Run now, its
// last runs (quiet ones folded, private ones locked, a question named by who it waits on), and a run's report in its
// place (#/routines/<id>/runs/<chatId>). A file the report saved opens a preview column beside it, the sheet widening.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode, RefObject } from 'react'
import { agent } from '../agent'
import { traceOf, useTraces } from './chat/traces'
import type { RoutineDef } from '../agent'
import type { RoutineHistoryRun, RoutineRunOutcome } from '../agent/types'
import type { TurnFile } from '../../shared/contract/runs'
import { checkOffValue, checkReads, STAGE_TAGS, userName } from '../state/derive'
import type { CheckRead } from '../state/derive'
import { CHECK_OFF_SETTING } from '../../shared/contract/settings-table'
import { fmtNextRun } from '../lib/format'
import { display, nowOf } from '../state/display'
import { useCtx, useUi } from '../state/store'
import { useChanged } from '../state/store-hooks'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Skeleton } from '@/components/ui/skeleton'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetTitle } from '@/ui/sheet'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton, LogoTile, MenuContent, MenuItem, StageTag, Switch } from '../ui'
import { TAP } from '../ui/fields'
import { NO_MOTION } from '../ui/motion'
import { claimTrigger, keepForToast, restoreFocus } from '../ui/dialogs'
import { MORNING_CHECK } from '../state/today'
import { tell } from './settings/write'
import { RoutineInstruction } from './routine-instruction'
import { RoutineRun, RunFilePreview } from './RoutineRun'
import { backToRoutine, closeRoutine, openRun } from './routine-route'
import { manages, onlyMakerLine, personLabel, personalSheetLine, rowOf, runRows, scheduleChip, toolsOf } from './routine-lines'
import type { Actions, Item, RunRow } from './routine-lines'
import { ShowMore, useReveal } from '../ui/show-more'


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
/** A line's icon: its outcome's, unless it waits on an answer, is private or was quiet. */
const iconOf = (l: RunRow): [string, string] =>
  l.kind === 'waiting' ? ['hourglass_empty', 'text-brand'] : l.kind === 'private' ? ['lock', 'text-foreground-3']
    : l.kind === 'quiet' ? ['check_circle', 'text-foreground-3'] : RUN_ICON[l.outcome]

/** A run's line by its chat, also among folded quiet runs. */
const lineOf = (rows: readonly RunRow[], chatId: string): RunRow | undefined =>
  rows.flatMap(r => [r, ...(r.folded ?? [])]).find(r => r.chatId === chatId)

/** Focus moves to the sheet's heading as it opens, and as it moves between the routine and a run. */
function useSheetHeading(chatId: string | null) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [chatId])
  return heading
}

/** The file the run's preview column shows (desktop only): its run's, so it closes when another run or the routine shows. */
function useRunPreview(chatId: string | null): [TurnFile | null, (file: TurnFile | null) => void] {
  const [previewed, setPreviewed] = useState<{ chatId: string; file: TurnFile } | null>(null)
  return [
    previewed !== null && previewed.chatId === chatId ? previewed.file : null,
    file => setPreviewed(file === null || chatId === null ? null : { chatId, file }),
  ]
}

/** The person's own new chat, with the report as its quote: the run's chat stays the team's and read-only. Back returns here. */
const askAbout = (quote: string) => { const { newChat, patch } = useUi.getState(); newChat(); patch({ replyTo: quote }) }

/** The sheet itself: its header with `menu` and Close, the body, and a previewed file's column beside them. */
function RoutinePanel({ routineId, phone, preview, onClosePreview, heading, menu, children }: {
  routineId: string; phone: boolean; preview: TurnFile | null; onClosePreview: () => void
  heading: RefObject<HTMLHeadingElement | null>; menu?: ReactNode; children: ReactNode
}) {
  // Closing gives focus back to the routine's row (or to what opened it, from elsewhere).
  const before = useRef<HTMLElement | null>(null)
  const wide = !phone && preview !== null
  return (
    <Sheet open onOpenChange={o => { if (!o) closeRoutine() }}>
      <SheetContent side={phone ? 'bottom' : 'right'} showCloseButton={false} aria-describedby={undefined}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast}
        overlayProps={{ className: NO_MOTION }}
        onOpenAutoFocus={e => { before.current = claimTrigger(); e.preventDefault(); heading.current?.focus() }}
        // Unless something the sheet opened (the steps window) has taken focus already.
        onCloseAutoFocus={e => { e.preventDefault(); if (document.activeElement === document.body) restoreFocus(rowOf(routineId) ?? before.current) }}
        data-surface="window" data-wide={wide || undefined}
        className={cn('flex-row gap-0 overflow-hidden bg-window-surface', NO_MOTION,
          phone ? 'inset-2.5 h-auto w-auto rounded-2xl border shadow-menu' : 'transition-all duration-350 ease-out motion-reduce:transition-none',
          !phone && (wide ? 'w-run-panel-wide' : 'w-problem-panel'))}>
        {wide && <RunFilePreview file={preview} onClose={onClosePreview} />}
        <div className={cn('flex min-h-0 flex-col', wide ? 'w-problem-panel flex-none' : 'min-w-0 flex-1')}>
          <div className="flex items-center gap-2 pt-3.5 pr-3.5 pl-6 text-xs text-muted-foreground">
            <Icon name="event_repeat" size={16} />Routine
            <div className="flex-1" />
            {menu}
            <IconButton icon="close" label="Close" tip={false} onClick={() => closeRoutine()} className={cn(phone && TAP)} />
          </div>
          <div className="min-h-0 flex-1 overflow-auto px-6 pt-3 pb-6">
            {children}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** A past run of a deleted routine: its report alone, since there's no routine left to go back to. */
export function DeletedRunSheet({ routineId, chatId, phone, onMissing }: { routineId: string; chatId: string; phone: boolean; onMissing: (chatId: string) => void }) {
  const [preview, setPreview] = useRunPreview(chatId)
  const heading = useSheetHeading(chatId)
  return (
    <RoutinePanel routineId={routineId} phone={phone} preview={preview} onClosePreview={() => setPreview(null)} heading={heading}>
      <RoutineRun routineId={routineId} chatId={chatId} tap={phone ? TAP : undefined} heading={heading}
        preview={phone ? undefined : preview} onPreview={phone ? undefined : setPreview}
        onBack={() => closeRoutine()} onAsk={askAbout} onMissing={onMissing} />
    </RoutinePanel>
  )
}

export function RoutineSheet({ item, chatId, phone, paused, actions }: { item: Item; chatId: string | null; phone: boolean; paused: boolean; actions: Actions }) {
  useTraces()
  const ctx = useCtx()
  const { openTrace } = useUi.getState()
  const { r, locked, on } = item
  const [attempt, setAttempt] = useState(0)
  const [quietOpen, setQuietOpen] = useState<string | null>(null)
  const [preview, setPreview] = useRunPreview(chatId)
  const history = useRunHistory(r.id, ctx.agent.routineRuns.filter(x => x.routine === r.id).length, attempt, ctx.S)
  const rows = Array.isArray(history) ? runRows(history, nowOf()) : null
  const runsList = useReveal<RunRow, HTMLDivElement>(rows ?? [], { resetKey: r.id })
  const how = howOf(r, ctx.S, locked)
  const me = userName(ctx)
  const personal = personalSheetLine(r, me)
  const heading = useSheetHeading(chatId)
  const next = locked ? `Starts in ${STAGE_TAGS[r.need]}` : !on ? "Off. It won't run until you turn it on." : paused ? 'Paused with your Inhouse agent' : fmtNextRun(r.next, display())
  const stepsOf = (l: { trace?: string }) => (l.trace && traceOf(l.trace) ? l.trace : undefined)
  // The steps window opens once the sheet has closed, so the address's move doesn't close it again.
  const steps = (trace: string) => closeRoutine(() => openTrace(trace))
  const run = chatId === null ? null : { chatId, line: rows ? lineOf(rows, chatId) : undefined }
  const runSteps = run?.line && stepsOf(run.line)
  return (
    <RoutinePanel routineId={r.id} phone={phone} preview={preview} onClosePreview={() => setPreview(null)} heading={heading}
      menu={!locked && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <IconButton icon="more_horiz" label={`More for ${r.name}`} tip={false} className={cn(phone && TAP)} />
          </DropdownMenuTrigger>
          <MenuContent align="end" collisionPadding={16} aria-label="More routine actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input">
            <MenuItem variant="destructive" disabled={!manages(item)} onSelect={() => actions.remove(item)}>
              <Icon name="delete" size={18} />Delete
            </MenuItem>
          </MenuContent>
        </DropdownMenu>
      )}>
      {run ? (
        <RoutineRun routineId={r.id} name={r.name} chatId={run.chatId} line={run.line} tap={phone ? TAP : undefined} heading={heading}
          preview={phone ? undefined : preview} onPreview={phone ? undefined : setPreview}
          onBack={() => backToRoutine(r.id)} onAsk={askAbout} onSteps={runSteps ? () => steps(runSteps) : undefined} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle ref={heading} tabIndex={-1} className="text-2xl leading-heading font-semibold tracking-heading outline-none">{r.name}</SheetTitle>
            {r.builtIn && <Badge variant="secondary" className="bg-brand-tint text-brand-text">Built in</Badge>}
            {locked && <StageTag tag={STAGE_TAGS[r.need]} />}
          </div>
          {r.what !== '' && <p className="mt-1.5 text-base leading-note text-pretty text-foreground-3">{r.what}</p>}

          <div className="mt-5.5 rounded-2xl border border-border bg-card px-5 py-4.5">
            <div className="flex items-center gap-3.5">
              <div className="min-w-0 flex-1">
                <div className={cn('text-lg font-semibold tracking-card', locked && 'text-foreground-3')}>{scheduleChip(r)}</div>
                <div className="mt-1 text-sm text-muted-foreground">{next}</div>
              </div>
              {/* The same switch as the routine's row (the `r:<id>` toggle), never moved by the agent's pause; the server says who may switch it (`canManage`). */}
              {!locked && <Switch on={item.on} label={`${r.name} on or off`} onChange={manages(item) ? () => actions.pause(item) : undefined} />}
            </div>
            {!locked && !manages(item) && <p data-only-maker className="mt-2 text-sm text-muted-foreground">{onlyMakerLine(r.by)}</p>}
            {(how || personal) && (
              <div className="mt-3.5 flex flex-col gap-2.25 border-t border-divider pt-3.5 text-sm text-foreground-3">
                {how && <div className="flex items-center gap-2.25"><Icon name={how[0]} size={16} weight={400} className="flex-none text-brand" />{how[1]}</div>}
                {personal && <div data-personal className="flex items-start gap-2.25"><Icon name="person" size={16} weight={400} className="mt-0.5 flex-none" />{personal}</div>}
              </div>
            )}
          </div>

          {!locked && (
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Button size="lg" disabled={paused} onClick={() => actions.run(item)}><Icon name="play_arrow" size={18} />Run now</Button>
              <Button variant="outline" size="lg" onClick={() => actions.edit(item)}><Icon name="edit" size={17} />Edit in a task</Button>
            </div>
          )}

          {r.instruction !== undefined && !locked && <RoutineInstruction name={r.name} text={r.instruction} className="mt-5" />}
          {r.builtIn && !locked && <CheckReads r={r} />}
          {r.id === MORNING_CHECK && !locked && (
            <button type="button" data-check-rules aria-haspopup="dialog" onClick={() => useUi.getState().openPop('rules')} className="group flex min-h-11 w-full items-center gap-3 rounded-lg text-left">
              <span className="flex-none text-sm font-semibold">Rules</span>
              <span className="min-w-0 flex-1 text-right text-sm text-muted-foreground">What your team told it to leave out</span>
              <Icon name="chevron_right" size={18} className="flex-none text-muted-foreground transition-colors group-hover:text-foreground" />
            </button>
          )}

          <div className="mt-7.5 mb-1 flex items-baseline gap-3">
            <h3 className="flex-1 text-sm font-semibold">Last runs</h3>
            {r.personal && r.personal.by !== me && <span className="text-sm text-muted-foreground">Private to {personLabel(r.personal.by)}</span>}
          </div>
          {history === 'failed' ? (
            <div role="status" className="mt-1 flex flex-wrap items-center gap-2 text-sm text-foreground-3">
              {"Couldn't load the last runs."}
              <Button variant="ghost" size="sm" onClick={() => setAttempt(n => n + 1)}>Try again</Button>
            </div>
          ) : rows === null ? (
            // A small skeleton while the last runs are read, so "Made by" below doesn't move when they land.
            <div role="status" data-runs-loading className="mt-2 flex flex-col gap-2">
              <span className="sr-only">Loading the last runs</span>
              <Skeleton aria-hidden="true" className="h-3.5 w-3/5 animate-none rounded-sm" />
              <Skeleton aria-hidden="true" className="h-3.5 w-2/5 animate-none rounded-sm" />
            </div>
          ) : rows.length === 0 ? <p className="mt-2 text-sm text-foreground-3">Not run yet.</p> : (
            <div ref={runsList.box}>
            <ul aria-label="Last runs" className="m-0 list-none p-0">
              {runsList.shown.map((l, i) => (
                <RunLine key={l.key} l={l} first={i === 0} name={r.name} open={quietOpen === l.key} trace={stepsOf(l)}
                  onOpen={l.chatId ? () => openRun(r.id, l.chatId!) : undefined}
                  onToggle={l.folded ? () => setQuietOpen(o => (o === l.key ? null : l.key)) : undefined}
                  onSteps={steps} />
              ))}
            </ul>
            <ShowMore of={runsList} />
            </div>
          )}

          {r.by && (
            <>
              <h3 className="mt-7 mb-1.5 text-sm font-semibold">Made by</h3>
              <p className="text-base text-foreground-2">{r.by === me ? 'You' : r.by}</p>
            </>
          )}
        </>
      )}
    </RoutinePanel>
  )
}

/**
 * The built-in check's "Reads" section: the store, always read, then each connected tool the check can leave out (the
 * brand's `t:check_off` setting). It opens folded to one line (the logos its routine row shows, and how many switches
 * are off), so a brand with many tools still sees Last runs without scrolling, and it folds again each time the
 * routine's view shows. An Admin switches a tool; a Member reads where each stands,
 * with no control to try. A change counts from the check's next run, which is what the toast says.
 */
function CheckReads({ r }: { r: RoutineDef }) {
  const ctx = useCtx()
  const showToast = useUi(s => s.showToast)
  const mayChange = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.editBrandSettings === true)
  const rows = checkReads(ctx)
  if (rows.length === 0) return null
  const off = rows.filter(t => !t.on).length
  const { logos } = toolsOf(ctx, r)
  const flip = (t: CheckRead) => {
    tell(agent.setSetting(CHECK_OFF_SETTING, checkOffValue(ctx.agent.settings[CHECK_OFF_SETTING], t.tool, !t.on)).then(() => {
      showToast(t.on ? `This check stops reading ${t.name} at its next run.` : `This check reads ${t.name} again at its next run.`)
    }))
  }
  return (
    <Collapsible data-check-reads className="mt-5">
      <h3 className="m-0">
        <CollapsibleTrigger className="group flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg text-left">
          <span className="text-sm font-semibold">Reads</span>
          {/* The routine's row shows these same logos. Open, the rows below name the tools, so the logos step out. */}
          <span aria-hidden="true" data-check-reads-logos className="flex min-w-0 flex-1 items-center group-aria-expanded:invisible">
            {logos.slice(0, 7).map((k, i) => <LogoTile key={`${k}-${i}`} k={k} size="sm" className={cn(i > 0 && '-ml-1.5 ring-2 ring-window-surface')} />)}
          </span>
          {/* Only the switches count here, so a folded section still says a tool is left out and never argues with the routine's row. */}
          {off > 0 && <span data-check-reads-off className="text-sm font-normal text-muted-foreground tabular-nums">{off} off</span>}
          <Icon name="expand_more" size={18} className="flex-none text-muted-foreground transition group-hover:text-foreground group-aria-expanded:rotate-180 motion-reduce:transition-none" />
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent>
        <p className="mb-1.5 text-sm text-pretty text-muted-foreground">
          {mayChange ? 'Switch a tool off and this check stops reading it. Tasks can still use it.' : 'Only admins can change what this check reads.'}
        </p>
        <ul aria-label="Tools this check reads" className="m-0 list-none p-0">
          {rows.map((t, i) => (
            <li key={t.tool} data-check-read={t.tool} data-read={t.on ? 'on' : 'off'} className={cn('flex min-h-11 items-center gap-3 py-2.25', i > 0 && 'border-t border-divider')}>
              <LogoTile k={t.tool} size="row" />
              <span className={cn('min-w-0 flex-1 text-base font-medium', !t.on && 'text-foreground-3')}>{t.name}</span>
              {t.always ? <span className="text-sm text-muted-foreground">Always read</span>
                : mayChange ? <Switch on={t.on} label={`Read ${t.name} in this check`} onChange={() => flip(t)} />
                  : <span className="text-sm text-muted-foreground">{t.on ? 'Read' : 'Off'}</span>}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * One line of Last runs. A run the viewer may read opens its report (an arrow says so); a private run is locked and
 * opens nothing; folded quiet runs open in place to list each one.
 */
function RunLine({ l, first, name, open, trace, onOpen, onToggle, onSteps }: {
  l: RunRow; first: boolean; name: string; open: boolean; trace?: string
  onOpen?: () => void; onToggle?: () => void; onSteps: (trace: string) => void
}) {
  const [icon, tone] = iconOf(l)
  const body = (
    <>
      <Icon name={icon} size={18} weight={400} className={cn('flex-none', tone)} />
      <div className="min-w-0 flex-1">
        <div className="font-medium tabular-nums">{l.when}</div>
        <div className={cn('mt-0.5 text-sm text-pretty', l.outcome === 'failed' && l.kind === 'plain' ? 'text-warning-text' : l.kind === 'waiting' ? 'text-brand-text' : 'text-muted-foreground')}>{outcomeOf(l.text, name)}</div>
      </div>
    </>
  )
  const press = 'flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1.5 -mx-2 -my-1.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent'
  return (
    <li data-run-line data-run-kind={l.kind} data-reveal={onToggle || onOpen ? undefined : true} tabIndex={onToggle || onOpen ? undefined : -1} className={cn('py-3', !first && 'border-t border-divider')}>
      <div className="flex items-center gap-3">
        {onToggle ? (
          <button type="button" data-run-fold data-reveal aria-expanded={open} onClick={onToggle} className={press}>
            {body}<Icon name="expand_more" size={18} className={cn('flex-none text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
          </button>
        ) : onOpen ? (
          <button type="button" data-run-open data-reveal onClick={onOpen} className={press}>
            {body}<Icon name="chevron_right" size={18} className="flex-none text-muted-foreground" />
          </button>
        ) : body}
        {trace && <Button variant="ghost" size="sm" className="flex-none" onClick={() => onSteps(trace)}>Steps<Icon name="chevron_right" size={16} /></Button>}
      </div>
      {open && l.folded && (
        <ul aria-label="Quiet runs" className="m-0 mt-2 ml-8 list-none border-l border-divider p-0 pl-3">
          {l.folded.map(k => <li key={k.key} className="flex gap-3 py-1 text-sm text-muted-foreground"><span className="w-36 flex-none tabular-nums">{k.when}</span>{k.text}</li>)}
        </ul>
      )}
    </li>
  )
}
