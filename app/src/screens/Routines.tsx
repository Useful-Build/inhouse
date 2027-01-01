import { useEffect, useState } from 'react'
import { agent } from '../agent'
import { keepUnitsTogether } from '../agent/clock'
import type { RoutineDef } from '../agent'
import { flags, uncap, userName } from '../state/derive'
import { fmtWeekdayAt } from '../lib/format'
import { display, nowOf } from '../state/display'
import { useCtx, useUi } from '../state/store'
import type { Ctx } from '../state/derive'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { Button, Dot, EmptyState, Icon, IconButton, InhouseMark, LogoTile, MenuContent, MenuItem, Page, PageHeader } from '../ui'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { Confirm, TAP } from '../ui/fields'
import { rememberTrigger } from '../ui/dialogs'
import { rowNextRun } from './routine-next-run'
import { ListGate } from '../ui/list-state'
import { ShowMore, useReveal } from '../ui/show-more'
import { gateOf } from './list-gate'
import { DeletedRunSheet, RoutineSheet } from './routine-sheet'
import type { Actions, Item } from './routine-lines'
import { closeRoutine, dropRoutineEntry, openRoutine, settleRoutineEntry, useRoutineRoute } from './routine-route'
import { doesWord, lastOf, listWords, manages, onlyMakerLine, personalNote, rowOf, scheduleChip, statusWord, toolsOf } from './routine-lines'

/** The schedule chip's clock: where a later trigger (a tool's event) will sit, so its tooltip says what it means now. */
const TRIGGER_TIP = 'Runs on a schedule. Later it can also run when a tool sends an event.'
/** How many team routines, and how many deleted ones, show before Show all. */
const TEAM_SHOWN = 20
const DELETED_SHOWN = 10
/** A built-in check stays restorable; a team routine is listed for 30 days. */
const restoreWords = (gone: readonly RoutineDef[]) => !gone.some(r => r.builtIn) ? "They don't run. Restore one within 30 days."
  : gone.every(r => r.builtIn) ? 'Built-in checks can be restored at any time.' : "They don't run. Restore one within 30 days. Built-in checks can be restored at any time."

