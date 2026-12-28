// Settings: menu on the left, content on the right.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import { agent, demo } from '../agent'
import { keepUnitsTogether } from '../agent/clock'
import { STAGE_TAGS, listState, memberFor, stageLocked, userName } from '../state/derive'
import { backToSettingsMenu, useCtx, useUi } from '../state/store'
import { useLiveRead } from '../state/store-hooks'
import { Avatar, Button, EmptyState, Icon, IconButton, NavItem, PageHeader, SectionHeader, StageTag, Switch, SwitchLook } from '../ui'
import { Confirm, SearchBox, TAP } from '../ui/fields'
import { Select } from '../ui/select-field'
import { Badge } from '@/components/ui/badge'
import { ListLoading } from '../ui/list-state'
import { LoadError } from '../ui/retry'
import { InviteDialog } from './settings/InviteDialog'
import { Permissions } from './settings/Permissions'
import { Ceiling } from './settings/Ceiling'
import { WebsiteList } from './settings/WebsiteList'
import { SpendBar } from './settings/SpendBar'
import { GiveQuestion } from './settings/GiveQuestion'
import { allowance, mayEditNotify, mayEditWebsites, pageResources, showsRemove } from './settings/allowance'
import { readParts } from './settings/read-text'
import { single } from './settings/single'
import { tell } from './settings/write'
import { useNotifyChannels } from './settings/notify-channels'
import { waitingList } from './settings/waiting-list'
import { Input } from '@/components/ui/input'
import { PHOTO_MAX_BYTES, PHOTO_TYPES, PhotoDecodeError, squarePhoto } from '../ui/photo'
import { hasSlack, menuFor, settingsPage } from './settings/content'
import { useControlSize } from './settings/control-size'
import { TypedField, fieldProps } from './settings/TypedField'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { useTheme } from '@/lib/theme'
import { saveBlob } from '@/lib/save-file'
import type { Env, Row } from './settings/content'

