// Settings content. Pure data: the screen renders it.
import type { AvailableChannel, NotifyChannelList } from '../../agent/types'
import type { NotifyChannel, NotifyPosting } from '../../../shared/contract/notify-slack'
import type { AgentData, AgentState, AuditLine, CanKey, Me, MemberRecord, MemberRole, MemoryLine, Money, ResourceKey } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { CONFLICT, FORBIDDEN, REASON } from '../../../shared/contract/error-codes'
import type { WaitingState } from './waiting-list'
import { EFFORTS, defaultModeId, listState, modeEffortKey, modeOnKey, thinkingModes, usageCap } from '../../state/derive'
import type { ToastTier } from '../../state/store'
import { SUPPORT_EMAIL, SUPPORT_NAME } from '../../../shared/support-contact'
import type { Theme } from '../../lib/theme'
import { plainSpaces } from '../../agent/clock'
import { fmtAuditDay, fmtCapSetting, fmtDayWord, fmtMarkerTime, fmtMoney, fmtNearDay, fmtSpentSetting, fmtTime, fmtWhen, majorOf, moneyOf, supportedTimeZones } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { AUDIT_CSV_HEADER, csvCell } from '../../../shared/csv'
import { DEFAULT_JOB_BUDGET_USD, DEFAULT_TIME_ZONE, DEFAULT_MAX_TURNS, MAX_JOB_BUDGET_USD, MAX_TURNS, MIN_JOB_BUDGET_USD, WEBFETCH_MODES, webFetchMode } from '../../../shared/contract/settings-table'
import type { WebFetchMode } from '../../../shared/contract/settings-table'
import { dataExportFileName, nextCleanupMs } from '../../../shared/contract/data-access'
import { demoExport } from './demo-export'
import type { SpendInfo } from './SpendBar'
import { spendMeter } from './spend-meter'

export type RowKind = 'select' | 'text' | 'value' | 'button' | 'toggle' | 'mode' | 'photo'
export interface Row {
  title: string
  desc: string
  kind: RowKind
  value: string
  /** Lowest stage index that includes it. */
  need: number
  /** Toggle key and default. */
  key?: string
  def?: boolean
  onClick?: () => void
  /** The choices of a `select` row. */
  options?: string[]
  /** What a `select` row shows for each saved value, when the value isn't readable itself (a time zone id). */
  labels?: Record<string, string>
  /** A `mode` row: where its on switch is saved, whether it is on, and why it can't be switched off (the tooltip). */
  switchKey?: string
  switchOn?: boolean
  switchTip?: string
  /** A small tag shown beside the control (for example "Invited"). */
  tag?: string
  tagVariant?: 'warning' | 'muted'
  /** What the setting is when nothing was saved, as the row shows it ("the default" in a stale-save notice). */
  defaultValue?: string
  /** A button whose request is in flight: it waits. */
  busy?: boolean
  /** Runs after a `select` row's value was saved. */
  onChange?: (value: string) => void
  /** Extra words the settings search matches. */
  keywords?: string
  /** Shows this person's avatar before the title (`row`) or beside the control (`control`). A member id, name or label. */
  avatar?: { who: string; at: 'row' | 'control' }
  /** A `text` row's kind of value: checked when the field loses focus, and not saved while it is wrong. */
  type?: FieldType
  /** A `select` row saved some way other than a setting (a member's role is its own call): runs instead of `setSetting(key, value)`. */
  save?: (value: string) => void
  /** A `select` row: the question to ask before saving this value, or null to save it straight away. */
  confirm?: (value: string) => { title: string; text: string; action: string; /** The action gives something rather than taking it away: drawn as a normal action, not in the destructive colour. */ gives?: true } | null
  /** A `select` row: what the button says when it isn't the value's own name ("Choose a channel" before one is picked). */
  display?: string
  /** The `me().can` key the row's control needs. Without it the control follows the setting's scope (brand or technical). Not allowed: it shows as text. */
  can?: CanKey
  /** A Remove button beside the control: the question that names the person, and what confirming does. */
  remove?: { label: string; title: string; text: string; action: string; go: () => void; /** The `me().can` key Remove needs; without it, `remove` (a member's removal). */ can?: CanKey }
  /** A `button` row's accessible name, when its visible label alone doesn't say which row it acts on (a waiting fact's Approve). */
  ariaLabel?: string
  /** A second button beside a `button` row's own (a waiting fact's Reject): its label, its accessible name, the question asked first, and what it does. */
  also?: { label: string; ariaLabel: string; ask?: { title: string; text: string; action: string }; go: () => void }
}