export function Routines() {
  const ctx = useCtx()
  const { newChat, showToast, clearToast } = useUi.getState()
  const phone = useUi(s => s.phone)
  const { agent: st, data } = ctx
  const paused = flags(ctx).pausedEff
  const route = useRoutineRoute()
  // A chat's routine card opens its routine here: taken once, into the address, so Back closes it.
  useEffect(() => {
    const id = useUi.getState().routineOpen
    if (id === null) return
    useUi.getState().patch({ routineOpen: null })
    openRoutine(id)
  }, [])
  // A link the app didn't write (typed, or Today's report link) gets the list and the routine under it, so Back walks them.
  useEffect(() => { settleRoutineEntry() }, [route?.id, route?.chatId])
  const [deleting, setDeleting] = useState<Item | null>(null)
  const [purging, setPurging] = useState<RoutineDef | null>(null)
  const all: RoutineDef[] = [
    ...data.routines,
    ...st.routinesExtra.map(r => ({ need: 1 as const, rev: 1, by: userName(ctx), ...r, instruction: r.what, what: `Created in a task: "${r.what}"` })),
  ]
  const list: Item[] = all.filter(r => !st.routinesDeleted[r.id]).map(r => {
    const key = `r:${r.id}`
    return { r, id: r.id, key, on: st.toggles[key] ?? true }
  })
  // Listed until restored or removed for good: a delete asked for in a task shows no Undo, and the toast's lasts seconds.
  const gone = [...all, ...(data.deletedRoutines ?? []).filter(r => !all.some(x => x.id === r.id))].filter(r => st.routinesDeleted[r.id] && !st.routinesPurged[r.id])
  const gate = gateOf(data, 'routines')
  const open = route ? list.find(it => it.id === route.id) ?? null : null
  // A deleted routine's past run still opens, from the run's own record: only its read says whether there is one.
  const [missingRun, setMissingRun] = useState<string | null>(null)
  const unlisted = route !== null && open === null && gate.state === 'ready'
  const pastRun = unlisted && route.chatId !== null && route.chatId !== missingRun ? { id: route.id, chatId: route.chatId } : null
  // Any other link to a routine that isn't here (deleted, or never was) lands on the list, and says so.
  const missing = unlisted && pastRun === null
  useEffect(() => {
    if (!missing) return
    dropRoutineEntry()
    showToast("That routine isn't here any more.", { icon: 'info', key: 'route-notice' })
  }, [missing, showToast])
  const builtIn = list.filter(it => it.r.builtIn)
  const team = list.filter(it => !it.r.builtIn)
  const teamList = useReveal<Item, HTMLUListElement>(team, { first: TEAM_SHOWN })
  // A few of the latest deletes are what anyone comes back for.
  const goneList = useReveal<RoutineDef, HTMLUListElement>(gone, { first: DELETED_SHOWN })

  const actions: Actions = {
    run: (it: Item) => {
      // Shown once the run is taken; a refused run (one still going, the stage) has its own notice from the agent instead.
      agent.runRoutine(it.id).then(() => showToast(`${it.r.name} is running now`, { icon: 'play_arrow' }), () => {})
    },
    pause: (it: Item) => {
      // The toast once the switch is saved; a refusal has the agent's own notice instead.
      agent.setToggle(it.key, !it.on)
        .then(() => showToast(it.on ? `Paused ${it.r.name}` : `${it.r.name} is back on its schedule`, { icon: it.on ? 'pause' : 'play_arrow' }), (e: unknown) => console.warn('Inhouse: the change was not saved.', e))
    },
    // A new task: Back comes back to the routine.
    edit: (it: Item) => newChat(`Change the "${it.r.name}" routine: `),
    remove: (it: Item) => {
      // From the sheet, which closes first: Cancel gives focus back to the routine's row. From the row's menu, to its button.
      if (route) { rememberTrigger(rowOf(it.id)); closeRoutine(() => setDeleting(it)) } else setDeleting(it)
    },
  }
  const confirmDelete = () => {
    if (!deleting) return
    const { id, r } = deleting
    setDeleting(null)
    // A refused delete or Undo has the agent's own notice.
    const refused = (e: unknown) => console.warn('Inhouse: the change was not saved.', e)
    agent.deleteRoutine(id).then(() => showToast(`Deleted ${r.name}`, { icon: 'delete', undo: () => { agent.restoreRoutine(id).catch(refused); clearToast() } }), refused)
  }
  const restore = (r: RoutineDef) => {
    // A refusal (the routine limit, someone else changed it) has the agent's own notice.
    agent.restoreRoutine(r.id).then(() => showToast(`Restored ${r.name}`, { icon: 'check' }), (e: unknown) => console.warn('Inhouse: the routine was not restored.', e))
  }
  const confirmPurge = () => {
    if (!purging) return
    const { id, name } = purging
    setPurging(null)
    // A refusal has the agent's own notice.
    agent.purgeRoutine(id).then(() => showToast(`Removed ${name}`, { icon: 'delete' }), (e: unknown) => console.warn('Inhouse: the routine was not removed.', e))
  }
  const row = (it: Item) => <RoutineRow key={it.id} it={it} ctx={ctx} phone={phone} paused={paused} actions={actions} current={open?.id === it.id} />

  return (
    <Page>
      <PageHeader title="Routines" description="Jobs your Inhouse agent runs on a schedule. Ask for a new one in a task."
        actions={(
          <Button size="lg" onClick={() => newChat('Every Monday at 7, ')}>
            <Icon name="add" size={18} />New routine
          </Button>
        )} />
      <ListGate {...gate} what="your routines">
        {list.length === 0 && <EmptyState className="mt-6">No routines yet. Ask for one in a task.</EmptyState>}
      </ListGate>
      {builtIn.length > 0 && (
        <section aria-labelledby="routines-built-in" className="mt-7">
          <SectionHead id="routines-built-in" title="Built-in Checks" note="Set up by Inhouse" />
          <ul className="m-0 flex list-none flex-col gap-0.5 rounded-2xl border border-border bg-card p-1">{builtIn.map(row)}</ul>
          <p className="mx-1.5 mt-2 text-sm text-muted-foreground">Admins can change its times in a task. It never changes your tools.</p>
        </section>
      )}
      {team.length > 0 && (
        <section aria-labelledby="routines-team" className="mt-7">
          <SectionHead id="routines-team" title="Team Routines" note="Made by people on your team" />
          <ul ref={teamList.box} className="m-0 flex list-none flex-col gap-0.5 rounded-2xl border border-border bg-card p-1">{teamList.shown.map(row)}</ul>
          <ShowMore of={teamList} />
        </section>
      )}
      {gone.length > 0 && (
        <section aria-labelledby="routines-deleted" className="mt-7">
          <Collapsible>
            <div className="relative mb-2 flex min-h-7 items-center gap-2.5 px-1">
              <h2 id="routines-deleted" className="m-0 flex-none text-sm font-medium text-muted-foreground">
                {/* The whole row presses it. */}
                <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1 rounded-sm transition-colors after:absolute after:inset-0 hover:text-foreground">
                  Deleted <span className="ml-0.5 font-book">{gone.length}</span>
                  <Icon name="expand_more" size={16} className="flex-none -rotate-90 text-faint transition-transform group-aria-expanded:rotate-0 motion-reduce:transition-none" />
                </CollapsibleTrigger>
              </h2>
              <span className="min-w-0 flex-1 text-right text-sm text-muted-foreground">{restoreWords(gone)}</span>
            </div>
            {/* The room under the list is for Show all's focus ring, which the closing height would cut. */}
            <CollapsibleContent className="overflow-hidden pb-1 data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
              <ul ref={goneList.box} className="m-0 flex list-none flex-col rounded-2xl border border-border bg-card p-1">
                {goneList.shown.map(r => (
                  <li key={r.id} data-deleted-routine={r.id} data-reveal={r.canManage === false ? true : undefined} tabIndex={r.canManage === false ? -1 : undefined} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl py-1.5 pr-2.5 pl-4.5 text-routine-gone">
                    <span className="min-w-0 flex-1 text-foreground-3 wrap-anywhere">{r.name}</span>
                    {r.canManage === false
                      ? <span className="text-sm text-muted-foreground">{r.builtIn ? 'Only an admin can restore it.' : onlyMakerLine(r.by, 'restore')}</span>
                      : <Button variant="outline" size="sm" data-reveal aria-label={`Restore ${r.name}`} className={cn('text-foreground-3', phone && TAP)} onClick={() => restore(r)}>Restore</Button>}
                    {/* A built-in check has none: nothing but its Restore brings one back. */}
                    {r.canManage !== false && !r.builtIn && <DeletedMenu name={r.name} phone={phone} onRemove={() => setPurging(r)} />}
                  </li>
                ))}
              </ul>
              <ShowMore of={goneList} />
            </CollapsibleContent>
          </Collapsible>
        </section>
      )}
      {open && <RoutineSheet item={open} chatId={route?.chatId ?? null} phone={phone} paused={paused} actions={actions} />}
      {pastRun && <DeletedRunSheet key={pastRun.chatId} routineId={pastRun.id} chatId={pastRun.chatId} phone={phone} onMissing={setMissingRun} />}
      {deleting && (
        <Confirm label="Delete routine" title={`Delete ${deleting.r.name}?`} action="Delete" onCancel={() => setDeleting(null)} onConfirm={confirmDelete}>
          It stops running for everyone on the team. You can restore it from this page{deleting.r.builtIn ? ' at any time' : ' for 30 days'}.
        </Confirm>
      )}
      {purging && (
        <Confirm label="Remove routine" title={`Remove ${purging.name} for good?`} action="Remove" onCancel={() => setPurging(null)} onConfirm={confirmPurge}>
          Its past runs stay in Activity.
        </Confirm>
      )}
    </Page>
  )
}

