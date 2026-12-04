// The settings registry as plain data: each key's scope, the rule its value must meet and whether the audit log may hold
// it as it is (p2-design.md section 6). This file has NO imports, so a client that only needs to check a value (the mock)
// doesn't pull zod's runtime into its bundle; settings.ts builds its zod schemas from these rows, so the rules are
// defined once, and settings-table.test.ts compares the two on the same inputs.
export type SettingScopeName = 'personal' | 'brand' | 'technical'
/**
 * What a value must be: one of a list, a switch, text of a length (after trimming), the money field's saved text, a
 * member id or `anyone`, or a host list (P3, `t:webfetch`).
 */
export type ValueRule =
  | { t: 'enum'; values: readonly string[] }
  | { t: 'bool' }
  | { t: 'text'; min: number; max: number }
  | { t: 'cap'; maxUsd?: number; minUsd?: number }
  | { t: 'member' }
  | { t: 'hostlist' }
  | { t: 'timezone' }
  | { t: 'connection' }
export interface SettingRow { scope: SettingScopeName; rule: ValueRule; auditSafe: boolean }

// ---------- the option lists, copied exactly from src/screens/settings/content.ts and src/state/derive.ts ----------
export const THEMES = ['System', 'Light', 'Dark'] as const
export const LANGUAGES = ['English (US)', 'English (UK)', 'Español', 'Français', 'Deutsch'] as const
export const TEXT_SIZES = ['90%', '100%', '110%', '125%'] as const
/** Common zones with friendly labels in Settings (shown first in the picker; S-36 allows any valid IANA zone). */
export const TIME_ZONE_IDS = [
  'Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Denver',
  'America/Los_Angeles', 'Australia/Sydney',
] as const
/** Shape of an IANA time zone id (`UTC` or `Area/Location`, e.g. `Asia/Kolkata`); runtime acceptance is checked with `Intl.DateTimeFormat('en', { timeZone })`. */
export const TIME_ZONE_PATTERN = /^(?:UTC|[A-Z][A-Za-z0-9_+-]{0,30}(?:\/[A-Za-z0-9_+-]{1,32}){1,2})$/
/**
 * Whether `value` is a valid IANA time zone: matches `TIME_ZONE_PATTERN` and is accepted by the runtime's
 * `Intl.DateTimeFormat('en', { timeZone })` probe (accepts aliases like `Asia/Kolkata` and `Asia/Calcutta`
 * without depending on `Intl.supportedValuesOf`). The probe is supplied by `src/lib/format.ts` or
 * `server/usage/month.ts` so `shared/` stays free of `Intl` (`scripts/check-format.mjs`).
 */
export function isValidTimeZone(value: string, runtimeAccepts: (tz: string) => boolean): boolean {
  return TIME_ZONE_PATTERN.test(value) && runtimeAccepts(value)
}
/**
 * Ordered options for the Settings time zone picker (S-36): the nine labelled zones first, then the rest of
 * `supported` (from `Intl.supportedValuesOf('timeZone')` when present), plus `UTC`, plus any stored value
 * not already listed.
 */
export function timeZonePickerOptions(supported: readonly string[], stored?: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (tz: string) => {
    if (tz && !seen.has(tz)) { seen.add(tz); out.push(tz) }
  }
  for (const tz of TIME_ZONE_IDS) add(tz)
  for (const tz of supported) add(tz)
  add('UTC')
  if (stored) add(stored)
  return out
}
export const WAIT_ALERTS = ['Right away', 'Once an hour', 'Once a day'] as const
export const ALERT_AT = ['50%', '70%', '80%', '90%', '100%'] as const
export const CURRENCIES = ['USD ($)', 'GBP (£)', 'EUR (€)', 'CAD ($)', 'AUD ($)'] as const
export const STAGES = ['Watch', 'Act', 'Run'] as const
export const TONES = ['Friendly and short', 'Warm and detailed', 'Formal and brief', 'Plain and direct'] as const
export const EFFORT_LABELS = ['Low', 'Medium', 'High', 'Extra high', 'Highest'] as const
export const DAILY_LIMITS = ['10 actions', '25 actions', '50 actions', '100 actions', '200 actions'] as const
export const RESTOCK_LIMITS = ['25 units', '50 units', '100 units', '250 units', '500 units'] as const
/** How many agent steps one turn may take (`t:max_turns`, p3-design 4.9). */
export const MAX_TURNS = ['10', '25', '50', '100'] as const

/** `t:webfetch_mode`'s values (M3-F, N29): only the brand's listed hosts, or any public host. */
export const WEBFETCH_MODES = ['list', 'open'] as const
export type WebFetchMode = (typeof WEBFETCH_MODES)[number]