/** `jobBudget` is a money field held between the ledger's start hold and the Inhouse ceiling (`s:job_cap`). */
export type FieldType = 'money' | 'jobBudget' | 'email'
/** What's wrong with a typed field's value, or the value to save. */
export function checkField(type: FieldType, raw: string): { error: string } | { value: string } {
  const v = raw.trim()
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
/** A money field takes US dollars: the currency the brand is billed in. */
const FIELD_CURRENCY = 'USD'
/** The largest amount a money field takes: far above any monthly cap a brand this size would set. */
const MONEY_MAX = 100_000
/** `caption` is one visible label over a column of controls (the effort pickers); `empty` is the muted line a section with no rows shows. */
export interface Section { label: string; rows: Row[]; caption?: string; empty?: string
  /** The lists its numbers and choices come from. It shows once they're read: before that they are all zero, which is no answer. */
  needs?: ResourceKey[]
  /** The Websites list (WebsiteList.tsx) draws this section: the saved list, and whether an Admin set any public website. */
  websites?: { saved: string; open: boolean }
  /** The spend bar (SpendBar.tsx) draws this section: this month's spend against the cap. */
  spend?: SpendInfo }
/** `keywords`: what the settings search matches on a page drawn by its own component (no rows to match). */
export interface Page { title: string; sections: Section[]; keywords?: string }

/** The time zones, saved as their ids and shown by name. */
const TIME_ZONES: Record<string, string> = {
  'Europe/London': 'UK Time (London)', 'Europe/Dublin': 'Irish Time (Dublin)', 'Europe/Paris': 'Central European Time (Paris)',
  'Europe/Berlin': 'Central European Time (Berlin)', 'America/New_York': 'Eastern Time (New York)', 'America/Chicago': 'Central Time (Chicago)',
  'America/Denver': 'Mountain Time (Denver)', 'America/Los_Angeles': 'Pacific Time (Los Angeles)', 'Australia/Sydney': 'Australian Eastern Time (Sydney)',
}
const THEME_LABELS: Record<Theme, string> = { system: 'System', light: 'Light', dark: 'Dark' }
const themeFromLabel = (label: string) => (Object.keys(THEME_LABELS) as Theme[]).find(t => THEME_LABELS[t] === label) ?? 'system'
/** A role as the page names it (Member or Admin). */
const ROLE_NAMES = { admin: 'Admin', member: 'Member' } as const
const RETENTION = ['3 months', '6 months', '12 months', '24 months', 'Until deleted']

export { SECTIONS, SETTINGS_PAGES, hasSlack, menuFor } from './menu'
import { hasSlack } from './menu'

export interface Env {
  agent: AgentState
  data: AgentData
  /** Spent so far this month, from the agent's data (a cap never rescales it). */
  spent: Money
  openSettings: (tab: string) => void
  newChat: (prefill?: string) => void
  goSkills: () => void
  togglePause: () => void
  /** The theme saved on this device, and how to change it (src/lib/theme.ts). */
  theme: Theme
  setTheme: (t: Theme) => void
  toast: (text: string, opts?: { icon?: string; tier?: ToastTier }) => void
  forget: (key: string) => void
  /** Hands the browser a file to save. */
  download: (file: string, text: string, type: string) => void
  /** Changes a member's role (`setMemberRole`). */
  setRole: (id: string, role: MemberRole) => void
  /** Who is signed in (null while loading). */
  me: Me | null
  /** Opens the Invite window. */
  invite: () => void
  /** Removes a member (after the question). */
  removeMember: (id: string) => void
  /** The product build (no demo): the demo-only rows (settings nothing reads yet) are left out of the pages. */
  product: boolean
  /** The audit log's next page is being read. */
  loadingMore: boolean
  /** The next page of the audit log. */
  loadMore: (list: 'audit' | 'members') => void
  /** Downloads the audit log from where the client says (`auditExportUrl()`), or null when the file is built here. */
  exportFromServer: (() => void) | null
  /** The Slack channels listed for notices (Settings.tsx reads them while the page is open). */
  notify: NotifyView
  /**
   * Starts Export everything's download from the server, or null when the demo builds its sample here: asks route 96
   * first and navigates to route 95 only when it would start. Resolves once the download has started; rejects with the
   * check's `AgentError` (nothing navigated).
   */
  exportDataFromServer: (() => Promise<void>) | null
  /**
   * The team facts waiting for an OK (waiting-list.ts) and what the page does with them: approve (`true`) or reject one,
   * and read the list again after a failed read. Unset for someone who can't approve.
   */
  waiting?: { state: WaitingState; decide: (key: string, rev: number, approved: boolean) => void; retry: () => void }
}

/** The Slack notices page's data and its writes. Every write sends the whole list with the rev it was read at. */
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
  add: (channelId: string) => void
  remove: (channelId: string) => void
  setAlerts: (channelId: string | null) => void
  setSummary: (channelId: string | null) => void
  retry: () => void
}

/**
 * What marking a channel for alerts gives the agent, said before anyone marks one. The mark is an auto-approval to post there
 * without asking, up to the effective daily limit (`posting.perDay`: the smaller of the permission's own and the ceiling's);
 * while posting is off there's no limit to show yet.
 */
