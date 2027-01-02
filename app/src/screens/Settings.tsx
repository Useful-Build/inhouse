// Settings: its menu beside the page. On a computer the app's sidebar opens next to them as its icons (shell/rail.ts).
import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { saveBlob } from '@/lib/save-file'
import { useTheme } from '@/lib/theme'
import { webFetchMode } from '../../shared/contract/settings-table'
import { agent, demo } from '../agent'
import { listState, memberFor, userName } from '../state/derive'
import { backToSettingsMenu, useCtx, useUi } from '../state/store'
import { useLiveRead } from '../state/store-hooks'
import { Button, EmptyState, Icon, IconButton, LogoTile, PageHeader, SectionHeader } from '../ui'
import { Confirm, TAP } from '../ui/fields'
import { Fold } from '../ui/fold'
import { ListLoading } from '../ui/list-state'
import { LoadError } from '../ui/retry'
import { copyText } from './chat/copy'
import { Dictation } from './settings/Dictation'
import { GiveQuestion } from './settings/GiveQuestion'
import { InviteDialog } from './settings/InviteDialog'
import { LogoRow } from './settings/LogoRow'
import { ImageModels, ModeCards } from './settings/Models'
import { Permissions } from './settings/Permissions'
import { CARD, RowButton, RowSwitch, SavedMark, SettingRow, type Ask } from './settings/SettingRow'
import { SettingsMenu, searchSettings } from './settings/SettingsMenu'
import { SpendBar } from './settings/SpendBar'
import { Themes } from './settings/Themes'
import { WebAccess } from './settings/WebAccess'
import { WebsiteList } from './settings/WebsiteList'
import { WhereItLives } from './settings/WhereItLives'
import { allowance, mayEditNotify, mayEditWebsites, pageResources, showsRemove } from './settings/allowance'
import { settingsPage } from './settings/content'
import type { Env, Row, Section } from './settings/content'
import { hasSlack, menuFor } from './settings/menu'
import { useNotifyChannels } from './settings/notify-channels'
import { dropSaved, useAnySaved } from './settings/saved'
import { single } from './settings/single'
import { tell } from './settings/write'

const RESOURCE_NAMES: Record<string, string> = {
  members: 'the team', audit: 'the change history', models: 'your models', tools: 'your tools', usage: 'your spending',
}

/** Saves a file from the browser. */
function download(file: string, text: string, type: string) {
  saveBlob(file, new Blob([text], { type }))
}

/** The change history's first page again (new lines join the top). */
const readAudit = () => agent.refresh('audit')

/** A section's line, with its one strong word (the default's name) in ink. */
function sectionText({ text = '', strong }: Section): ReactNode {
  const at = strong ? text.indexOf(strong) : -1
  if (!strong || at < 0) return text
  return <>{text.slice(0, at)}<strong className="font-semibold text-foreground">{strong}</strong>{text.slice(at + strong.length)}</>
}

/** How long a setting a search opened stays lit. */
const LIT_MS = 1400

/** Reads "Saved" out: the marks beside the controls are drawn only. */
function SavedStatus() {
  return <p role="status" className="sr-only">{useAnySaved() ? 'Saved' : ''}</p>
}