/** The retention classes the Data and access page offers (and the P8 table registry's terms). */
export const RETENTION = ['3 months', '6 months', '12 months', '24 months', 'Until deleted'] as const

/** The money field's saved text: whole US dollars or two-digit cents, no grouping, above $0 and up to $100,000 ("$320", "$300.50"). */
export const CAP_PATTERN = /^\$\d{1,6}(\.\d{2})?$/
export const capOk = (v: string, maxUsd = 100_000, minUsd = 0) =>
  CAP_PATTERN.test(v) && Number(v.slice(1)) > 0 && Number(v.slice(1)) >= minUsd && Number(v.slice(1)) <= maxUsd

/** `s:job_cap` when unset, and the code ceiling an Admin can't pass (Wasim, 2026-11-26). */
export const DEFAULT_JOB_BUDGET_USD = 25
export const MAX_JOB_BUDGET_USD = 100
/** The ledger's start hold ($0.25, server/usage/ledger.ts `START_HOLD_MICRO`): a job cap below it refuses every turn. */
export const MIN_JOB_BUDGET_USD = 0.25
/**
 * The runner protocol's `Hostname` rule (shared/protocol/index.ts; copied, since this file has no imports, and
 * compared with it in settings-hostlist.test.ts): lowercase labels, at least two, no trailing dot.
 */
export const HOSTNAME_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/
/**
 * A name whose last label is all digits or `0x` hex reads as an IPv4 literal to a URL parser (`10.0.0.1`,
 * `0x7f.0x1`, `1.0x7f`): never a WebFetch host.
 */
const NUMERIC_TLD = /\.(\d+|0x[0-9a-f]*)$/i
/**
 * The runner's local names and suffixes (shared/protocol/webfetch-hosts.ts, the list the runner and the protocol use;
 * copied here since this file has no imports, and compared with it in settings-hostlist.test.ts).
 */
export const LOCAL_HOST_NAMES = ['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']
export const LOCAL_HOST_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.home.arpa', '.lan', '.intranet', '.private', '.corp', '.home', '.svc']
/**
 * Why a host that fits the pattern is still never one WebFetch may reach, in plain words, or null: the runner refuses it
 * at setup and every turn would then fail (`fetchHostRefusal`), so it can't be saved. A local name or suffix, and a
 * reserved label (`--` in the third and fourth places, punycode included), as the runner reads them.
 */
export function hostNeverReachable(h: string): string | null {
  if (!h.includes('.') || LOCAL_HOST_NAMES.includes(h) || LOCAL_HOST_SUFFIXES.some(s => h.endsWith(s))) return `${h} is a name inside a network, not a public website`
  if (h.split('.').some(label => label.slice(2, 4) === '--')) return `${h} uses a name form the agent can't open (write it in plain letters, digits and hyphens)`
  return null
}
export const HOSTLIST_MAX_HOSTS = 50
export const HOSTLIST_MAX_CHARS = 4000
/**
 * `t:webfetch`'s hosts: newline-separated, each a hostname (not an IP literal), at most 50 hosts and 4,000 characters.
 * Empty is valid and means no host: WebFetch reaches only listed hosts (P8a S; before it, empty meant any public host).
 * Null when the value breaks a rule.
 */
export function parseHostlist(v: string): string[] | null {
  if (v.length > HOSTLIST_MAX_CHARS) return null
  if (v === '') return []
  const hosts = v.split('\n')
  if (hosts.length > HOSTLIST_MAX_HOSTS) return null
  return hosts.every(h => HOSTNAME_PATTERN.test(h) && !NUMERIC_TLD.test(h) && hostNeverReachable(h) === null) ? hosts : null
}

/** A member id: 'm_' and a random or fixed suffix (members.ts `MemberIdSchema`). */
export const MEMBER_ID_PATTERN = /^m_[A-Za-z0-9_-]{1,64}$/

/** A tool connected by address, by its account id `mcp:<slug>` (connections.ts `ConnectionIdSchema`, written out here). */
export const CONNECTION_ID_PATTERN = /^mcp:[a-z][a-z0-9]{1,23}$/

const bool: ValueRule = { t: 'bool' }
const text = (min: number, max: number): ValueRule => ({ t: 'text', min, max })
const oneOf = (values: readonly string[]): ValueRule => ({ t: 'enum', values })
/** A setting logged redacted (`{ len, hash }`): the default, so a new key is never logged verbatim by accident. */
const spec = (scope: SettingScopeName, rule: ValueRule): SettingRow => ({ scope, rule, auditSafe: false })
/** A setting logged verbatim: only for a closed enum or a switch, which can never hold a name or an email. */
const safe = (scope: SettingScopeName, rule: ValueRule): SettingRow => ({ scope, rule, auditSafe: true })