/** Upload and Remove for a person's photo. Saved through the agent, so every avatar updates at once. */
function PhotoControl({ personId, locked }: { personId: string; locked: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const showToast = useUi(s => s.showToast)
  const pick = async (file: File | undefined) => {
    if (!file) return
    if (!PHOTO_TYPES.includes(file.type)) return showToast('Use a PNG, JPG or WebP image.', { icon: 'info', tier: 'error' })
    if (file.size > PHOTO_MAX_BYTES) return showToast('That image is over 5 MB. Choose a smaller one.', { icon: 'info', tier: 'error' })
    try { tell(agent.setPhoto(personId, await squarePhoto(file))) }
    catch (e) {
      if (e instanceof PhotoDecodeError) return showToast("That file isn't a readable image.", { icon: 'info', tier: 'error' })
      console.error('Inhouse: could not add the photo.', e)
      showToast("Couldn't add the photo.", { icon: 'info', tier: 'error' })
    }
  }
  const { button } = useControlSize()
  return (
    <div className="flex gap-2">
      <input ref={input} type="file" accept={PHOTO_TYPES.join(',')} aria-label="Photo file" hidden
        onChange={e => { void pick(e.target.files?.[0]); e.target.value = '' }} />
      <Button variant="outline" disabled={locked} onClick={() => input.current?.click()} {...button}>Upload</Button>
      <Button variant="outline" disabled={locked} onClick={() => tell(agent.setPhoto(personId, null))} {...button}>Remove</Button>
    </div>
  )
}

const RESOURCE_NAMES: Record<string, string> = {
  members: 'the team', rules: 'the approval rules', audit: 'the audit log', memory: 'what your Inhouse agent remembers',
  skills: 'your skills', models: 'your models', tools: 'your tools',
}

/** A question waiting before a setting is saved. */
interface Ask { title: string; text: string; action: string; gives?: true; go: () => void }

let savedTimer: ReturnType<typeof setTimeout> | undefined
let savedSeq = 0
/** Drops a "Saved" still waiting, and any an unanswered save would bring. */
const dropSaved = () => {
  savedSeq++
  clearTimeout(savedTimer)
}
/** A small "Saved" toast once typing stops, not one per keystroke: only for the latest save, once the server took it. */
const toastSaved = (write: Promise<unknown>) => {
  dropSaved()
  const mine = savedSeq
  write.then(() => {
    if (mine === savedSeq) savedTimer = setTimeout(() => useUi.getState().showToast('Saved', { icon: 'check', key: 'saved' }), 600)
  }, () => undefined) // A refusal is told by `tell` and the agent's own notice.
}

/**
 * A settings text field. A plain field saves as you type. A typed one (an amount, an email) is checked when it loses
 * focus or on Enter: a wrong value shows why under the field and isn't saved; a right one is saved, in its tidy form.
 */
function TextField({ row, disabled }: { row: Row; disabled: boolean }) {
  return row.type
    ? <TypedField key={row.key} row={row} type={row.type} disabled={disabled} />
    : <PlainField row={row} disabled={disabled} />
}

/**
 * A plain field saves as you type. The registry refuses an empty value and one over 80 characters (the name and the
 * sign-off), so those aren't saved: the field says why and keeps what was typed.
 */
export function PlainField({ row, disabled }: { row: Row; disabled: boolean }) {
  const [draft, setDraft] = useState(row.value)
  const [saved, setSaved] = useState(row.value)
  // The field's own save comes back trimmed: that is no change made elsewhere, so the space being typed after stays.
  if (saved !== row.value) { setSaved(row.value); if (row.value !== draft.trim()) setDraft(row.value) }
  const error = !draft.trim() ? "This can't be empty." : draft.length > 80 ? 'Use 80 characters or fewer.' : null
  const errorId = `field-error-${row.key}`
  const { field } = useControlSize()
  return (
    <div className="flex max-w-full flex-col items-end gap-1.5">
      <Input {...fieldProps(row, disabled, field)} value={draft} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
        onChange={e => {
          setDraft(e.target.value)
          if (!e.target.value.trim() || e.target.value.length > 80) return
          const write = agent.setSetting(row.key!, e.target.value)
          tell(write, row)
          toastSaved(write)
        }} />
      {error && <p id={errorId} className="m-0 w-55 max-w-full text-sm text-destructive-text">{error}</p>}
    </div>
  )
}

/** A team setting's value as text, on a phone: on its own line under the row's description, whatever the kind. */
function ReadValue({ row, on }: { row: Row; on: boolean }) {
  // A part never breaks inside, and the dot goes with the part after it, so no line starts or ends on a stranded dot.
  const parts = (p: string[]) => p.map((t, i) => <span key={t} className="whitespace-nowrap">{i > 0 && '\u00b7 '}{t}</span>).flatMap((e, i) => i > 0 ? [' ', e] : [e])
  const text = readParts(row, on)
  const shown = typeof text === 'string' ? text : parts(text)
  return shown ? <div className="mt-1.5 text-base text-pretty text-foreground-2">{shown}</div> : null
}

/** A description whose every separator dot is held to the word before it, so a line never starts with one. */
function descNode(desc: string) {
  return keepUnitsTogether(desc).replaceAll(' \u00b7 ', '\u00a0\u00b7 ')
}

function Control({ row, locked, on, onToggle, onAsk, readOnly, denied, caption }: { row: Row; locked: boolean; on: boolean; onToggle: () => void; onAsk: (a: Ask) => void; readOnly: boolean; denied: boolean; caption?: string }) {
  const { button, field } = useControlSize()
  // A button, action or photo upload the person's role doesn't allow isn't offered (S5).
  if (denied && (row.kind === 'button' || row.kind === 'photo')) return null
  // A team setting on a phone is read, not changed: its value shows as text under the description (see ReadValue).
  if (readOnly && row.kind !== 'button' && row.kind !== 'photo') return null
  switch (row.kind) {
    case 'select': {
      const save = (v: string) => { if (row.save) row.save(v); else tell(agent.setSetting(row.key!, v), row); row.onChange?.(v) }
      // A row with labels shows them and saves the value behind the one picked (an unknown saved value shows as it is).
      const shown = (v: string) => row.labels?.[v] ?? v
      const valueOf = (label: string) => Object.keys(row.labels ?? {}).find(k => row.labels![k] === label) ?? label
      const select = <Select size={field} label={row.title} value={shown(row.value)} options={(row.options ?? []).map(shown)} disabled={locked || !row.key} display={row.display} onChange={l => {
        const v = valueOf(l)
        const q = row.confirm?.(v)
        if (q) onAsk({ ...q, go: () => save(v) })
        else save(v)
      }} />
      return row.tag
        ? <span className="inline-flex flex-wrap items-center justify-end gap-2.5"><Badge variant={row.tagVariant ?? 'warning'}>{row.tag}</Badge>{select}</span>
        : select
    }
    case 'text':
      return <TextField row={row} disabled={locked || !row.key} />
    case 'value':
      return row.value ? <span className="text-right text-base text-foreground-2">{row.value}</span> : null
    case 'button':
      return <Button variant="outline" aria-label={row.ariaLabel} disabled={locked || !row.onClick || row.busy} onClick={row.onClick} {...button}>{row.value}</Button>
    case 'toggle':
      return <Switch on={on} label={row.title} onChange={locked ? undefined : onToggle} />
    case 'mode':
      return (
        <div className="flex flex-wrap items-center gap-4.5 @xl:flex-nowrap">
          {/* The visible words are in the name ("Thinking effort: Smart"), so a voice command by label works. */}
          <div className="flex flex-col gap-1.5">
            {/* Below the card's @xl width the rows wrap and the section's top caption is hidden, so the first picker carries it. */}
            {caption && <span className="text-xs text-muted-foreground @xl:hidden">{caption}</span>}
            <Select size={field} label={`Thinking effort: ${row.title}`} value={row.value} options={row.options ?? []} onChange={v => tell(agent.setSetting(row.key!, v), row)} />
          </div>
          {/* The switch's visible label: whether the team can use this model. */}
          <span className="inline-flex min-h-8 items-center gap-2">
            <Switch on={!!row.switchOn} label={`${row.title}: the team can use this model`} reason={row.switchTip} onChange={() => tell(agent.setSetting(row.switchKey!, row.switchOn ? 'off' : 'on'), row)} />
            <span aria-hidden="true" className="w-6 text-sm text-foreground-3">{row.switchOn ? 'On' : 'Off'}</span>
          </span>
        </div>
      )
    case 'photo':
      return <PhotoControl personId={row.avatar!.who} locked={locked} />
  }
}

/** Saves a file from the browser. */
function download(file: string, text: string, type: string) {
  saveBlob(file, new Blob([text], { type }))
}

/** The audit log's first page again (new lines join the top). */
const readAudit = () => agent.refresh('audit')

export function Settings() {
  const ctx = useCtx()
  const { agent: st, data } = ctx
  const { usage } = data
  // Selectors, not the whole store: typing anywhere else in the app doesn't render Settings again.
  const setTab = useUi(s => s.setTab)
  const phone = useUi(s => s.phone)
  const setMenu = useUi(s => s.setMenu)
  const { button } = useControlSize()
  // The actions never change: read once, not subscribed.
  const ui = useUi.getState()
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const [inviting, setInviting] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const more = useRef(single((list: 'audit' | 'members') => agent.loadMore(list), setLoadingMore)).current
  const contentRef = useRef<HTMLDivElement>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  // A "Saved" doesn't follow the person off the page, whether it waits for typing to stop or for the server.
  useEffect(() => dropSaved, [])
  // A Memory page re-reads memory when it opens: what the agent saved since the app started isn't in the first read.
  const readsMemory = pageResources(setTab).includes('memory')
  useEffect(() => { if (readsMemory) agent.refreshMemory().catch(() => undefined) }, [readsMemory, setTab])
  // Team memory reads what waits for an OK when it opens, for someone who may approve. Unread (or refused): no section.
  const approves = setTab === 'team-memory' && !!me?.can.approveMemory
  const [waitingStore] = useState(() => waitingList({
    waitingMemory: () => agent.waitingMemory(),
    reviewMemory: (key, rev, approved) => agent.reviewMemory(key, rev, approved),
    refreshMemory: () => agent.refreshMemory(),
    toast: (text, opts) => ui.showToast(text, opts),
  }))
  const waitingState = useSyncExternalStore(waitingStore.subscribe, waitingStore.get)
  // The list shows only while `approves` (see `waiting` in env), so leaving the page needs no reset here.
  useEffect(() => { if (approves) void waitingStore.open() }, [approves, waitingStore])
  // A fact saved or decided elsewhere (the agent in a chat, another Admin) while the page is open: the waiting list again.
  useEffect(() => (approves ? agent.onChanged(['memory'], () => void waitingStore.changed()) : undefined), [approves, waitingStore])
  // The audit log is read again when its page opens and, while it is open, whenever a change may have added a line. One
  // read at a time: a change that lands while a read is out reads once more after it (one write often sends two notices,
  // and the read on its way may have left before the second line was written).
  useLiveRead(['audit'], readAudit, { on: pageResources(setTab).includes('audit') })
  // Phone: the menu alone, or the picked page alone with Back to the menu (the store forgets which when Settings is left).
  const atMenu = phone && setMenu
  // A new screen starts at its top.
  useLayoutEffect(() => {
    if (!phone) return
    const main = document.querySelector('main')
    if (main) main.scrollTop = 0
  }, [phone, atMenu, setTab])

  // Desktop: the page content scrolls in its own area, and each settings page keeps its own scroll position.
  const positions = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    if (phone || !contentRef.current) return
    contentRef.current.scrollTop = positions.current.get(setTab) ?? 0
  }, [setTab, phone])

  // The Slack notices page reads its channels while it's open; an Admin also reads the picker.
  const notify = useNotifyChannels(setTab === 'team-slack' && hasSlack(data.tools), mayEditNotify(me?.can))
  const pick = (k: string) => ui.patch({ setTab: k, setMenu: false })
  const { theme, setTheme } = useTheme()
  // Export everything's check-then-download, one at a time: a second click while route 96 is still planning shares the
  // first click's promise, so it never starts a second export (and a second audit line).
  const exportInFlight = useRef<Promise<void> | null>(null)
  const env: Env = {
    agent: st, data,
    spent: usage.total,
    openSettings: ui.openSettings, newChat: ui.newChat,
    goSkills: () => ui.go('skills'),
    togglePause: ui.togglePause,
    theme, setTheme,
    toast: (text, opts) => ui.showToast(text, opts),
    forget: key => {
      // Said once it is saved; a refusal has the agent's own notice instead.
      const refused = (e: unknown) => console.warn('Inhouse: the change was not saved.', e)
      agent.forgetMemory(key, true).then(() => ui.showToast("Forgotten. Your Inhouse agent won't use this any more.", { undo: () => { agent.forgetMemory(key, false).catch(refused); ui.clearToast() } }), refused)
    },
    download,
    setRole: (id, role) => { tell(agent.setMemberRole(id, role)) },
    me,
    invite: () => setInviting(true),
    removeMember: id => { agent.removeMember(id).catch((e: unknown) => { tell(Promise.reject(e)) }) },
    product: demo === null,
    loadingMore,
    loadMore: list => { more(list) },
    exportFromServer: agent.auditExportUrl() ? () => { window.location.assign(agent.auditExportUrl()!) } : null,
    // Route 96 first: a refusal stays in the app (content.ts says why) instead of replacing it with a JSON page. Then route
    // 95 streams its own download (Content-Disposition), so the page stays where it is while the file arrives.
    exportDataFromServer: agent.dataExportUrl() ? () => {
      exportInFlight.current ??= (async () => {
        await agent.checkDataExport()
        window.location.assign(agent.dataExportUrl()!)
      })().finally(() => { exportInFlight.current = null })
      return exportInFlight.current
    } : null,
    notify,
    waiting: approves ? { state: waitingState, decide: waitingStore.decide, retry: () => { void waitingStore.read() } } : undefined,
  }
  const page = settingsPage(setTab, env)
  // The first part whose list is still being read: its loading rows stand in its place, so nothing else on the page moves.
  const onItsWay = page.sections.find(sec => sec.needs?.some(k => listState(data, k) === 'loading'))
  // Slack notices is listed only for a brand with Slack connected.
  const menu = menuFor(data.tools, agent.me()?.role)
  const readOnly = phone && setTab.startsWith('team-')
  // The note is for a page where a control became text; a page of buttons and plain facts has nothing to explain.
  const hidesControls = readOnly && page.sections.some(sec => sec.rows.some(r => r.kind === 'toggle' || r.kind === 'select' || r.kind === 'text' || r.kind === 'mode'))

  // Search: a menu page matches by its name, or by the name or text of any row on it.
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const found = (() => {
    if (!needle) return null
    const hits = new Map<string, string[]>()
    for (const { id: k, label } of menu.flatMap(sec => sec.pages)) {
      const p = settingsPage(k, env)
      const rows = p.sections.flatMap(sec => sec.rows).filter(r => `${r.title} ${r.desc} ${r.keywords ?? ''}`.toLowerCase().includes(needle)).map(r => r.title)
      const pageHit = `${label} ${p.title} ${p.keywords ?? ''}`.toLowerCase().includes(needle)
      if (pageHit || rows.length) hits.set(k, [...new Set(rows)].slice(0, 3))
    }
    return hits
  })()
  // From the search box: Down goes into the rows, Enter opens the first match. Not while an input method is composing, whose keys these are.
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.currentTarget.closest('nav')?.querySelector<HTMLElement>('[data-nav-row]')?.focus()
    } else if (e.key === 'Enter' && found) {
      const first = menu.flatMap(sec => sec.pages).find(p => found.has(p.id))
      if (first) pick(first.id)
    }
  }

  return (
    <div className={phone ? 'relative flex min-h-below-topbar flex-wrap content-start' : 'relative flex min-h-0 grow basis-0'}>
      {(!phone || atMenu) && (
      <nav aria-label="Settings" className={`box-border flex-none pt-3.5 ${phone ? 'w-full px-(--app-pad-x) pb-14' : 'w-settings-nav overflow-y-auto px-3.5 pb-7.5'}`}>
        {phone && <PageHeader title="Settings" className="mb-4" />}
        <SearchBox value={query} onChange={setQuery} placeholder="Search settings" label="Search settings" size={phone ? 'default' : 'sm'} onKeyDown={onSearchKey} />
        {menu.map(sec => {
          const pages = sec.pages.filter(p => !found || found.has(p.id))
          if (pages.length === 0) return null
          // Brand settings: anyone who can't change them sees a lock on the heading, with the reason in a tooltip.
          const lockedForMe = sec.team && me?.can.editBrandSettings === false
          return (
            <div key={sec.id} role="group" aria-labelledby={`settings-sec-${sec.id}`}>
              <div className="flex items-center gap-1.5 px-2.5 pt-5 pb-1.5 text-xs font-medium text-muted-foreground">
                <span id={`settings-sec-${sec.id}`}>{sec.label}</span>
                {lockedForMe && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button type="button" aria-label="Only admins can change these. Ask an admin." className="flex rounded-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                        <Icon name="lock" size={14} />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>Only admins can change these</TooltipContent>
                  </Tooltip>
                )}
              </div>
              <div className={cn('flex flex-col', !phone && 'gap-0.5')}>
              {pages.map(({ id: k, icon, label }) => {
                const sel = setTab === k
                const rows = found?.get(k) ?? []
                return (
                  <NavItem key={k} data-nav-row icon={icon} label={label} size={phone ? 'tap' : 'fit'} className={cn(!phone && 'text-sm')} active={sel && !phone}
                    detail={rows.length > 0 ? rows.join(' · ') : undefined} onClick={() => pick(k)} />
                )
              })}
              </div>
            </div>
          )
        })}
        {/* The search field's own Clear button takes it back to the full menu. */}
        {found && found.size === 0 && <p role="status" className="mx-2.5 mt-6 text-sm text-foreground-3">No settings match "{query.trim()}".</p>}
      </nav>
      )}
      {/* The same fading hairline as the sidebar's. On its own element, since both sides of it scroll. */}
      {!phone && <i aria-hidden="true" className="side-rule relative flex-none" />}
      {!atMenu && (
      <div ref={contentRef} onScroll={phone ? undefined : () => { positions.current.set(setTab, contentRef.current!.scrollTop) }}
        className={`box-border min-w-0 px-(--app-pad-x) pt-3.5 pb-14 ${phone ? 'grow basis-full' : 'grow basis-0 overflow-y-auto'}`}>
        <div className="mx-auto max-w-page-narrow">
          {phone
            ? (
              <div className="mb-1 flex items-center gap-1.5">
                <IconButton icon="arrow_back" label="Back to settings" tip="Back" onClick={backToSettingsMenu} className={cn('-ml-2 flex-none', TAP)} />
                <PageHeader title={page.title} className="min-w-0 flex-1" />
              </div>
            )
            : <PageHeader title={page.title} size="compact" className="mb-1" />}
          {pageResources(setTab).filter(k => data.resources[k].status === 'error').map(k => (
            <LoadError key={k} what={RESOURCE_NAMES[k] ?? k} error={data.resources[k].error} onRetry={() => { agent.retry(k).catch(() => undefined) }} />
          ))}
          {!onItsWay && pageResources(setTab).some(k => listState(data, k) === 'loading') && <ListLoading />}
          {hidesControls && (
            <p role="note" className="mt-3 flex items-center gap-2 text-sm text-foreground-3">
              <Icon name="desktop_windows" size={16} className="flex-none" />Open Inhouse on a computer to change these settings.
            </p>
          )}
          {/* Always allowed draws itself (content.ts names it for the search). */}
          {setTab === 'you-permissions' && <Permissions />}
          {/* What the agent can do draws itself too. */}
          {setTab === 'team-ceiling' && <Ceiling />}
          {page.sections.filter(sec => sec === onItsWay || ((sec.rows.length > 0 || sec.empty || sec.websites || sec.spend) && !sec.needs?.some(k => listState(data, k) !== 'ready'))).map((sec, si) => sec === onItsWay ? <ListLoading key="loading" rows={sec.rows.length || (sec.spend ? 1 : 3)} /> : sec.spend ? <SpendBar key={`${si}|${sec.label}`} info={sec.spend} /> : sec.websites ? (
            <WebsiteList key={`${si}|${sec.label}`} saved={sec.websites.saved} open={sec.websites.open} editable={mayEditWebsites(me?.can, demo === null)} />
          ) : (
            <section key={`${si}|${sec.label}`} className={sec.label ? undefined : 'mt-4.5'}>
              {sec.label && <SectionHeader title={sec.label} className={cn('mb-2.5', si === 0 ? 'mt-5' : 'mt-8')} />}
              {sec.empty && <EmptyState>{sec.empty}</EmptyState>}
              {sec.rows.length > 0 && (
              <div className="@container rounded-2xl border border-border bg-card px-5">
                {sec.caption && !readOnly && (
                  // One label over the pickers: it mirrors a row's right side (picker, then the switch's width) so it sits over them.
                  <div className="hidden justify-end gap-4.5 pt-4 text-xs text-muted-foreground @xl:flex">
                    <span className="w-37.5 flex-none">{sec.caption}</span>
                    <span aria-hidden="true" className="invisible inline-flex items-center gap-2"><SwitchLook on /><span className="w-6" /></span>
                  </div>
                )}
                {readOnly && sec.caption && <div className="pt-4 text-xs text-muted-foreground">{sec.caption}</div>}
                {sec.rows.map((row, i) => {
                  const locked = stageLocked(ctx, row.need)
                  const on = !locked && (st.toggles[row.key ?? ''] ?? row.def ?? false)
                  // A value shown as text (a team page on a phone) sits under the description, in the title's column.
                  const denied = !allowance(row, me?.can, demo === null)
                  const asText = (readOnly || denied) && row.kind !== 'button' && row.kind !== 'photo'
                  return (
                    <div key={`${row.title}|${i}`} className={cn('flex gap-x-8 gap-y-3 py-3.5', asText ? 'items-start' : 'flex-wrap items-center', row.kind === 'mode' && '@xl:flex-nowrap', row.also && '@sm:flex-nowrap', i > 0 && 'border-t border-divider')}>
                      <div className={cn('flex min-w-0 grow items-center gap-3.5', asText ? 'basis-0' : 'basis-65')}>
                        {row.avatar?.at === 'row' && memberFor(data, row.avatar.who, userName(ctx)) && <span className={cn('flex flex-none', locked && 'grayscale')}><Avatar who={row.avatar.who} size={row.kind === 'photo' ? 48 : 36} /></span>}
                        <div className="min-w-0 flex-1">
                          <div className={`flex items-center gap-2 text-base font-medium wrap-anywhere ${locked ? 'text-foreground-3' : ''}`}>{row.title}{locked && <StageTag tag={STAGE_TAGS[row.need]} />}</div>
                          {row.desc && <div className="mt-1 text-sm text-pretty text-muted-foreground">{descNode(row.desc)}</div>}
                          {asText && <ReadValue row={row} on={on} />}
                        </div>
                      </div>
                      {/* Its own group, so a pair of buttons stays close while the text keeps its distance. */}
                      <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2 empty:hidden">
                      {row.avatar?.at === 'control' && memberFor(data, row.avatar.who, userName(ctx)) && <span className={cn('flex flex-none', locked && 'grayscale')}><Avatar who={row.avatar.who} size={28} fontSize={11} /></span>}
                      <Control readOnly={readOnly || denied} denied={denied} row={row} locked={locked} on={on} onToggle={() => tell(agent.setToggle(row.key!, !on), row)} onAsk={setAsk} caption={i === 0 && !readOnly ? sec.caption : undefined} />
                      {row.also && !denied && <Button variant="outline" {...button} aria-label={row.also.ariaLabel} disabled={row.busy} onClick={() => (row.also!.ask ? setAsk({ ...row.also!.ask, go: row.also!.go }) : row.also!.go())}>{row.also.label}</Button>}
                      {row.remove && showsRemove(row, me?.can) && !readOnly && <Button variant="outline" {...button} aria-label={row.remove.label} onClick={() => setAsk({ title: row.remove!.title, text: row.remove!.text, action: row.remove!.action, go: row.remove!.go })}>Remove</Button>}
                      </div>
                    </div>
                  )
                })}
              </div>
              )}
            </section>
          ))}
        </div>
      </div>
      )}
      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
      {ask && !ask.gives && (
        <Confirm label={ask.title} title={ask.title} action={ask.action} onCancel={() => setAsk(null)} onConfirm={() => { ask.go(); setAsk(null) }}>
          {ask.text}
        </Confirm>
      )}
      {/* A question before a change that gives something draws its action as a normal one. */}
      {ask?.gives && (
        <GiveQuestion title={ask.title} action={ask.action} onCancel={() => setAsk(null)} onConfirm={() => { ask.go(); setAsk(null) }}>
          {ask.text}
        </GiveQuestion>
      )}
    </div>
  )
}