function SectionHead({ id, title, note }: { id: string; title: string; note: string }) {
  return (
    <div className="flex items-center gap-2.5 px-1 pb-2">
      <h2 id={id} className="m-0 flex-1 text-sm font-medium text-muted-foreground">{title}</h2>
      <span className="text-sm text-muted-foreground">{note}</span>
    </div>
  )
}

function RoutineRow({ it, ctx, phone, paused, actions, current }: { it: Item; ctx: Ctx; phone: boolean; paused: boolean; actions: Actions; current: boolean }) {
  const { r } = it
  const status = statusWord(it.on, paused)
  const next = rowNextRun(it, paused, () => fmtWeekdayAt(r.next, display()))
  const me = userName(ctx)
  const personal = personalNote(r, me)
  const { keys: reads, names: readNames, logos } = toolsOf(ctx, r)
  const last = keepUnitsTogether(lastOf(ctx.agent.routineRuns, r, nowOf()) || 'Not run yet')
  const does = doesWord(r)
  const tools = reads.length > 0 ? `${reads.length} ${reads.length === 1 ? 'tool' : 'tools'}` : ''
  const words = tools && does ? `${tools}, ${uncap(does)}` : tools || does
  return (
    // The row whose sheet is open keeps its fill; its muted lines step up so they keep 4.5:1 on it in dark.
    <li className={cn('relative flex items-start gap-3.5 rounded-xl transition-colors hover:bg-accent', current && 'picked-muted bg-fill-hover hover:bg-fill-hover', phone ? 'flex-wrap px-3.5 py-4' : 'px-4.5 py-4')}>
      {r.builtIn
        ? <InhouseMark size={38} />
        : <span aria-hidden="true" className="flex size-9.5 flex-none items-center justify-center rounded-xl bg-fill text-foreground-3"><Icon name="event_repeat" size={18} /></span>}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-md font-strong">
          {/* The name opens the details; its tap area covers the whole row. */}
          <button type="button" data-reveal aria-haspopup="dialog" data-routine-open={it.id} onClick={() => { rememberTrigger(); openRoutine(it.id) }} className="text-left after:absolute after:inset-0 after:rounded-xl">{r.name}</button>
          {r.builtIn && <Badge variant="secondary" className="bg-brand-tint text-brand-text">Built in</Badge>}
        </div>
        {r.what !== '' && <div data-routine-what className="mt-px text-sm text-foreground-3">{r.what}</div>}
        <div className="mt-1.75 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm text-muted-foreground">
          <Badge variant="secondary" data-schedule-chip>
            <Tooltip>
              {/* The clock is the trigger's slot: a later trigger (a tool's event) takes its place. */}
              <TooltipTrigger asChild>
                <button type="button" aria-label={TRIGGER_TIP} className="relative z-1 inline-flex cursor-default rounded-full outline-none focus-visible:shadow-halo"><Icon name="schedule" size={14} /></button>
              </TooltipTrigger>
              <TooltipContent>{TRIGGER_TIP}</TooltipContent>
            </Tooltip>
            {scheduleChip(r)}
          </Badge>
          {logos.length > 0 && (
            <span role="img" aria-label={`${r.last?.write === undefined ? 'Reads' : 'Uses'} ${listWords(readNames)}`} className="flex items-center">
              {logos.slice(0, 7).map((k, i) => <LogoTile key={`${k}-${i}`} k={k} size="sm" className={cn(i > 0 && '-ml-1')} />)}
            </span>
          )}
          {words && <span>{words}</span>}
          {!r.builtIn && r.by && <span>{r.by === me ? 'Made by you' : `Made by ${r.by}`}</span>}
        </div>
        {personal && <div data-personal className="mt-2 flex items-center gap-1.75 text-sm text-foreground-3"><Icon name="person" size={16} className="flex-none" />{personal}</div>}
        {!phone && <div className="mt-2 text-sm text-pretty text-muted-foreground">{last}</div>}
      </div>
      <div className="relative flex flex-none flex-col items-end gap-0.75 text-right">
        <div data-routine-status className={cn('flex items-center gap-1.5 text-sm font-semibold', status === 'On' ? 'text-foreground' : 'text-muted-foreground')}>
          <Dot className={status === 'On' ? 'bg-success' : 'bg-fill-strong'} />{status}
        </div>
        {!phone && next && status === 'On' && <div className="text-sm text-muted-foreground">Next <span className="font-medium text-foreground">{next}</span></div>}
        <RoutineMenu item={it} phone={phone} paused={paused} actions={actions} />
      </div>
      {/* A phone has no room beside the status: the last run and the next run take the row's full width under it. */}
      {phone && (
        <div className="basis-full">
          <div className="mt-2 text-sm text-pretty text-muted-foreground">{last}</div>
          {next && <div className="mt-2 text-xs text-muted-foreground">Next run <span className="text-sm font-medium whitespace-nowrap text-foreground">{next}</span></div>}
        </div>
      )}
    </li>
  )
}