export function alertsDisclosure(posting: NotifyPosting): string {
  if (!posting.on) return "Where approvals, questions and issues are posted. Picking a channel turns on auto-approval once Slack posting is turned on."
  return `Where approvals, questions and issues are posted. Picking a channel also turns on auto-approval for up to ${posting.perDay} messages a day there.`
}

/** The alerts channel's own line: whether the agent holds an auto-approval to post there now. */
function alertsChannelDesc(c: NotifyChannel, posting: NotifyPosting): string {
  if (c.permission) return `Alerts channel. Auto-approval is on: your Inhouse agent can post here without asking, up to ${c.permission.perDay} messages a day. Approvals, questions and issues also post here.`
  if (!posting.on) return "Alerts channel. Approvals, questions and issues post here. Auto-approval isn't active until Slack posting is turned on."
  return 'Alerts channel. Approvals, questions and issues post here. Your Inhouse agent asks before posting other messages.'
}

/** What picking the morning summary's channel does, said before anyone picks one. */
const SUMMARY_DISCLOSURE = "After the day's first store check, how many problems need the team and a line for each, with a link to Today. It posts once a day without asking, as Inhouse, or under the name of whoever connected Slack if Inhouse can't post there."

function summaryDesc(picked: NotifyChannel | undefined, posting: NotifyPosting | null): string {
  if (!posting?.on) return `${SUMMARY_DISCLOSURE} It can't post until Slack posting is turned on.`
  if (picked && !picked.summary?.on) return `It isn't posting now: Slack was connected again, or its auto-approval ended. Choose None, then #${picked.name} again.`
  return SUMMARY_DISCLOSURE
}

/**
 * The Slack notifications page. No stage words.
 * It says what the alerts mark gives and links an admin to Auto-approvals, where the permission can be removed. The demo
 * serves the posting state too (its channel list carries it), so it says the same.
 */
