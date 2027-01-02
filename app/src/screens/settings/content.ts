// Settings content. Pure data: the screen renders it, and the settings search and a phone read the same rows.
import type { AvailableChannel, NotifyChannelList } from '../../agent/types'
import type { NotifyChannel, NotifyPosting } from '../../../shared/contract/notify-slack'
import type { AgentData, AgentState, AuditLine, CanKey, Me, MemberRecord, MemberRole, Money, ResourceKey } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { CONFLICT, FORBIDDEN, REASON } from '../../../shared/contract/error-codes'
import { EFFORTS, capStatus, defaultModeId, listState, modeEffortKey, modeModelKey, modeOnKey, noCap, thinkingModes, usageCap, usageSummary } from '../../state/derive'
import type { ToastTier } from '../../state/store'
import { SUPPORT_EMAIL, SUPPORT_LINE, SUPPORT_NAME } from '../../../shared/support-contact'
import type { Theme } from '../../lib/theme'
import { THEME_LABELS } from '../../lib/theme-labels'
import { imageMaking } from '../../state/image-making'
import type { ImageMaking } from '../../state/image-making'
import { plainSpaces } from '../../agent/clock'
import { fmtAuditDay, fmtCapSetting, fmtDay, fmtMoney, fmtSpentSetting, fmtTime, fmtWhen, majorOf, moneyOf, supportedTimeZones } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { auditCsvHeader, csvCell } from '../../../shared/csv'
import { DEFAULT_JOB_BUDGET_USD, DEFAULT_TIME_ZONE, DEFAULT_IMAGES_A_DAY, IMAGES_A_DAY, imagesADay, MAX_JOB_BUDGET_USD, MIN_JOB_BUDGET_USD, MODEL_KEYS, RETENTION, webFetchMode } from '../../../shared/contract/settings-table'
import { MODEL_FACTS, MODES, modeCard, savedMode } from '../../../shared/modes'
import { dataExportFileName } from '../../../shared/contract/data-access'
import { CUTOUT_FACTS, imageChoices, IMAGE_MODEL_FACTS, imageOnKey, imageQualityKey } from '../../../shared/image-models'
import { auditWords } from './audit-row'
import { demoExport } from './demo-export'
import { hasSlack, IMAGE_MODELS_TITLE } from './menu'
import type { SpendInfo } from './SpendBar'
import { spendMeter } from './spend-meter'

declare const __APP_VERSION__: string
declare const __RELEASE_SHA__: string

const MODEL_NAMES = Object.fromEntries(MODEL_KEYS.map(k => [k, MODEL_FACTS[k].name]))
/** Muse leads on the page only: the list's own order is also the one a default that's off falls back in, and Muse is never first there. */
const IMAGE_ROWS = [...IMAGE_MODEL_FACTS.filter(m => m.key === 'muse'), ...IMAGE_MODEL_FACTS.filter(m => m.key !== 'muse')]
const MODEL_USES = Object.fromEntries(MODEL_KEYS.map(k => [k, MODEL_FACTS[k].use]))

export type RowKind = 'select' | 'text' | 'value' | 'button' | 'toggle' | 'mode' | 'photo' | 'logo'
/** A question asked before a row does what it does. `gives`: the action gives something or takes nothing away, so it's drawn as a normal one, not in the destructive colour. */
export interface Question { title: string; text: string; action: string; gives?: true }
export interface Row {
  title: string
  desc: string
  kind: RowKind
  value: string
  /** Toggle key and default. */
  key?: string
  def?: boolean
  onClick?: () => void
  /** The choices of a `select` row. */
  options?: string[]
  /** A `select` row as wide as its value, in a stronger weight. */
  fit?: true
  /** What a `select` row shows for each saved value, when the value isn't readable itself (a time zone id). */
  labels?: Record<string, string>
  /** A line under each choice of a `select` row, by its saved value. */
  notes?: Record<string, string>
  /** A second, quieter name beside the title: the model behind "Smart", an image model's maker. */
  also?: string
  /** The title's first words, set stronger than the rest: who made a change. */
  who?: string
  /** A `mode` row, one model: its id, whether it's the default, where its on switch is saved, whether it is on, what a picture costs with an image model, and a task mode's choice of model and what it's for in a word or two. */
  mode?: { id: string; isDefault: boolean; switchKey: string; on: boolean; price?: string; model?: Row; use?: string }
  /** A small tag beside the title ("Invited", "You", "Default"). */
  tag?: string
  /** What the setting is when nothing was saved, as the row shows it ("the default" in a stale-save notice). */
  defaultValue?: string
  /** A button whose request is in flight: it waits. */
  busy?: boolean
  /** Runs after a `select` row's value was saved. */
  onChange?: (value: string) => void
  /** Extra words the settings search matches. */
  keywords?: string
  /** Shows this person's avatar before the title. A member id, name or label. */
  avatar?: { who: string; size?: number }
  /** A tool's logo before the title. */
  logo?: string
  /** A glyph over the title, where a block draws the row as a column (Where it lives). */
  icon?: string
  /** A `text` row's kind of value: checked when the field loses focus, and not saved while it is wrong. */
  type?: FieldType
  /** A `select` or `toggle` row (`on` or `off`) saved some way other than one setting (a member's role is its own call): runs instead of `setSetting(key, value)`. Its promise, when it has one, says when it was saved. */
  save?: (value: string) => Promise<unknown> | void
  /** The question to ask before saving this value (a `select`) or before the click (a `button`), or null to go straight ahead. */
  confirm?: (value: string) => Question | null
  /** A `select` row: what the button says when it isn't the value's own name. */
  display?: string
  /** The `me().can` key the row's control needs. Without it the control follows the setting's scope (brand or technical). Not allowed: it shows as text. */
  can?: CanKey
  /** Removes what the row stands for, from its "..." menu: the item's words, the question and what confirming does. */
  remove?: Question & { label: string; go: () => void; /** The `me().can` key it needs; without it, `remove` (a member's removal). */ can?: CanKey }
  /** A `button` row's accessible name, when its visible label alone doesn't say which row it acts on. */
  ariaLabel?: string
  /** A `button` row that is the page's own next step, drawn as the main button. */
  main?: true
  /** The row stands on the warning's ground: the agent is paused. */
  warn?: boolean
}