/** Keys matched exactly. */
export const EXACT_ROWS: Record<string, SettingRow> = {
  // personal
  'g:name': spec('personal', text(1, 80)),
  'g:theme': safe('personal', oneOf(THEMES)),
  'g:lang': safe('personal', oneOf(LANGUAGES)),
  'g:size': safe('personal', oneOf(TEXT_SIZES)),
  'n:wait': safe('personal', oneOf(WAIT_ALERTS)),
  // Free text until the server holds a closed list of channel names (a later phase makes it an enum): redacted in the log.
  'n:channel': spec('personal', text(1, 80)),
  'n:slack': safe('personal', bool),
  'n:weekly': safe('personal', bool),
  'm:learn': safe('personal', bool),
  // brand
  // The brand's name (the sidebar, the delete request): free text an Admin writes, so it is redacted in the log.
  'b:name': spec('brand', text(1, 80)),
  'g:tz': safe('brand', { t: 'timezone' }),
  'm:ask': safe('brand', bool),
  's:cap': safe('brand', { t: 'cap' }),
  's:job_cap': safe('brand', { t: 'cap', maxUsd: MAX_JOB_BUDGET_USD, minUsd: MIN_JOB_BUDGET_USD }),
  's:alert': safe('brand', oneOf(ALERT_AT)),
  's:currency': safe('brand', oneOf(CURRENCIES)),
  // M1-F (N7): the brand's web switches, an Admin's to flip (before M1-F web search was a technical key; a stored row keeps
  // its value, since rows are keyed by owner and key and the scope comes from here). Web search is on only when stored
  // true (`webSearchOn`; new brands seed it on in `server/seed/brand.ts`, S-42, so existing brands without a row stay off);
  // reading web pages is on unless set to false (`webFetchOn`). Which hosts a page may come from stays the
  // Inhouse team's (`t:webfetch_mode`, which alone can set `open`). A2 (Stage 2): the host list `t:webfetch` is an Admin's
  // too, since the default is the list (`webFetchMode`) and an Admin adds the sites the brand's agent may read. A row saved
  // earlier keeps its value (rows are keyed by owner and key, so the move needs no migration).
  't:websearch': safe('brand', bool),
  't:webfetch_on': safe('brand', bool),
  // P3 (p3-design 4.9). A host list is free text, so it's redacted in the log like any text.
  't:webfetch': spec('brand', { t: 'hostlist' }),
  // Stage 2 S-40 (decision 10, Wasim 2026-12-03): the one tool connected by address whose writes a member may approve
  // themselves, by its account id (`mcp:<slug>`), an Admin's to set (route 10). Each write still shows its exact card, every
  // time; every other connected tool stays admin only. Unset or a reset: none (`membersApproveTool`). An account id is
  // ours (audit lines already carry it), so it's logged as it is.
  't:mcp_member_approve': safe('brand', { t: 'connection' }),
  // technical
  'stage': safe('technical', oneOf(STAGES)),
  't:tone': safe('technical', oneOf(TONES)),
  't:signs': spec('technical', text(1, 80)),
  // Free text until the server holds a closed list of model mode labels (a later phase makes it an enum): redacted in the log.
  'g:mode': spec('technical', text(1, 80)),
  'l:daily': safe('technical', oneOf(DAILY_LIMITS)),
  'l:restock': safe('technical', oneOf(RESTOCK_LIMITS)),
  'd:chats': safe('technical', oneOf(RETENTION)),
  'd:steps': safe('technical', oneOf(RETENTION)),
  'd:2fa': safe('technical', bool),
  't:max_turns': safe('technical', oneOf(MAX_TURNS)),
  // M3-F (N29): how far reading web pages reaches, the Inhouse team's: `list` (only `t:webfetch`'s hosts) or `open` (any
  // public host, every other check kept). Missing: `list` (`webFetchMode`, A2).
  't:webfetch_mode': safe('technical', oneOf(WEBFETCH_MODES)),
  // A3: the most any brand's monthly cap can be, the Inhouse team's alone (an Admin reads it, the cap screen says it). Unset:
  // no extra limit. The ledger holds `s:cap` down to it (`CAP_MICRO_SQL`) and a save of `s:cap` above it is refused.
  's:cap_ceiling': safe('technical', { t: 'cap' }),
  // Stage 2 A6 (decision 10): the product half of the master switch for writes in tools connected by address
  // (`mcp.tool.call`), the Inhouse team's. Missing, a reset or true: on; false or anything else: off (`mcpWritesSwitchOn`).
  't:mcp_writes': safe('technical', bool),
}