function slackPage(nv: NotifyView, viewer: Me['role'] | null, openSettings: (tab: string) => void): Page {
  const listed = nv.list?.channels ?? []
  const posting = nv.list?.posting ?? null
  const rules: Section = { label: 'How Slack notifications work', rows: [
    // The agent's posts to a listed channel are off until posting is switched on, so its updates reach the bell; the server's own
    // fixed alerts (a failed routine) post to the alerts channel. Which of the two it is comes with the channels.
    ...(nv.list === null ? [] : [posting?.on
      ? R('Agent messages', 'Your Inhouse agent asks before posting to a listed channel unless auto-approval is on. System alerts, like a failed routine, go straight to your alerts channel.', 'value')
      : R('In-app notifications', "Your Inhouse agent's updates appear under the bell in Inhouse. System alerts, like a failed routine, still post to your alerts channel.", 'value')]),
    R('When Slack is paused', 'Notifications pause if Slack is paused or disconnected.', 'value'),
    R('Channel visibility', 'Anyone in a listed channel, including Slack guests, can see messages posted there.', 'value'),
  ] }
  if (nv.status !== 'ready') {
    return { title: 'Slack notifications', sections: [
      { label: 'Channels', rows: nv.status === 'error' ? [R("Couldn't load channels", 'Check your connection and try again.', 'button', 'Try again', 0, undefined, undefined, nv.retry)] : [], empty: nv.status === 'error' ? undefined : 'Loading channels.' },
      rules,
    ] }
  }
  const channelRows = listed.map((c): Row => ({
    ...R(`#${c.name}`, `${!c.alerts ? 'Your Inhouse agent can post messages here.' : posting ? alertsChannelDesc(c, posting) : 'Alerts channel. Approvals, questions and issues post here too.'}${c.summary?.on ? ' The morning summary posts here once a day.' : ''}`, 'value'),
    ...(nv.canEdit ? { remove: { label: `Remove #${c.name}`, title: `Remove #${c.name}?`, text: 'Your Inhouse agent will stop posting here. Existing messages stay in Slack.', action: 'Remove', go: () => nv.remove(c.channelId), can: 'editBrandSettings' as const } } : {}),
  }))
  // Where the alerts channel's auto-approval is removed. Only an admin sees the brand's
  // permissions there (route 110), so only an admin gets the button.
  const held = listed.find(c => c.alerts && c.permission)
  if (held) {
    channelRows.push(viewer === 'admin'
      ? { ...R('Auto-approval', `Your Inhouse agent can post to #${held.name} without asking. Remove this in Auto-approvals.`, 'button', 'Open auto-approvals', 0, undefined, undefined, () => openSettings('you-permissions')), ariaLabel: 'Open auto-approvals to remove the auto-approval' }
      : R('Auto-approval', `Your Inhouse agent can post to #${held.name} without asking. Ask an admin to remove it.`, 'value'))
  }
  const editRows: Row[] = []
  if (nv.canEdit) {
    if (nv.pickerError) {
      editRows.push({ ...R('Add a channel', nv.pickerError === 'disconnected' ? "Slack isn't connected, or it's paused or needs a reconnect on the Connectors page." : "Slack couldn't be reached. Try again in a moment.", 'button', 'Try again', 0, undefined, undefined, nv.retry), busy: nv.pickerLoading })
    } else if (nv.pickerLoading && !nv.available) {
      editRows.push({ ...R('Add a channel', 'Reading the channels from Slack.', 'button', 'Loading'), busy: true })
    } else if (nv.available) {
      const open = nv.available.filter(a => !a.disabled && !listed.some(l => l.channelId === a.channelId))
      const blocked = nv.available.some(a => a.disabled)
      editRows.push({
        ...SEL('Add a channel', [blocked ? "Only public channels your connected Slack account belongs to can be added. Channels shared with external companies aren't supported." : 'Public channels in your Slack.', nv.truncated ? 'Showing the first 2,000 channels.' : ''].filter(Boolean).join(' '), 'nc:add', '', open.map(a => `#${a.name}`)),
        display: open.length > 0 ? 'Choose a channel' : 'No channels available', busy: nv.busy, can: 'editBrandSettings', keywords: 'slack channel add list',
        save: v => { const a = open.find(x => `#${x.name}` === v); if (a) nv.add(a.channelId) },
      })
    }
    if (listed.length > 0) {
      const current = listed.find(c => c.alerts)
      editRows.push({
        ...SEL('Alerts channel', posting ? alertsDisclosure(posting) : 'Where approvals, questions and issues are posted.', 'nc:alerts', current ? `#${current.name}` : 'None', ['None', ...listed.map(c => `#${c.name}`)]),
        can: 'editBrandSettings', keywords: 'slack alerts approvals standing permission auto-approval',
        save: v => nv.setAlerts(v === 'None' ? null : listed.find(c => `#${c.name}` === v)?.channelId ?? null),
        // The mark gives an auto-approval while posting is on, so it's said and asked first.
        ...(posting?.on ? {
          confirm: (v: string) => (v === 'None' || v === (current ? `#${current.name}` : 'None') ? null : {
            title: `Set ${v} as your alerts channel?`, text: alertsDisclosure(posting), action: 'Set alerts channel', gives: true,
          }),
        } : {}),
      })
      const picked = listed.find(c => c.summary)
      const now = picked ? `#${picked.name}` : 'None'
      editRows.push({
        // With posting off a pick would give nothing, now or later, so only turning it off is offered.
        ...SEL('Morning summary', summaryDesc(picked, posting), 'nc:summary', now, posting?.on ? ['None', ...listed.map(c => `#${c.name}`)] : [...new Set(['None', now])]),
        can: 'editBrandSettings', keywords: 'slack morning summary today problems daily post',
        save: v => nv.setSummary(v === 'None' ? null : listed.find(c => `#${c.name}` === v)?.channelId ?? null),
        confirm: (v: string) => (v === 'None' || v === now ? null : {
          title: `Post the morning summary in ${v}?`, text: `${SUMMARY_DISCLOSURE} Anyone in ${v} can read it.`, action: 'Post it there', gives: true,
        }),
      })
    }
  }
  return { title: 'Slack notifications', sections: [
    { label: 'Channels', rows: channelRows, empty: channelRows.length === 0 ? 'No channels added yet. Your Inhouse agent can only post to channels listed here.' : undefined },
    { label: '', rows: editRows },
    rules,
  ] }
}

const withAvatar = (row: Row, who: string, at: 'row' | 'control' = 'row'): Row => ({ ...row, avatar: { who, at } })

const R = (title: string, desc: string, kind: RowKind, value = '', need = 0, key?: string, def?: boolean, onClick?: () => void): Row =>
  ({ title, desc, kind, value, need, key, def, onClick })

/** A dropdown row. `key` is where its value is saved. */
const SEL = (title: string, desc: string, key: string, value: string, options: string[], need = 0): Row =>
  ({ title, desc, kind: 'select', value, need, key, options })
/** A text field row, saved under `key`. */
const TXT = (title: string, desc: string, key: string, value: string, need = 0): Row =>
  ({ title, desc, kind: 'text', value, need, key })

/** Where a remembered line came from: "Sam told your Inhouse agent in a chat, Nov 4". */
export const memorySource = (l: MemoryLine, now: number): string => l.source + (l.at ? `, ${fmtNearDay(l.at, now, display())}` : '')

/** What waits on a team rule, as its row says it: a new rule, new words for one that counts now, or a request to retire one. */
export function waitingWords(l: MemoryLine): { title: string; detail?: string; about: string; reject: { title: string; text: string } } {
  if (l.retiring === true) return { title: `Retire: ${l.text}`, about: `Retire: ${l.text}`, reject: { title: 'Keep this rule?', text: 'Your Inhouse agent will go on using it.' } }
  if (l.proposed !== undefined) return { title: `Now: ${l.text}`, detail: `Change to: ${l.proposed}`, about: `Change to: ${l.proposed}`, reject: { title: 'Reject this change?', text: 'The rule stays as it is now.' } }
  return { title: l.text, about: l.text, reject: { title: 'Reject this rule?', text: "Your Inhouse agent won't use it." } }
}