export function Settings() {
  const ctx = useCtx()
  const { agent: st, data } = ctx
  // Selectors, not the whole store: typing anywhere else in the app doesn't render Settings again.
  const setTab = useUi(s => s.setTab)
  const phone = useUi(s => s.phone)
  const setMenu = useUi(s => s.setMenu)
  // The actions never change: read once, not subscribed.
  const ui = useUi.getState()
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const inviting = useUi(s => s.inviting)
  const [loadingMore, setLoadingMore] = useState(false)
  const more = useRef(single((list: 'audit' | 'members') => agent.loadMore(list), setLoadingMore)).current
  const contentRef = useRef<HTMLDivElement>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  // A "Saved" doesn't follow the person off the page.
  useEffect(() => dropSaved, [setTab])
  // The change history is read again when its page opens and, while it is open, whenever a change may have added a line. One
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

  // A link to one group lands on it: its title takes focus, so the page's own title doesn't. After the two above, which start a page at its top.
  const setGroup = useUi(s => s.setGroup)
  useLayoutEffect(() => {
    if (setGroup === null) return
    ui.patch({ setGroup: null })
    const title = contentRef.current?.querySelector<HTMLElement>(`[data-settings-group="${setGroup}"] h2`)
    if (!title) return
    title.tabIndex = -1
    title.classList.add('outline-none')
    title.focus({ preventScroll: true })
    title.scrollIntoView({ block: 'start' })
  }, [setGroup, ui])

  // A setting picked in the search: its page opens with the row in view, lit for a moment.
  const [lit, setLit] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (lit === null) return
    const row = contentRef.current?.querySelector<HTMLElement>(`[data-setting="${CSS.escape(lit)}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    row.dataset.lit = ''
    const t = setTimeout(() => setLit(null), LIT_MS)
    return () => { clearTimeout(t); delete row.dataset.lit }
  }, [lit, setTab])

  // The Notifications page reads Slack's channels while it's open; an Admin also reads the ones they could add.
  const notify = useNotifyChannels(setTab === 'team-slack' && hasSlack(data.tools), mayEditNotify(me?.can))
  const pick = (tab: string, setting?: string) => { ui.openSettings(tab); setLit(setting ?? null) }
  const { theme, setTheme } = useTheme()
  // The export's check-then-download, one at a time: a second click while route 96 is still planning shares the first
  // click's promise, so it never starts a second export (and a second line in the change history).
  const exportInFlight = useRef<Promise<void> | null>(null)
  // The change history's download, one at a time: a second click shares it, and one failure is told once.
  const historyInFlight = useRef<Promise<void> | null>(null)
  const webWrites = useRef<Promise<void>>(Promise.resolve())
  const env: Env = {
    agent: st, data,
    spent: data.usage.total,
    open: { settings: ui.openSettings, usage: () => ui.go('usage'), tool: key => ui.go('app', { appKey: key }) },
    togglePause: ui.togglePause,
    theme, setTheme,
    toast: (text, opts) => ui.showToast(text, opts),
    copy: copyText,
    download,
    setRole: (id, role) => agent.setMemberRole(id, role),
    // Two settings behind one choice. The reach first, then the switch: it never opens wider than what was picked. One pick
    // at a time, in the order they were made, so the last one is what stays.
    setWeb: reach => {
      const write = webWrites.current.then(async () => {
        if (reach === 'none') return agent.setToggle('t:webfetch_on', false)
        const now = agent.getSnapshot()
        if (webFetchMode(now.settings['t:webfetch_mode']) !== reach) await agent.setSetting('t:webfetch_mode', reach)
        if (now.toggles['t:webfetch_on'] === false) await agent.setToggle('t:webfetch_on', true)
      })
      webWrites.current = write.catch(() => undefined)
      return write
    },
    me,
    invite: () => ui.patch({ inviting: 'page' }),
    removeMember: id => { tell(agent.removeMember(id)) },
    loadingMore,
    loadMore: list => { more(list) },
    // Read as a file rather than navigated to: a refusal or a lost connection stays in the app (content.ts says so).
    exportFromServer: agent.auditExportUrl() ? () => {
      historyInFlight.current ??= agent.downloadAuditCsv().then(blob => saveBlob('inhouse-audit-log.csv', blob))
        .finally(() => { historyInFlight.current = null })
      return historyInFlight.current
    } : null,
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
  }
  const page = settingsPage(setTab, env)
  const failClosed = demo === null
  const readOnly = phone && setTab.startsWith('team-') && setTab !== 'team-about'
  const isOn = (row: Row) => st.toggles[row.key ?? ''] ?? row.def ?? false
  const allowed = (row: Row) => allowance(row, me?.can, failClosed)

  // The first part whose list is still being read: its loading rows stand in its place, so nothing else on the page moves.
  const onItsWay = page.sections.find(sec => sec.needs?.some(k => listState(data, k) === 'loading'))
  const holds = (sec: Section) => sec.rows.length > 0 || sec.empty !== undefined || sec.spend !== undefined || sec.dictation === true || sec.action !== undefined
  const sections = page.sections.filter(sec => sec === onItsWay || (holds(sec) && !sec.needs?.some(k => listState(data, k) !== 'ready')))
  // The note is for a page where a control became text; a page of buttons and plain facts has nothing to explain.
  const hidesControls = readOnly && page.sections.some(sec => sec.action || sec.rows.some(r => r.kind === 'toggle' || r.kind === 'select' || r.kind === 'text' || r.kind === 'mode'))

  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const menu = menuFor(me?.role)
  const found = needle ? searchSettings(menu, needle, tab => settingsPage(tab, env)) : null

  const rowNode = (row: Row, i: number, dense?: boolean) => row.kind === 'logo' ? <LogoRow key="logo" row={row} brand={data.meta.brand} editable={!readOnly && allowed(row)} /> : (
    <SettingRow key={`${row.key ?? row.title}|${i}`} row={row} on={isOn(row)} phone={phone} readOnly={readOnly} denied={!allowed(row)} dense={dense}
      known={!!row.avatar && !!memberFor(data, row.avatar.who, userName(ctx))} removable={showsRemove(row, me?.can)} onAsk={setAsk} />
  )
  /** What a section shows under its title: its own drawing on a computer, else its rows in a card. */
  const body = (sec: Section): ReactNode => {
    if (sec.spend) return <SpendBar info={sec.spend} />
    if (!phone && allowedBlock(sec)) {
      switch (sec.block) {
        case 'themes': return <Themes theme={theme} setTheme={setTheme} />
        case 'models': return <ModeCards rows={sec.rows} />
        case 'images': return <Fold open={sec.rows.length > 0}><ImageModels rows={sec.rows} onAsk={setAsk} /></Fold>
        case 'web': return <WebAccess row={sec.rows[0]!} saved={sec.websites ?? ''} />
        case 'where': return <WhereItLives rows={sec.rows} />
        case undefined:
      }
    }
    const rows = [...(sec.action && phone ? [sec.action] : []), ...sec.rows]
    return (
      <>
        {sec.empty && <EmptyState>{sec.empty}</EmptyState>}
        {rows.length > 0 && <div className={CARD}>{rows.map((r, i) => rowNode(r, i, sec.dense))}</div>}
        {/* On a phone the list keeps its Add and Remove: a site is often added from the link someone just sent. */}
        {sec.websites !== undefined && sec.rows[0]?.value === 'list' && <div className="mt-3"><WebsiteList saved={sec.websites} editable={mayEditWebsites(me?.can, failClosed)} /></div>}
      </>
    )
  }
  /** A table or a picture is all controls: it shows only to someone who may use every one of them. */
  const allowedBlock = (sec: Section) => sec.block !== undefined && sec.rows.every(r => r.kind === 'value' || allowed(r))

  return (
    <div className={phone ? 'relative flex min-h-below-topbar flex-wrap content-start' : 'relative flex min-h-0 grow basis-0'}>
      {(!phone || atMenu) && <SettingsMenu menu={menu} brand={data.meta.brand} tab={setTab} phone={phone} query={query} setQuery={setQuery} found={found} onPick={pick} />}
      {/* The same hairline as the sidebar's. On its own element, since both sides of it scroll. */}
      {!phone && <i aria-hidden="true" className="side-rule relative -mt-2 flex-none" />}
      {!atMenu && (
      <div ref={contentRef} data-settings-content onScroll={phone ? undefined : () => { positions.current.set(setTab, contentRef.current!.scrollTop) }}
        // `relative`: it holds its own hidden parts (the read-out "Saved" at its end is placed absolutely). Placed against the
        // page around it instead, they made that page scroll, and the menu went with it.
        className={cn('relative box-border min-w-0 px-(--app-pad-x)', phone ? 'grow basis-full pt-3.5 pb-14' : 'grow basis-0 overflow-y-auto pt-11 pb-24')}>
        <div className="mx-auto max-w-page-settings">
          <div className={cn('flex items-start gap-1.5', phone ? 'mb-5' : 'mb-6.5')}>
            {phone && <IconButton icon="arrow_back" label="Back to settings" tip="Back" onClick={backToSettingsMenu} className={cn('-ml-2 flex-none', TAP)} />}
            <PageHeader title={page.title} description={page.lead} className="min-w-0 flex-1" actions={page.action && allowed(page.action) ? <RowButton row={page.action} onAsk={setAsk} /> : undefined} />
          </div>
          {pageResources(setTab).filter(k => data.resources[k].status === 'error').map(k => (
            <LoadError key={k} what={RESOURCE_NAMES[k] ?? k} error={data.resources[k].error} onRetry={() => { agent.retry(k).catch(() => undefined) }} />
          ))}
          {hidesControls && (
            <p role="note" className="mb-5 flex items-center gap-2 text-sm text-foreground-3">
              <Icon name="desktop_windows" size={16} className="flex-none" />Open Inhouse on a computer to change these settings.
            </p>
          )}
          {setTab === 'you-permissions' && <Permissions />}
          {sections.map((sec, i) => {
            const key = `${setTab}|${sec.label}|${i}`
            // The first of the page sits under its header; one that carries on from the section before it stays close.
            const gap = i === 0 ? undefined : sec.tight ? 'mt-4' : 'mt-9'
            if (sec === onItsWay) return <ListLoading key={key} rows={sec.rows.length || (sec.spend ? 1 : 3)} className={cn('flex flex-col gap-2.5', gap)} />
            if (sec.dictation) return <Dictation key={key} title={sec.label} className={gap} onAsk={setAsk} />
            return (
              <section key={key} data-settings-group={sec.label || undefined} className={gap}>
                {sec.label && (
                  <div className="mb-2.75 flex items-end gap-4 px-0.5">
                    <div className="min-w-0 flex-1">
                      <SectionHeader title={sec.label} icon={sec.logo && <LogoTile k={sec.logo} size="xs" />} />
                      {sec.text && <p className="mt-0.5 mb-0 text-sm text-pretty text-muted-foreground">{sectionText(sec)}</p>}
                    </div>
                    {sec.action && !phone && allowed(sec.action) && (
                      <div data-setting={sec.action.title} className="flex flex-none items-center gap-2.5 rounded-md text-sm text-foreground-3">
                        <SavedMark of={sec.action.key} /><span aria-hidden="true">{sec.action.title}</span><RowSwitch row={sec.action} on={isOn(sec.action)} />
                      </div>
                    )}
                  </div>
                )}
                {sec.warn && (
                  <div role="alert" className="mb-3 flex items-start gap-2.75 rounded-xl bg-warning-tint px-4 py-3.25 text-sm text-warning-text">
                    <Icon name="error" size={18} className="flex-none" />
                    <p className="m-0 min-w-0 flex-1 text-pretty"><strong className="font-semibold">{sec.warn.title}</strong> {sec.warn.text}</p>
                  </div>
                )}
                {body(sec)}
                {sec.foot && (
                  <p className="mx-0.5 mt-2.75 mb-0 text-sm text-pretty text-muted-foreground">
                    {sec.foot}{sec.footLink && <> <Button variant="link" size="sm" className="h-auto px-0" onClick={sec.footLink.onClick}>{sec.footLink.label}</Button>.</>}
                  </p>
                )}
              </section>
            )
          })}
          <SavedStatus />
        </div>
      </div>
      )}
      {/* Coming to Settings swaps the sidebar for its rail, so the button that held the account menu is a new one: it's looked up as the window closes. */}
      {inviting && <InviteDialog onClose={() => ui.patch({ inviting: null })} closeFocus={() => inviting === 'menu' ? document.querySelector<HTMLElement>('[data-account-button]') : null} />}
      {ask && <Fragment key={ask.title}>{ask.gives
        // A question before a change that gives something draws its action as a normal one.
        ? <GiveQuestion title={ask.title} action={ask.action} onCancel={() => setAsk(null)} onConfirm={() => { ask.go(); setAsk(null) }}>{ask.text}</GiveQuestion>
        : <Confirm label={ask.title} title={ask.title} action={ask.action} onCancel={() => setAsk(null)} onConfirm={() => { ask.go(); setAsk(null) }}>{ask.text}</Confirm>}</Fragment>}
    </div>
  )
}