/**
 * How far reading web pages reaches, from `t:webfetch_mode` as stored (M3-F, N29; the default is the list since Stage 2
 * A2). Pass `undefined` for a setting with no row:
 *  - the mode set to `open` is `open`: only the Inhouse team can store it (the mode is a technical setting);
 *  - anything else is `list`: no mode, a reset (null), `list`, or a value that isn't a mode (fail closed). The brand's
 *    Admins then decide the hosts (`t:webfetch`); a brand with no host listed reaches none (#744).
 * `open` keeps every other check of the egress: the off switch, scheme, port, the address block and the leak check
 * before DNS on every hop (server/egress/webfetch.ts).
 */
export const webFetchMode = (storedMode: unknown): WebFetchMode => (storedMode === 'open' ? 'open' : 'list')

/**
 * Whether web search is on from `t:websearch` as stored: only an explicit `true` is on; missing (undefined), reset
 * (null), false, or any other value is off (fail closed so existing brands without a row stay off). New brands seed
 * `t:websearch = true` in `server/seed/brand.ts` (S-42).
 */
export const webSearchOn = (stored: unknown): boolean => stored === true
/**
 * Whether reading web pages is on from `t:webfetch_on` as stored: missing (undefined) or a reset (null) is the default,
 * on; true is on; false is off, and so is any other value (fail closed).
 */
export const webFetchOn = (stored: unknown): boolean => stored === undefined || stored === null || stored === true

/**
 * Stage 2 A6 (decision 10): whether writes in tools connected by address may be asked for and sent, from `t:mcp_writes`
 * as stored: missing (undefined) or a reset (null) is the default, on; true is on; false is off, and so is any other value
 * (fail closed). Off: those tools still read, every write to them is refused (approved ones still in their hold too) and
 * nothing disconnects. The server reads the stored text the same way, in SQL too (server/permissions/mcp-writes.ts).
 */
export const mcpWritesSwitchOn = (stored: unknown): boolean => stored === undefined || stored === null || stored === true

/** Stage 2 S-40: the key of the connected tool whose writes members may approve. */
export const MEMBERS_APPROVE_SETTING = 't:mcp_member_approve'

/**
 * Stage 2 S-40: the tool connected by address whose writes members may approve, from `t:mcp_member_approve` as stored:
 * its account id when that's one (`mcp:<slug>`), else null (missing, a reset, or any other value: none, fail closed). The
 * server reads the stored text the same way, in SQL too (server/permissions/members-approve.ts).
 */
export const membersApproveTool = (stored: unknown): string | null =>
  typeof stored === 'string' && CONNECTION_ID_PATTERN.test(stored) ? stored : null

/** An id inside a key (a model, a run-limit job). */
const ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,63}'
/** Keys with an id in them, tried after the exact keys (so `l:daily` is never read as the job `daily`). */
export const PATTERN_ROWS: [RegExp, SettingRow][] = [
  [new RegExp(`^tm:${ID}:effort$`), safe('technical', oneOf(EFFORT_LABELS))],
  [new RegExp(`^tm:${ID}:on$`), safe('technical', oneOf(['off', 'on']))],
  [new RegExp(`^l:${ID}$`), safe('technical', bool)],
  // A stored approval rule can name a member or allow anyone.
  [/^a:(0|[1-9]\d{0,3})$/, safe('brand', { t: 'member' })],
]

/** The row of a settings key, or null when it isn't a setting (see `settingSpec` in settings.ts). */
export function settingRow(key: string): SettingRow | null {
  if (Object.hasOwn(EXACT_ROWS, key)) return EXACT_ROWS[key]
  for (const [re, row] of PATTERN_ROWS) if (re.test(key)) return row
  return null
}

/** Whether `value` meets `rule`: the same answer as the zod schema settings.ts builds from it. */
export function meetsRule(rule: ValueRule, value: unknown): boolean {
  switch (rule.t) {
    case 'bool': return typeof value === 'boolean'
    case 'enum': return typeof value === 'string' && rule.values.includes(value)
    case 'text': { if (typeof value !== 'string') return false; const n = value.trim().length; return n >= rule.min && n <= rule.max }
    case 'cap': return typeof value === 'string' && capOk(value, rule.maxUsd, rule.minUsd)
    case 'member': return typeof value === 'string' && (value === 'anyone' || MEMBER_ID_PATTERN.test(value))
    case 'hostlist': return typeof value === 'string' && parseHostlist(value) !== null
    case 'timezone': return typeof value === 'string' && TIME_ZONE_PATTERN.test(value)
    case 'connection': return typeof value === 'string' && CONNECTION_ID_PATTERN.test(value)
  }
}