/** Too much data for one download: the person emails support, a step outside the app, so its toast stays. */
const exportTooLarge = (e: unknown): boolean => e instanceof AgentError && e.code === CONFLICT && e.reason === REASON.tooLarge

/** What the person reads when Export everything's check (route 96) refuses: the download never started. */
export function exportRefused(e: unknown): string {
  const code = e instanceof AgentError ? e.code : null
  if (exportTooLarge(e)) return `Your workspace has too much data for a single download. Email ${SUPPORT_NAME} at ${SUPPORT_EMAIL} to request an export.`
  if (code === FORBIDDEN) return "You can't export this brand's data."
  return "The export didn't start. Try again in a minute."
}


/** The reach row's choices, by the value `t:webfetch_mode` saves. Only a mode saved as `open` is any public website (`webFetchMode`, the server's own reading). */
const WEBFETCH_REACH: Record<WebFetchMode, string> = { list: 'Only the listed websites', open: 'Any public website' }

export function settingsPage(tab: string, env: Env): Page {
  const { agent, data } = env
  const { auditLog, memory, meta, people, skills, usage } = data
  const me = meta.currentUser
  const d0 = display()
  const now = nowOf()
  const forgetRows = (lines: MemoryLine[]) =>
    lines.filter(l => !agent.forgot[l.key]).map(l => {
      const previous = env.me?.can.approveMemory && l.scope === 'brand' && l.previous
      const source = memorySource(l, now)
      const desc = previous ? `Before: ${previous.text} · Approved by ${previous.approvedBy}, ${fmtMarkerTime(previous.at, now, d0)} · ${source}` : source
      return R(l.text, desc, 'button', 'Forget', 0, undefined, undefined, () => env.forget(l.key))
    })
  // A team rule is an Admin's to forget (route 45), as it is to approve; a person's own is always theirs.
  const teamMem = memory.team.map(g => ({ label: g.group, rows: forgetRows(g.lines).map(r => ({ ...r, can: 'approveMemory' as const })) }))
  // What waits for an admin's OK, above the team's rules, for someone who may approve. Nothing waiting: no section.
  const w = env.me?.can.approveMemory ? env.waiting : undefined
  const waitingRows: Row[] = !w ? [] : w.state.status === 'failed'
    ? [{ ...R("Couldn't load pending rules.", '', 'button', 'Retry', 0, undefined, undefined, w.retry), can: 'approveMemory' as const, busy: w.state.reading }]
    : w.state.facts.map(l => {
      const words = waitingWords(l)
      return {
        ...R(words.title, [l.changed && 'Changed since you opened this', words.detail, l.note, memorySource(l, now)].filter(Boolean).join(' · '), 'button', 'Approve', 0, undefined, undefined, () => w.decide(l.key, l.rev, true)),
        can: 'approveMemory' as const,
        ariaLabel: `Approve: ${words.about}`,
        busy: w.state.deciding.has(l.key),
        also: { label: 'Reject', ariaLabel: `Reject: ${words.about}`, ask: { ...words.reject, action: 'Reject' }, go: () => w.decide(l.key, l.rev, false) },
      }
    })
  const waitingMem = waitingRows.length > 0 ? [{ label: 'Pending approval', rows: waitingRows }] : []
  const memCount = teamMem.reduce((n, g) => n + g.rows.length, 0)
  const teach = R('Add a team rule', 'Describe a rule in a task in your own words. A team rule counts once an admin approves it.', 'button', 'Add in a task', 0, undefined, undefined, () => env.newChat('Remember that '))
  const auditRow = (e: AuditLine) => withAvatar(R(`${e.who} ${e.what}`, `${e.detail} · ${fmtWhen(e.at, now, d0)}`, 'value'), e.who)
  /** The audit log's two groups: changes made today, and earlier ones. */
  const auditDay = (e: AuditLine) => fmtAuditDay(e.at, now, d0)
  const pausedRow = agent.paused ? [withAvatar(R(`${me.name} paused your Inhouse agent`, `Tasks, routines and jobs stopped · ${fmtTime(agent.paused, d0)}`, 'value'), me.id)] : []
  const cleanupAt = nextCleanupMs(now)
  const cleanupDay = fmtDayWord(cleanupAt, now, d0)
  const nextCleanup = `${cleanupDay.charAt(0).toUpperCase()}${cleanupDay.slice(1)} at ${fmtTime(cleanupAt, d0)}`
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
  const sel = (title: string, desc: string, key: string, def: string, options: string[], need = 0) => ({ ...SEL(title, desc, key, saved[key] ?? def, options, need), defaultValue: def })
  const txt = (title: string, desc: string, key: string, def: string, need = 0) => ({ ...TXT(title, desc, key, saved[key] ?? def, need), defaultValue: def })
  /** A limit's row. One nobody saved shows the limit in force, which comes with the usage: until then there is nothing to show. */
  const inForce = (key: string, row: Row): Row[] => (saved[key] === undefined && listState(data, 'usage') !== 'ready' ? [] : [row])
  const reach = webFetchMode(saved['t:webfetch_mode'])
  // The spend bar: this month's spend against the cap the ledger enforces.
  const spendInfo = (): SpendInfo => {
    const cap = usageCap({ agent, data })
    return {
      month: usage.month, spent: fmtSpentSetting(env.spent, d0), cap: fmtMoney(cap, d0),
      // The server's capReached counts only for the cap it read (a cap changed since is the bar's own arithmetic).
      meter: spendMeter(majorOf(env.spent), majorOf(cap),
        usage.capReached === true && usage.cap.minor === cap.minor && usage.cap.currency === cap.currency),
    }
  }
  const modes = thinkingModes(data, saved)
  const modeLabels = modes.filter(m => m.on).map(m => m.label)
  const defaultMode = modes.find(m => m.id === defaultModeId(data, saved))?.label ?? modeLabels[0]
  const modeRows = modes.map((m): Row => ({
    title: m.label, desc: `${m.model} · ${m.sub}${m.label === defaultMode ? ' · Default model' : ''}`, kind: 'mode', need: 0, key: modeEffortKey(m.id), value: EFFORTS.find(([e]) => e === m.effort)![1], options: EFFORTS.map(([, label]) => label),
    switchKey: modeOnKey(m.id), switchOn: m.on, switchTip: m.label === defaultMode ? 'Choose another default model first' : undefined, keywords: 'thinking effort how hard it thinks',
  }))
  // A member is an Admin or a Member. Approving is a job per rule, by member id, so the Members page says nothing about rules.
  const team = people.members.filter(m => m.status !== 'removed')
  // What only the demo offers: rows for settings nothing reads yet.
  const demoOnly = (...rows: Row[]): Row[] => (env.product ? [] : rows)

  // Taking Admin away asks first, and says so plainly when it's your own.
  const removesAdmin = (m: MemberRecord, label: string) => {
    if (label === 'Admin' || m.role !== 'admin') return null
    const first = m.name.split(' ')[0]
    return m.id === me.id
      ? { title: 'Remove your admin role?', text: "You won't be able to change team settings any more. Another admin will need to give it back.", action: 'Remove admin' }
      : { title: `Remove ${first}'s admin role?`, text: `${first} won't be able to change team settings any more.`, action: 'Remove admin' }
  }
  const self = people.members.find(m => m.id === me.id)

  const pages: Record<string, Page> = {
    'you-general': { title: 'General', sections: [
      { label: 'Profile', rows: [withAvatar({ title: 'Photo', desc: '', kind: 'photo', value: '', need: 0 }, me.id), txt('Name', 'Shown to your team and in approvals.', 'g:name', me.name), R('Email', 'Used to sign in.', 'value', env.me ? env.me.email ?? '' : me.email), R('Role', 'Admins can change team settings.', 'value', [self?.title ?? me.title, env.me ? ROLE_NAMES[env.me.role] : me.role].filter(Boolean).join(' · '))] },
      { label: 'Appearance', rows: [{ ...SEL('Theme', 'System matches your device setting.', 'g:theme', THEME_LABELS[env.theme], Object.values(THEME_LABELS)), onChange: v => env.setTheme(themeFromLabel(v)) }, ...demoOnly(sel('Language', 'Used for menus and messages across Inhouse.', 'g:lang', 'English (US)', ['English (US)', 'English (UK)', 'Español', 'Français', 'Deutsch']), sel('Text size', 'Scales text and controls across the app.', 'g:size', '100%', ['90%', '100%', '110%', '125%']))] },
      { label: 'Region', rows: [{ ...sel('Time zone', 'Used across your team for schedules, dates and times.', 'g:tz', DEFAULT_TIME_ZONE, supportedTimeZones(saved['g:tz'])), labels: TIME_ZONES }] },
    ] },
    'you-memory': { title: 'Memory', sections: [
      { label: 'What your Inhouse agent remembers about you', rows: forgetRows(memory.personal) },
      { label: 'Privacy', rows: [R('Only you can see this', "Teammates and admins can't read your personal memory.", 'value', 'Private'), R('Learn from my tasks', 'Save your preferences from tasks automatically.', 'toggle', '', 0, 'm:learn', true)] },
    ] },
    // The list of what the agent may do without asking (Permissions.tsx draws it). Its words here are for
    // the settings search.
    'you-permissions': { title: 'Auto-approvals', sections: [], keywords: 'permissions always allowed always allow without asking remove stop allowing' },
    // Ceiling.tsx draws the actions; named here for the search. (A connected tool's writes have no switch or row here: an
    // Admin confirms each write tool, and each call waits for its own OK.)
    'team-ceiling': { title: 'Actions and limits', sections: [], keywords: 'ceiling cap limits actions writes on off per day batch what the agent can do' },
    'team-agent': { title: 'Inhouse agent', keywords: 'websites webfetch hosts domains allowlist add remove', sections: [
      { label: 'About', rows: [txt('Brand name', 'Shown in the sidebar.', 'b:name', meta.brand.name)] },
      { label: 'Answers', rows: [sel('Max steps per answer', 'How many steps an answer takes before longer work carries on as a long job.', 't:max_turns', DEFAULT_MAX_TURNS, [...MAX_TURNS])] },
      { label: 'Web access', rows: [
        { ...R('Search the web', 'Allow your Inhouse agent to search the public web for answers.', 'toggle', '', 0, 't:websearch', false), keywords: 'websearch internet' },
        { ...R('Read web pages', 'Allow your Inhouse agent to open and read web pages.', 'toggle', '', 0, 't:webfetch_on', true), keywords: 'webfetch internet websites' },
        { ...sel('Which websites it can read', 'Choose whether your Inhouse agent can open any public website or only the ones listed below.', 't:webfetch_mode', 'list', [...WEBFETCH_MODES]), value: reach, labels: WEBFETCH_REACH, keywords: 'webfetch internet public any listed websites reach' },
      ] },
      // The list of websites has its own list with Add and Remove (WebsiteList.tsx).
      { label: 'Allowed websites', rows: [], websites: { saved: saved['t:webfetch'] ?? '', open: reach === 'open' } },
      { label: 'Memory and skills', needs: ['memory', 'skills'], rows: [R('Team memory', `Shared rules for suppliers, customers and stock. ${memCount} saved.`, 'button', 'Open team memory', 0, undefined, undefined, () => env.openSettings('team-memory')), R('Skills', `Saved workflows your Inhouse agent knows how to run. ${skills.length} available.`, 'button', 'Open skills', 0, undefined, undefined, env.goSkills)] },
    ] },
    'team-modes': { title: 'Models', sections: [
      { label: '', needs: ['models'], caption: 'Thinking effort', rows: modeRows },
      { label: '', needs: ['models'], rows: [sel('Default model', 'Used for new tasks unless someone picks another model.', 'g:mode', defaultMode, modeLabels)] },
    ] },
    'team-memory': { title: 'Team memory', sections: [
      ...waitingMem,
      ...teamMem,
      { label: 'How team rules are saved', rows: [teach] },
    ] },
    'team-members': { title: 'Members', sections: [
      { label: listState(data, 'members') !== 'ready' ? 'Members' : team.length === 1 ? '1 member' : `${team.length} members`, rows: [...team.map(m => {
        const first = m.name.split(' ')[0]
        return withAvatar({ ...SEL(m.name, [m.email, m.title].filter(Boolean).join(' · '), `p:${m.id}`, m.role === 'admin' ? 'Admin' : 'Member', ['Admin', 'Member']), tag: m.status === 'invited' ? 'Invited' : undefined, tagVariant: 'muted', can: 'changeRole', save: v => env.setRole(m.id, v === 'Admin' ? 'admin' : 'member'), confirm: v => removesAdmin(m, v),
          remove: m.id === me.id ? undefined : { label: `Remove ${m.name}`, title: `Remove ${m.name}?`, text: `${first} will lose access to Inhouse. Their past actions stay in the audit log.`, action: 'Remove', go: () => env.removeMember(m.id) } }, m.id)
      }), { ...R('Invite a member', 'New members sign in with their work email.', 'button', 'Invite member', 0, undefined, undefined, env.invite), can: 'invite' }] },
    ] },
    'team-spend': { title: 'Spending limits', sections: [
      { label: 'This month', needs: ['usage'], rows: [], spend: spendInfo() },
      { label: 'Limits and currency', rows: [
        ...inForce('s:cap', { ...txt('Monthly spending limit', 'Tasks, routines and jobs pause once this limit is reached. A web search can take it slightly over.', 's:cap', fmtCapSetting(usage.cap, d0)), type: 'money' }),
        { ...txt('Per-job limit', `Stops a background job once it reaches this amount (may run slightly over). Up to ${fmtMoney(moneyOf(MAX_JOB_BUDGET_USD, FIELD_CURRENCY), d0)}.`, 's:job_cap', fmtMoney(moneyOf(DEFAULT_JOB_BUDGET_USD, FIELD_CURRENCY), d0, { grouping: false })), type: 'jobBudget', keywords: 'job budget per job max cap' },
        ...inForce('s:alert', sel('Spending alert', `Notifies admins under the bell${usage.alertsChannel ? ' and posts to your alerts channel' : ''} when monthly spend reaches this percentage of your limit.`, 's:alert', `${usage.alertAt}%`, ['50%', '70%', '80%', '90%', '100%'])),
        sel('Display currency', 'Currency shown for amounts in reports and emails.', 's:currency', 'USD ($)', ['USD ($)', 'GBP (£)', 'EUR (€)', 'CAD ($)', 'AUD ($)']),
      ] },
      // The one stop for everything at once, next to the cap that stops it by itself.
      // Pause and Resume are Admin only (access-matrix rows 36 and 37). `editBrandSettings` is the `me().can` key
      // with the same class and allow list (row 10, pause-can.test.ts); a Member sees no button instead of one the server refuses.
      { label: 'Pause', rows: [{ ...R('Pause Inhouse agent', 'Stops every task, routine and job at once.', 'button', agent.paused ? 'Resume Inhouse agent' : 'Pause Inhouse agent', 1, undefined, undefined, env.togglePause), can: 'editBrandSettings' as const }] },
      { label: 'Billing accounts', rows: [R('AI provider', 'Billed at cost to your Anthropic account.', 'value', 'Anthropic'), R('Hosting', 'Billed at cost to your Cloudflare account.', 'value', 'Cloudflare')] },
    ] },
    'team-data': { title: 'Data and privacy', sections: [
      { label: 'Data storage', rows: [R('Connected tools', 'Orders, customers and financial data stay in your own tools. Your Inhouse agent only reads what a task needs.', 'value', 'In each tool'), R('Workspace data', 'Tasks, memory, routines and logs are stored in your own Cloudflare account.', 'value', 'Your Cloudflare account'), R('AI processing', 'Requests are sent to Anthropic through your own account.', 'value', 'Your Anthropic account')] },
      { label: 'How long data is kept', rows: [sel('Tasks', 'Tasks older than this are deleted automatically.', 'd:chats', '12 months', RETENTION), sel('Activity history', 'Records of actions and steps your Inhouse agent took. Older entries are deleted automatically.', 'd:steps', '12 months', RETENTION), R('Next cleanup', 'Data older than your retention periods is deleted at this time.', 'value', nextCleanup), R('Audit log', 'Record of changes to settings, rules and members. Always kept for 12 months.', 'value', '12 months')] },
      { label: 'Access', needs: ['members'], rows: [R('Team sign-in', 'Members sign in with their work email.', 'value', team.length === 1 ? '1 member' : `${team.length} members`)] },
      { label: 'Export and delete', rows: [{ ...R('Export workspace data', 'Download your tasks, files, memory, routines, skills, settings and logs in one file. Large exports can take a few minutes.', 'button', 'Export data', 0, undefined, undefined, exportEverything), can: 'exportData' as const }, R('Delete Inhouse agent and its data', `Permanently removes tasks, memory and logs from your Cloudflare account without changing your connected tools. Email ${SUPPORT_NAME} at ${SUPPORT_EMAIL} to request deletion.`, 'value', `${SUPPORT_NAME} · ${SUPPORT_EMAIL}`)] },
    ] },
    'team-audit': { title: 'Audit log', sections: [
      { label: 'Today', rows: [...pausedRow, ...auditLog.filter(e => auditDay(e) === 'Today').map(auditRow)] },
      { label: 'Earlier', rows: auditLog.filter(e => auditDay(e) === 'Earlier').map(auditRow) },
      // Day one: nothing was changed yet.
      { label: '', needs: ['audit'], rows: [], empty: auditLog.length === 0 && pausedRow.length === 0 ? 'No changes yet. Changes to settings, rules and members appear here.' : undefined },
      { label: '', rows: data.more.audit ? [{ ...R('Older changes', 'Showing the most recent changes.', 'button', 'Load more', 0, undefined, undefined, () => env.loadMore('audit')), busy: env.loadingMore }] : [] },
      { label: 'Export', rows: [{ ...R('Download audit log', "Permanent 12-month record of changes to settings, rules, members, tools and memory. Entries can't be edited.", 'button', 'Download CSV', 0, undefined, undefined, () => {
        if (env.exportFromServer) return env.exportFromServer()
        // A plain space in every cell: the no-break space before AM or PM is for the screen, not a spreadsheet.
        const lines = [[...AUDIT_CSV_HEADER], ...auditLog.map(e => [`${auditDay(e)} ${fmtWhen(e.at, now, d0)}`, e.who, e.what, e.detail].map(plainSpaces))]
        env.download('inhouse-audit-log.csv', lines.map(l => l.map(csvCell).join(',')).join('\n') + '\n', 'text/csv')
        env.toast('Audit log downloaded')
      }) }] },
    ] },
  }
  // Built only when it's asked for, from what Settings.tsx read.
  if (tab === 'team-slack' && hasSlack(data.tools)) return slackPage(env.notify, env.me?.role ?? null, env.openSettings)
  // Whether Slack is connected comes with the tools: until then the page keeps its name, with no content.
  if (tab === 'team-slack' && listState(data, 'tools') !== 'ready') return { title: 'Slack notifications', sections: [] }
  // A page that is gone never renders, even for the frame before a deep link to it is redirected (App.tsx).
  return Object.hasOwn(pages, tab) ? pages[tab] : pages['you-general']
}