/**
 * Named apart from a live routine's "Actions for", so nobody takes a deleted one for a routine that still runs. It hides
 * while its button is out of view (a window made shorter): the row can be the last on the page, and the menu would hang
 * past the edge with it.
 */
function DeletedMenu({ name, phone, onRemove }: { name: string; phone: boolean; onRemove: () => void }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton icon="more_horiz" label={`More for ${name}`} tip={false} size={18} className={cn(phone && TAP)} />
      </DropdownMenuTrigger>
      <MenuContent align="end" collisionPadding={16} hideWhenDetached aria-label="Deleted routine actions" aria-labelledby={undefined} className="border-input">
        <MenuItem variant="destructive" onSelect={onRemove}>
          <Icon name="delete" size={18} />Remove now
        </MenuItem>
      </MenuContent>
    </DropdownMenu>
  )
}

function RoutineMenu({ item, phone, paused, actions }: { item: Item; phone: boolean; paused: boolean; actions: Actions }) {
  const items: [string, string, () => void, boolean?][] = [
    ['play_arrow', 'Run now', () => actions.run(item), paused],
    [item.on ? 'pause' : 'play_circle', item.on ? 'Pause' : 'Resume', () => actions.pause(item), !manages(item)],
    ['edit', 'Edit in a task', () => actions.edit(item)],
  ]
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton icon="more_horiz" label={`Actions for ${item.r.name}`} tip={false} size={18} className={phone ? TAP : '-mt-1 -mr-1.75'} />
      </DropdownMenuTrigger>
      <MenuContent align="end" collisionPadding={16} aria-label="Routine actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input">
        {items.map(([icon, t, go, disabled]) => (
          <MenuItem key={t} disabled={disabled} onSelect={go}>
            <Icon name={icon} size={18} />{t}
          </MenuItem>
        ))}
        <DropdownMenuSeparator className="mx-0 my-1" />
        <MenuItem variant="destructive" disabled={!manages(item)} onSelect={() => actions.remove(item)}>
          <Icon name="delete" size={18} />Delete
        </MenuItem>
      </MenuContent>
    </DropdownMenu>
  )
}