/** `text` is a name (1 to 80 characters). `jobBudget` is a money field held between the ledger's start hold and the Inhouse ceiling (`s:job_cap`). */
export type FieldType = 'text' | 'money' | 'jobBudget' | 'email'
/** What's wrong with a typed field's value, or the value to save. */
export function checkField(type: FieldType, raw: string): { error: string } | { value: string } {
  const v = raw.trim()
  if (type === 'text') return !v ? { error: "This can't be empty." } : v.length > TEXT_MAX ? { error: `Use ${TEXT_MAX} characters or fewer.` } : { value: v }
  if (type === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? { value: v } : { error: 'Enter an email address, like name@company.com.' }
  const usd = (n: number) => fmtMoney(moneyOf(n, FIELD_CURRENCY), display())
  const job = type === 'jobBudget'
  const wrong = job ? `Enter an amount from ${usd(MIN_JOB_BUDGET_USD)} to ${usd(MAX_JOB_BUDGET_USD)}.` : 'Enter an amount above $0, like $300.'
  // Plain digits only, with optional thousands commas and cents: no exponents ("1e3"), hex ("0x10") or signs.
  if (!/^\$?(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(v)) return { error: wrong }
  const n = Number(v.replace(/^\$/, '').replaceAll(',', ''))
  if (!(n > 0)) return { error: wrong }
  if (job && (n < MIN_JOB_BUDGET_USD || n > MAX_JOB_BUDGET_USD)) return { error: wrong }
  if (n > MONEY_MAX) return { error: `Enter an amount up to ${usd(MONEY_MAX)}.` }
  // Whole dollars stay whole ("$320"); cents always show two digits ("$300.50"); no thousands separator.
  return { value: fmtMoney(moneyOf(n, FIELD_CURRENCY), display(), { grouping: false }) }
}
/** The longest name the registry takes (`g:name`, `b:name`). */
const TEXT_MAX = 80
/** A money field takes US dollars: the currency the brand is billed in. */
const FIELD_CURRENCY = 'USD'
/** The largest amount a money field takes: far above any monthly cap a brand this size would set. */
const MONEY_MAX = 100_000
/** What draws a section on a computer instead of plain rows. On a phone, where a team page is read, its rows show as text. */
export type Block = 'themes' | 'models' | 'images' | 'web' | 'where'
export interface Section {
  label: string
  rows: Row[]
  /** A line under the section's title, with its one word in ink, and a tool's logo before it. */
  text?: string
  strong?: string
  logo?: string
  /** A line under the section's card, and a link at its end. */
  foot?: string
  footLink?: { label: string; onClick: () => void }
  /** A switch at the end of the section's title: it turns the whole section on. */
  action?: Row
  /** Something is wrong with what the section controls: shown over its card. */
  warn?: { title: string; text: string }
  /** The muted line a section with no rows shows. */
  empty?: string
  /** It sits close under the section before it: more of the same thing. */
  tight?: true
  /** Lower rows, for plain facts and logs. */
  dense?: true
  block?: Block
  /** The lists its numbers and choices come from. It shows once they're read: before that they are all zero, which is no answer. */
  needs?: ResourceKey[]
  /** The websites an Admin listed (WebsiteList.tsx), under the choice that uses them. */
  websites?: string
  /** The spend bar (SpendBar.tsx) draws this section: this month's spend against the limit. */
  spend?: SpendInfo
  /** The Dictation row (Dictation.tsx) draws this section, from what's on this computer. */
  dictation?: true
}
/** `keywords`: what the settings search matches on a page drawn by its own component (no rows to match). */
export interface Page {
  title: string
  sections: Section[]
  keywords?: string
  /** One line under the title: what the page is for, where the title doesn't say. */
  lead?: string
  /** The page's own button, beside its title. */
  action?: Row
}

/** The time zones, saved as their ids and shown by name. */
const TIME_ZONES: Record<string, string> = {
  'Europe/London': 'UK Time (London)', 'Europe/Dublin': 'Irish Time (Dublin)', 'Europe/Paris': 'Central European Time (Paris)',
  'Europe/Berlin': 'Central European Time (Berlin)', 'America/New_York': 'Eastern Time (New York)', 'America/Chicago': 'Central Time (Chicago)',
  'America/Denver': 'Mountain Time (Denver)', 'America/Los_Angeles': 'Pacific Time (Los Angeles)', 'Australia/Sydney': 'Australian Eastern Time (Sydney)',
}
const themeFromLabel = (label: string) => (Object.keys(THEME_LABELS) as Theme[]).find(t => THEME_LABELS[t] === label) ?? 'system'
/** A role as the page names it (Member or Admin). */
const ROLE_NAMES = { admin: 'Admin', member: 'Member' } as const
/** Why nobody gets a picture while the switch is on. */
const IMAGE_TROUBLE: Record<Exclude<ImageMaking, 'on' | 'off'>, string> = {
  'no-provider': `Image making isn't set up for this workspace yet. ${SUPPORT_LINE}`,
  credits: `The image provider says there are no credits left. ${SUPPORT_LINE}`,
  login: `The image provider didn't accept the login. ${SUPPORT_LINE}`,
  access: `The image provider doesn't allow it for this workspace. ${SUPPORT_LINE}`,
}
/** What a page names only to open: Usage, a tool's page or Settings' own pages. */
export interface Links { settings: (tab: string) => void; usage: () => void; tool: (key: string) => void }

export interface Env {
  agent: AgentState
  data: AgentData
  /** Spent so far this month, from the agent's data (a cap never rescales it). */
  spent: Money
  open: Links
  togglePause: () => void
  /** The theme saved in this browser, and how to change it (src/lib/theme.ts). */
  theme: Theme
  setTheme: (t: Theme) => void
  toast: (text: string, opts?: { icon?: string; tier?: ToastTier; key?: string }) => void
  /** Copies text, and says it did. */
  copy: (text: string, done: string) => void
  /** Hands the browser a file to save. */
  download: (file: string, text: string, type: string) => void
  /** Changes a member's role (`setMemberRole`). */
  setRole: (id: string, role: MemberRole) => Promise<unknown> | void
  /** Which websites the agent may open: two settings behind one choice. */
  setWeb: (v: WebReach) => Promise<unknown> | void
  /** Who is signed in (null while loading). */
  me: Me | null
  /** Opens the Invite window. */
  invite: () => void
  /** Removes a member (after the question). */
  removeMember: (id: string) => void
  /** The change history's next page is being read. */
  loadingMore: boolean
  /** The next page of the change history. */
  loadMore: (list: 'audit' | 'members') => void
  /** Downloads the change history from where the client says (`auditExportUrl()`), or null when the file is built here. */
  exportFromServer: (() => Promise<void>) | null
  /** The Slack channels listed for notices (Settings.tsx reads them while the page is open). */
  notify: NotifyView
  /**
   * Starts the workspace export's download from the server, or null when the demo builds its sample here: asks route 96
   * first and navigates to route 95 only when it would start. Resolves once the download has started; rejects with the
   * check's `AgentError` (nothing navigated).
   */
  exportDataFromServer: (() => Promise<void>) | null
}

/** The Slack channel list and its writes. Every write sends the whole list with the rev it was read at. */
export interface NotifyView {
  status: 'idle' | 'loading' | 'ready' | 'error'
  list: NotifyChannelList | null
  /** What the connected Slack account can list (Admins); null while unread or unreadable. */
  available: AvailableChannel[] | null
  /** Why the picker isn't offered: Slack isn't connected (or is paused or needs a reconnect), or it couldn't be reached. */
  pickerError: 'disconnected' | 'unavailable' | null
  /** The picker's channels are being read. */
  pickerLoading: boolean
  /** The picker stopped at its page limit (2,000 channels). */
  truncated: boolean
  /** Whether this person may change the list: an Admin. */
  canEdit: boolean
  busy: boolean
  add: (channelId: string) => Promise<boolean>
  remove: (channelId: string) => Promise<boolean>
  /** Marks the alerts channel, listing it first when it isn't. */
  setAlerts: (channelId: string | null) => Promise<boolean>
  /** Marks the morning summary's channel, listing it first when it isn't. */
  setSummary: (channelId: string | null) => Promise<boolean>
  /** Whether Inhouse may also post in the alerts channel without asking. */
  setPost: (on: boolean) => Promise<boolean>
  retry: () => void
}

const R = (title: string, desc: string, kind: RowKind, value = '', more: Partial<Row> = {}): Row => ({ title, desc, kind, value, ...more })

/** The app's version and the commit it was built from (`dev` without one). The demo has no version, so no row. */
const versionRows = (): Row[] => __APP_VERSION__ === 'demo' ? []
  : [R('Version', '', 'value', __RELEASE_SHA__ === 'dev' ? __APP_VERSION__ : `${__APP_VERSION__} (${__RELEASE_SHA__.slice(0, 7)})`)]

/** Every channel a notice could go to, by its name: the listed ones, then the rest an Admin can add. */
const channelsOf = (nv: NotifyView): { id: string; name: string }[] => {
  const listed = nv.list?.channels ?? []
  const more = (nv.available ?? []).filter(a => !a.disabled && !listed.some(l => l.channelId === a.channelId))
  return [...listed, ...more].map(c => ({ id: c.channelId, name: `#${c.name}` }))
}

/**
 * What sending alerts to a channel gives the agent, said before anyone picks one. The mark is an auto-approval to post there
 * without asking, up to the effective daily limit (`posting.perDay`: the smaller of the permission's own and the ceiling's);
 * while posting is off there's no limit to show yet.
 */
export function alertsDisclosure(channel: string, posting: NotifyPosting): string {
  return `Everyone in ${channel} can read them. ${posting.on ? `Inhouse can also post there without asking, up to ${posting.perDay} messages a day. You can turn that off right after.` : 'Inhouse can also post there without asking once posting to Slack is turned on.'}`
}

const SUMMARY = 'What needs your team today, once a day after the first store check.'
/** Under whose name the summary posts, said before anyone picks a channel. */
const SUMMARY_ASK = "It posts once a day without asking, as Inhouse, or under the name of whoever connected Slack if Inhouse can't post there."

function summaryDesc(picked: NotifyChannel | undefined, posting: NotifyPosting): string {
  if (!posting.on) return `${SUMMARY} It can't post until posting to Slack is turned on.`
  if (picked && !picked.summary?.on) return `It isn't posting now: Slack was connected again, or its auto-approval ended. Choose Off, then #${picked.name} again.`
  return SUMMARY
}

const NOTIFY_LEAD = 'Approvals and problems always show under the bell. Send them to Slack too.'
/** The Notifications page. The channels themselves are listed on Slack's own page, where posting's limits are. */
function notifyPage(env: Env): Page {
  const { data, notify: nv, open } = env
  const page = (sections: Section[]): Page => ({ title: 'Notifications', lead: NOTIFY_LEAD, keywords: 'slack channel alerts bell', sections })
  // Whether Slack is connected comes with the tools: until then there's nothing to say about it.
  if (listState(data, 'tools') !== 'ready') return page([{ label: 'Slack', needs: ['tools'], rows: [] }])
  if (!hasSlack(data.tools)) {
    return page([{ label: '', rows: [R("Slack isn't connected", 'Connect it to send alerts and a morning summary to a channel.', 'button', 'Connect Slack', { logo: 'slack', main: true, onClick: () => open.tool('slack') })] }])
  }
  if (nv.status !== 'ready' || !nv.list) {
    return page([nv.status === 'error'
      ? { label: 'Slack', rows: [R("Couldn't load the channels", 'Check your connection and try again.', 'button', 'Try again', { onClick: nv.retry })] }
      : { label: 'Slack', rows: [], empty: 'Reading your Slack channels.' }])
  }
  const { channels: listed, posting } = nv.list
  const channels = channelsOf(nv)
  const idOf = (name: string) => channels.find(c => c.name === name)?.id ?? null
  const alerts = listed.find(c => c.alerts)
  const summary = listed.find(c => c.summary)
  const picker = (picked: NotifyChannel | undefined, offered: string[]) => ({
    value: picked ? `#${picked.name}` : 'Off', options: [...new Set(['Off', ...offered, ...(picked ? [`#${picked.name}`] : [])])],
    can: 'editBrandSettings' as const, busy: nv.busy,
  })
  const names = channels.map(c => c.name)
  const rows: Row[] = [{
    ...R('Alerts', 'Approvals, questions and problems, as they happen.', 'select'), ...picker(alerts, names), key: 'nc:alerts', keywords: 'slack channel standing permission auto-approval',
    save: v => nv.setAlerts(v === 'Off' ? null : idOf(v)),
    confirm: v => (v === 'Off' ? null : { title: `Send alerts to ${v}?`, text: alertsDisclosure(v, posting), action: 'Send alerts there', gives: true }),
  }]
  if (alerts && posting.on) {
    rows.push({
      ...R('Post there without asking', alerts.permission ? `Inhouse can also send its own messages to #${alerts.name}, up to ${alerts.permission.perDay} a day.` : `Inhouse asks before it sends its own messages to #${alerts.name}, unless someone chose Always allow.`, 'toggle'),
      key: 'nc:post', def: !!alerts.permission, can: 'editBrandSettings', busy: nv.busy, keywords: 'auto-approval permission', save: v => nv.setPost(v === 'on'),
    })
  }
  rows.push({
    // With posting off a pick would give nothing, now or later, so only turning it off is offered.
    ...R('Morning summary', summaryDesc(summary, posting), 'select'), ...picker(summary, posting.on ? names : []), key: 'nc:summary', keywords: 'slack today problems daily post',
    save: v => nv.setSummary(v === 'Off' ? null : idOf(v)),
    confirm: v => (v === 'Off' ? null : { title: `Post the morning summary in ${v}?`, text: `Everyone in ${v} can read it. ${SUMMARY_ASK}`, action: 'Post it there', gives: true }),
  })
  if (nv.canEdit && nv.pickerError) {
    rows.push(nv.pickerError === 'disconnected'
      ? R("Slack isn't working", "It's paused, or it needs to be connected again. Nothing posts there until then.", 'button', 'Open Slack', { onClick: () => open.tool('slack') })
      : R("Couldn't read your other channels", 'Slack didn\'t answer. Only the channels already listed show above.', 'button', 'Try again', { onClick: nv.retry, busy: nv.pickerLoading }))
  }
  return page([{
    label: 'Slack', logo: 'slack', rows, foot: "Everyone in a channel can read what's posted, guests included. The channels Inhouse may post in are on the",
    footLink: { label: 'Slack page', onClick: () => open.tool('slack') },
  }])
}

/** Too much data for one download: the person emails support, a step outside the app, so its toast stays. */
const exportTooLarge = (e: unknown): boolean => e instanceof AgentError && e.code === CONFLICT && e.reason === REASON.tooLarge

/** What the person reads when the change history's download fails: no file was saved, and the page stays. */
export function historyRefused(e: unknown): string {
  const code = e instanceof AgentError ? e.code : null
  if (code === 'offline') return "You're offline, so the change history didn't download. Try again once you're connected."
  if (code === FORBIDDEN) return "You can't download the change history."
  return "The change history didn't download. Try again in a minute."
}

/** What the person reads when Export everything's check (route 96) refuses: the download never started. */
export function exportRefused(e: unknown): string {
  const code = e instanceof AgentError ? e.code : null
  if (exportTooLarge(e)) return `Your workspace has too much data for a single download. Email ${SUPPORT_NAME} at ${SUPPORT_EMAIL} to request an export.`
  if (code === FORBIDDEN) return "You can't export this brand's data."
  return "The export didn't start. Try again in a minute."
}

/** Which websites the agent may open: `t:webfetch_on` off is none, else what `t:webfetch_mode` says. */
export type WebReach = 'open' | 'list' | 'none'
export const WEB_REACH: Record<WebReach, { label: string; text: string }> = {
  open: { label: 'Any public website', text: 'Never private or internal addresses.' },
  list: { label: 'Only websites you list', text: 'And a link someone pastes into a task, once.' },
  none: { label: 'None', text: 'Not even a pasted link. Searching the web has its own switch above.' },
}

export function settingsPage(tab: string, env: Env): Page {
  const { agent, data, open } = env
  const { auditLog, meta, people, usage } = data
  const me = meta.currentUser
  const d0 = display()
  const now = nowOf()
  const exportEverything = () => {
    if (env.exportDataFromServer) {
      env.exportDataFromServer().then(
        () => { env.toast('Your export is downloading. Big brands can take a few minutes.') },
        (e: unknown) => { env.toast(exportRefused(e), { icon: 'info', tier: exportTooLarge(e) ? 'stays' : 'error' }) },
      )
      return
    }
    env.download(dataExportFileName(now), demoExport(people.members, agent.settings, now), 'application/x-ndjson')
    env.toast('Sample export downloaded. The demo uses invented data.', { icon: 'info' })
  }

  // Dropdowns and text fields show what was saved, else the default given here.
  const saved = agent.settings
  const sel = (title: string, desc: string, key: string, def: string, options: readonly string[], more: Partial<Row> = {}): Row =>
    R(title, desc, 'select', saved[key] ?? def, { key, options: [...options], defaultValue: def, ...more })
  const txt = (title: string, desc: string, key: string, def: string, type: FieldType, more: Partial<Row> = {}): Row =>
    R(title, desc, 'text', saved[key] ?? def, { key, type, defaultValue: def, ...more })
  /** A limit's row. One nobody saved shows the limit in force, which comes with the usage: until then there is nothing to show. */
  const inForce = (key: string, row: Row): Row[] => (saved[key] === undefined && listState(data, 'usage') !== 'ready' ? [] : [row])
  const timeZone = saved['g:tz'] ?? DEFAULT_TIME_ZONE

  // ---------- models ----------
  const modes = thinkingModes(data, saved)
  const modesOn = modes.filter(m => m.on)
  const defaultMode = modes.find(m => m.id === defaultModeId(data, saved)) ?? modesOn[0]
  const modesText = !defaultMode ? undefined : `New tasks start on ${defaultMode.label}.${modesOn.length > 1 ? ' Anyone can pick another in the message box.' : ''}`
  const modeRows = modes.map((m): Row => {
    const mode = MODES.find(x => x.id === m.id), model = MODEL_KEYS.find(k => MODEL_FACTS[k].name === m.model)
    return {
      ...R(m.label, mode && model ? modeCard(mode, model) : m.sub, 'mode', EFFORTS.find(([e]) => e === m.effort)![1], { key: modeEffortKey(m.id), options: EFFORTS.map(([, label]) => label), also: m.model, keywords: 'thinking effort how hard it thinks task model' }),
      mode: {
        id: m.id, isDefault: m.id === defaultMode?.id, switchKey: modeOnKey(m.id), on: m.on, use: mode?.use,
        model: R(m.label, '', 'select', model ?? m.model, { key: modeModelKey(m.id), options: [...MODEL_KEYS], labels: MODEL_NAMES, notes: MODEL_USES }),
      },
    }
  })
  const making = imageMaking(env)
  const imagesOn = making !== 'off'
  const chosen = imageChoices(saved)
  const defaultImage = IMAGE_MODEL_FACTS.find(m => m.key === chosen.default)
  const imageNames = Object.fromEntries(IMAGE_MODEL_FACTS.map(m => [m.key, m.name]))
  const imageRows = IMAGE_ROWS.map((m): Row => {
    const quality = m.qualities?.find(q => q.value === saved[imageQualityKey(m.key)]) ?? m.qualities?.[0]
    return {
      ...R(m.name, m.use, 'mode', quality?.value ?? '', { also: m.maker, keywords: 'image picture photo model price quality' }),
      ...(m.qualities && quality ? { key: imageQualityKey(m.key), options: m.qualities.map(q => q.value), labels: Object.fromEntries(m.qualities.map(q => [q.value, q.label])), notes: Object.fromEntries(m.qualities.map(q => [q.value, q.price])), defaultValue: m.qualities[0]!.value } : {}),
      mode: { id: m.key, isDefault: m.key === chosen.default, switchKey: imageOnKey(m.key), on: chosen.on.includes(m.key), price: quality?.price ?? m.price },
    }
  })

  // ---------- web ----------
  const reach: WebReach = !(agent.toggles['t:webfetch_on'] ?? true) ? 'none' : webFetchMode(saved['t:webfetch_mode'])
  const reachLabels = Object.fromEntries(Object.entries(WEB_REACH).map(([k, v]) => [k, v.label]))

  // ---------- people ----------
  // A member is an Admin or a Member. Approving is a job per rule, by member id, so the Members page says nothing about rules.
  const team = people.members.filter(m => m.status !== 'removed')
  const onlyAdmin = team.filter(m => m.role === 'admin' && m.status === 'active').length === 1
  // Taking Admin away asks first, and says so plainly when it's your own.
  const roleQuestion = (m: MemberRecord, label: string): Question | null => {
    if (label === 'Admin' || m.role !== 'admin') return null
    return m.id === me.id
      ? { title: 'Stop being an admin?', text: 'You won\'t be able to change workspace settings, and tools you connected for "Just me" are removed. Another admin has to make you an admin again.', action: 'Make me a member' }
      : { title: `Make ${m.name} a member?`, text: `${m.name.split(' ')[0]} won't be able to change workspace settings any more, and tools they connected for "Just me" are removed.`, action: 'Make member' }
  }
  const memberRow = (m: MemberRecord): Row => {
    const first = m.name.split(' ')[0]
    const role = ROLE_NAMES[m.role]
    // The last admin's role isn't a choice: someone has to be able to change these settings.
    const last = onlyAdmin && m.role === 'admin' && m.status === 'active'
    return {
      ...R(m.name, [m.email, m.title].filter(Boolean).join(' · '), last ? 'value' : 'select', role, { key: `p:${m.id}`, options: ['Admin', 'Member'], can: 'changeRole' }),
      avatar: { who: m.id, size: 38 }, tag: m.id === me.id ? 'You' : m.status === 'invited' ? 'Invited' : undefined,
      save: v => env.setRole(m.id, v === 'Admin' ? 'admin' : 'member'), confirm: v => roleQuestion(m, v),
      ...(m.id === me.id ? {} : { remove: { label: `Remove ${first} from the team`, title: `Remove ${m.name}?`, text: `${first} loses access to Inhouse. What they did stays in the change history.`, action: 'Remove', go: () => env.removeMember(m.id) } }),
    }
  }
  const self = people.members.find(m => m.id === me.id)
  const admins = team.filter(m => m.role === 'admin' && m.status === 'active').map(m => m.name)

  // ---------- spending ----------
  const spendInfo = (): SpendInfo => {
    const cap = usageCap({ agent, data })
    const alertAt = Number.parseInt(saved['s:alert'] ?? `${usage.alertAt}`, 10)
    const { reached } = capStatus({ agent, data } as Parameters<typeof capStatus>[0])
    return {
      month: usage.month, spent: fmtSpentSetting(env.spent, d0), cap: noCap(cap) ? null : fmtMoney(cap, d0), alertAt, alert: fmtMoney(moneyOf(Math.round(majorOf(cap) * alertAt) / 100, cap.currency), d0),
      pace: usageSummary({ ...usage, total: env.spent, cap, alertAt }, true, reached).hint,
      // The server's capReached counts only for the cap it read (a cap changed since is the bar's own arithmetic).
      meter: spendMeter(majorOf(env.spent), majorOf(cap), usage.capReached === true && usage.cap.minor === cap.minor && usage.cap.currency === cap.currency),
    }
  }

  // ---------- data ----------
  /** Shortening how long something is kept deletes what is older tonight, so it asks. */
  const keep = (title: string, desc: string, key: string, what: string, all: string): Row => sel(title, desc, key, '12 months', RETENTION, {
    keywords: 'retention delete history how long',
    confirm: v => (RETENTION.indexOf(v as (typeof RETENTION)[number]) < RETENTION.indexOf((saved[key] ?? '12 months') as (typeof RETENTION)[number])
      ? { title: `Delete ${what} older than ${v}?`, text: `The next nightly cleanup deletes ${all} older than ${v}, for the whole team. This can't be undone.`, action: `Delete older ${what}` } : null),
  })

  // ---------- change history ----------
  const auditRow = (e: AuditLine): Row => {
    const { title, desc } = auditWords(e)
    return R(title, desc, 'value', whenOf(e.at), { who: e.who, avatar: { who: e.who, size: 32 } })
  }
  const whenOf = (at: AuditLine['at']): string => (fmtAuditDay(at, now, d0) === 'Today' ? `Today, ${fmtTime(at, d0)}` : `${fmtDay(at, d0)}, ${fmtTime(at, d0)}`)
  const pausedRow = agent.paused ? [R(`${me.name} paused Inhouse`, 'Tasks, routines and jobs stopped', 'value', `Today, ${fmtTime(agent.paused, d0)}`, { who: me.name, avatar: { who: me.id, size: 32 } })] : []
  const downloadHistory = () => {
    if (env.exportFromServer) {
      // Clicks during a download share it, and each hears the same failure: one key, one toast.
      env.exportFromServer().catch((e: unknown) => { env.toast(historyRefused(e), { icon: 'info', tier: 'error', key: 'change-history-csv' }) })
      return
    }
    // A plain space in every cell: the no-break space before AM or PM is for the screen, not a spreadsheet.
    const lines = [auditCsvHeader(d0.timeZone), ...auditLog.map(e => [`${fmtAuditDay(e.at, now, d0)} ${fmtWhen(e.at, now, d0)}`, e.who, e.what, e.detail].map(plainSpaces))]
    env.download('inhouse-audit-log.csv', lines.map(l => l.map(csvCell).join(',')).join('\n') + '\n', 'text/csv')
    env.toast('Change history downloaded')
  }

  const pages: Record<string, () => Page> = {
    'you-general': () => ({ title: 'Account', sections: [
      { label: '', rows: [
        R('Photo', self?.title ?? me.title, 'photo', '', { also: saved['g:name'] ?? me.name, avatar: { who: me.id, size: 64 }, keywords: 'picture avatar' }),
        txt('Name', 'Your team sees this in tasks and approvals.', 'g:name', me.name, 'text'),
        R('Email', 'You sign in with it.', 'value', env.me ? env.me.email ?? '' : me.email),
        R('Role', env.me?.role === 'member' ? `${admins.length > 0 ? admins.join(' or ') : 'An admin'} can change it.` : 'You can change workspace settings.', 'value', env.me ? ROLE_NAMES[env.me.role] : me.role, { keywords: 'admin member permission' }),
      ] },
      { label: 'Theme', text: 'Saved in this browser only.', block: 'themes', rows: [
        R('Theme', '', 'select', THEME_LABELS[env.theme], { key: 'g:theme', options: Object.values(THEME_LABELS), save: v => env.setTheme(themeFromLabel(v)), keywords: 'dark light appearance mode' }),
      ] },
      { label: 'This computer', dictation: true, rows: [] },
    ], keywords: 'dictation voice speech microphone talk' }),
    // Permissions.tsx draws the list. The words here are for the settings search.
    'you-permissions': () => ({ title: 'Auto-approvals', lead: 'What Inhouse may do without asking first. To add one, choose Always allow on an approval.', sections: [], keywords: 'permissions always allowed always allow without asking remove stop allowing' }),
    'team-about': () => ({ title: 'About this workspace', lead: admins.length === 0 ? undefined : `${admins.length === 1 ? `${admins[0]} is your admin. Ask them` : `${admins.slice(0, -1).join(', ')} and ${admins.at(-1)} are your admins. Ask one of them`} if something here should change.`, sections: [
      { label: 'How Inhouse is set up', needs: ['models'], dense: true, rows: [
        R('Default model', '', 'value', defaultMode?.label ?? 'None is on', { keywords: 'smart fast' }),
        R('Making images', '', 'value', making === 'off' || !defaultImage ? 'Off' : making === 'on' ? `On, with ${defaultImage.name}` : 'Not working right now', { keywords: 'pictures' }),
        R('Websites it may open', '', 'value', WEB_REACH[reach].label === WEB_REACH.list.label ? 'Only the ones your admins listed' : WEB_REACH[reach].label, { keywords: 'internet web' }),
        R('Time zone', '', 'value', TIME_ZONES[timeZone] ?? timeZone),
        R('Tasks are kept for', '', 'value', saved['d:chats'] ?? '12 months', { keywords: 'data privacy retention' }),
        ...versionRows(),
      ] },
      { label: 'People', needs: ['members'], rows: team.map(m => R(m.name, m.title ?? '', 'value', ROLE_NAMES[m.role], { avatar: { who: m.id, size: 36 }, tag: m.id === me.id ? 'You' : m.status === 'invited' ? 'Invited' : undefined })) },
    ] }),
    'team-general': () => ({ title: 'General', sections: [
      { label: '', rows: [
        R('Logo', 'PNG, JPG or WebP, up to 5 MB.', 'logo', '', { can: 'editBrandSettings', keywords: 'brand company workspace' }),
        txt('Brand name', 'Shown at the top of the sidebar.', 'b:name', meta.brand.name, 'text', { keywords: 'company workspace' }),
        sel('Time zone', 'For routines, daily limits and every date your team sees.', 'g:tz', DEFAULT_TIME_ZONE, supportedTimeZones(saved['g:tz']), { labels: TIME_ZONES, keywords: 'clock region dates' }),
        ...versionRows(),
      ] },
      // Pause and Resume are Admin only (access-matrix rows 36 and 37). `editBrandSettings` is the `me().can` key with the
      // same class and allow list (row 10, pause-can.test.ts).
      { label: '', tight: true, rows: [
        R(agent.paused ? 'Inhouse is paused' : 'Pause Inhouse', agent.paused ? 'Nothing runs and approvals wait until someone resumes it.' : 'Stops every task, routine and job for the whole team.', 'button', agent.paused ? 'Resume' : 'Pause',
          { can: 'editBrandSettings', onClick: env.togglePause, warn: !!agent.paused, ariaLabel: agent.paused ? 'Resume Inhouse' : 'Pause Inhouse', keywords: 'stop resume agent' }),
      ] },
    ] }),
    'team-members': () => ({
      title: 'Members', lead: listState(data, 'members') !== 'ready' ? undefined : team.length === 1 ? '1 person' : `${team.length} people`, keywords: 'invite add someone role admin',
      action: R('Invite someone', '', 'button', 'Invite someone', { can: 'invite', onClick: env.invite, main: true }),
      sections: [{ label: '', rows: team.map(memberRow) }],
    }),
    'team-modes': () => ({ title: 'Models', sections: [
      { label: 'Task Models', text: modesText, strong: defaultMode?.label, needs: ['models'], block: 'models', rows: [
        ...modeRows, sel('Default model', 'New tasks start on it.', 'g:mode', '', modesOn.map(savedMode), { value: defaultMode ? savedMode(defaultMode) : '', labels: Object.fromEntries(modes.map(m => [savedMode(m), m.label])) }),
      ] },
      {
        label: IMAGE_MODELS_TITLE, text: 'Inhouse switches to another when the job needs it. Prices are for one image.', block: 'images',
        action: R('Make images', '', 'toggle', '', { key: 't:images', def: true, keywords: 'image images pictures photos generate' }),
        ...(making === 'on' || making === 'off' ? {} : { warn: { title: "Inhouse can't make images right now.", text: IMAGE_TROUBLE[making] } }),
        rows: imagesOn ? [...imageRows, sel('Default image model', 'Used unless the job needs another one.', 'im:default', '', chosen.on, { fit: true, value: chosen.default ?? '', labels: imageNames })] : [],
      },
      { label: '', tight: true, rows: imagesOn ? [
        sel('Images a day', `For the whole team, cut-outs included.${data.imagesToday === undefined ? '' : ` ${data.imagesToday} made today.`}`, 'im:day', DEFAULT_IMAGES_A_DAY, IMAGES_A_DAY, { fit: true, value: imagesADay(saved['im:day']), keywords: 'limit pictures' }),
        R('Background removal', `Cuts a product out of its photo. Always uses ${CUTOUT_FACTS.name}.`, 'value', `${CUTOUT_FACTS.price} per image`, { keywords: 'cut out transparent' }),
      ] : [] },
    ] }),
    'team-web': () => ({ title: 'Web access', sections: [
      { label: '', rows: [R('Search the web', 'For current facts, prices and news. Each search costs $0.01.', 'toggle', '', { key: 't:websearch', def: false, keywords: 'websearch internet google' })] },
      {
        label: 'Websites Inhouse may open', block: 'web', websites: saved['t:webfetch'] ?? '',
        rows: [R('Websites Inhouse may open', '', 'select', reach, { key: 't:webfetch_on', labels: reachLabels, options: Object.keys(WEB_REACH), save: v => env.setWeb(v as WebReach), keywords: 'webfetch pages allowed list domains hosts internet' })],
      },
    ] }),
    'team-slack': () => notifyPage(env),
    'team-spend': () => ({ title: 'Spending', action: R('See who used what', '', 'button', 'See who used what', { onClick: open.usage }), keywords: 'budget cost money billing', sections: [
      { label: '', needs: ['usage'], rows: [], spend: spendInfo() },
      { label: '', rows: [
        ...inForce('s:cap', txt('Monthly limit', noCap(usageCap({ agent, data })) ? "There's no limit yet, so nothing runs. Set one to start." : 'Everything pauses here until you raise it or a new month starts.', 's:cap', noCap(usage.cap) ? '' : fmtCapSetting(usage.cap, d0), 'money', { keywords: 'budget cap money' })),
        ...inForce('s:alert', sel('Alert', `Admins hear about it at this share of the limit${usage.alertsChannel ? ', and your alerts channel gets a post' : ''}.`, 's:alert', `${usage.alertAt}%`, ['50%', '70%', '80%', '90%', '100%'], { keywords: 'warning notification' })),
        txt('Limit for one background job', `A long job stops here. Up to ${fmtMoney(moneyOf(MAX_JOB_BUDGET_USD, FIELD_CURRENCY), d0)}.`, 's:job_cap', fmtMoney(moneyOf(DEFAULT_JOB_BUDGET_USD, FIELD_CURRENCY), d0, { grouping: false }), 'jobBudget', { keywords: 'job budget per job max cap' }),
      ], foot: 'You pay cost price on your own accounts: Anthropic for tasks, Cloudflare for hosting. Images count toward the limit too.' },
    ] }),
    'team-data': () => ({ title: 'Data and privacy', sections: [
      { label: "How long it's kept", rows: [
        keep('Tasks', 'Older ones are deleted for good, every night.', 'd:chats', 'tasks', 'every task'),
        keep('Activity', 'The record of what Inhouse did, step by step.', 'd:steps', 'activity', 'all activity'),
      ], foot: 'Deleted tasks and files stay in the trash for 30 days. The change history is never deleted.' },
      { label: 'Where it lives', block: 'where', rows: [
        R('Store data', 'Stays in Shopify and your other tools. Inhouse reads what a task needs.', 'value', '', { icon: 'storefront' }),
        R('Tasks and files', 'In your own Cloudflare account, with memory and routines.', 'value', '', { icon: 'folder_open' }),
        R('What models see', "Anthropic for tasks. Images go through Cloudflare and OpenRouter, only to companies that don't train on them.", 'value', '', { icon: 'auto_awesome', keywords: 'ai provider anthropic training' }),
      ] },
      { label: 'Export and delete', rows: [
        R('Export', 'Everything your team shares, plus your own tasks, in one file.', 'button', 'Export data', { can: 'exportData', onClick: exportEverything, keywords: 'download backup' }),
        R('Delete this workspace', 'Removes Inhouse and all its data. Your connected tools stay as they are.', 'button', 'Ask support', {
          keywords: 'remove close account', onClick: () => env.copy(SUPPORT_EMAIL, 'Address copied'),
          confirm: () => ({ title: 'Delete this workspace?', text: `Only ${SUPPORT_NAME} can do this, so it can't happen by mistake. Write to ${SUPPORT_EMAIL} from your work email and they'll confirm with you first.`, action: 'Copy the address', gives: true }),
        }),
      ] },
    ] }),
    'team-audit': () => ({
      title: 'Change history', lead: 'Who changed a setting, a member or a tool. Nobody can edit it.', keywords: 'audit log csv who changed',
      action: R('Download CSV', '', 'button', 'Download CSV', { icon: 'download', onClick: downloadHistory }),
      sections: [
        { label: '', needs: ['audit'], dense: true, rows: [...pausedRow, ...auditLog.map(auditRow)], ...(auditLog.length + pausedRow.length === 0 ? { empty: 'No changes yet.' } : {}) },
        { label: '', tight: true, rows: data.more.audit ? [R('Older changes', '', 'button', 'Load more', { onClick: () => env.loadMore('audit'), busy: env.loadingMore })] : [] },
      ],
    }),
  }
  // A page that is gone never renders, even for the frame before a deep link to it is redirected (App.tsx).
  return (Object.hasOwn(pages, tab) ? pages[tab]! : pages['you-general']!)()
}
