// The settings registry as plain data: each key's scope, the rule its value must meet and whether the audit log may hold
// it as it is (p2-design.md section 6). This file has NO imports, so a client that only needs to check a value (the mock)
// doesn't pull zod's runtime into its bundle; settings.ts builds its zod schemas from these rows, so the rules are
// defined once, and settings-table.test.ts compares the two on the same inputs.
export type SettingScopeName = 'personal' | 'brand' | 'technical'
/**
 * What a value must be: one of a list, a switch, text of a length (after trimming), the money field's saved text, a
 * member id or `anyone`, or a host list (`t:webfetch`).
 */
export type ValueRule =
  | { t: 'enum'; values: readonly string[] }
  | { t: 'bool' }
  | { t: 'text'; min: number; max: number }
  | { t: 'cap'; maxUsd?: number; minUsd?: number }
  | { t: 'member' }
  | { t: 'hostlist' }
  | { t: 'timezone' }
  | { t: 'connections' }
  | { t: 'checktools' }
export interface SettingRow { scope: SettingScopeName; rule: ValueRule; auditSafe: boolean }

// ---------- the option lists, copied exactly from src/screens/settings/content.ts and src/state/derive.ts ----------
export const THEMES = ['System', 'Light', 'Dark'] as const
export const LANGUAGES = ['English (US)', 'English (UK)', 'Español', 'Français', 'Deutsch'] as const
export const TEXT_SIZES = ['90%', '100%', '110%', '125%'] as const
/** Common zones with friendly labels in Settings (shown first in the picker; any valid IANA zone is allowed). */
export const TIME_ZONE_IDS = [
  'Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Denver',
  'America/Los_Angeles', 'Australia/Sydney',
] as const
/** The zone a brand that never set `g:tz` runs in: the server schedules routines in it and the app shows times in it. */
export const DEFAULT_TIME_ZONE = 'America/New_York'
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
 * Ordered options for the Settings time zone picker: the nine labelled zones first, then the rest of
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
export const EFFORT_LABELS = ['Low', 'Medium', 'High', 'Extra high', 'Highest'] as const
/** The models an Admin may give a mode (`tm:<mode>:model`), strongest first: the family, so a new version of one needs no setting rewritten. */
export const MODEL_KEYS = ['fable', 'opus', 'sonnet'] as const
export type ModelKey = (typeof MODEL_KEYS)[number]
export const DAILY_LIMITS = ['10 actions', '25 actions', '50 actions', '100 actions', '200 actions'] as const
export const RESTOCK_LIMITS = ['25 units', '50 units', '100 units', '250 units', '500 units'] as const
/** The most one price may drop in one change (`t:price_drop`), checked before anyone is asked (server/packs/ecommerce-shopify/operations/shopify-catalog.ts). */
export const PRICE_DROPS = ['10%', '25%', '50%', '75%', '90%', '100%'] as const
export const DEFAULT_PRICE_DROP: (typeof PRICE_DROPS)[number] = '50%'
export const PRICE_DROP_SETTING = 't:price_drop'
/** The percent in force from the setting as stored: the default when it was never set, was reset or isn't one of the list. */
export const priceDropLimit = (stored: unknown): number => Number.parseInt(PRICE_DROPS.find(p => p === stored) ?? DEFAULT_PRICE_DROP, 10)
/**
 * What a new discount code may have at most, checked before anyone is asked
 * (server/packs/ecommerce-shopify/operations/shopify-discount.ts): uses in all, and days until it ends. 1,000 uses covers a
 * newsletter's code for a small store, and a code that leaks out stops there; 90 days is one season's sale.
 */
export const DISCOUNT_USES = ['100', '250', '500', '1,000', '2,500', '5,000', '10,000'] as const
export const DISCOUNT_DAYS = ['7 days', '14 days', '30 days', '60 days', '90 days', '180 days', '365 days'] as const
export const DISCOUNT_USES_SETTING = 't:discount_uses'
export const DISCOUNT_DAYS_SETTING = 't:discount_days'
/** The most uses any code Inhouse makes may have, whatever the setting. */
export const DISCOUNT_USES_MAX = 10_000
export type DiscountLimits = { usesMax: number; daysMax: number }
const listed = <T extends string>(list: readonly T[], stored: unknown, otherwise: NoInfer<T>): T => list.find(x => x === stored) ?? otherwise
/** The two as Settings shows them: the default where one was never set, was reset or isn't one of its list. */
export const discountChoices = (settings: Readonly<Record<string, unknown>>) => ({
  uses: listed(DISCOUNT_USES, settings[DISCOUNT_USES_SETTING], '1,000'),
  days: listed(DISCOUNT_DAYS, settings[DISCOUNT_DAYS_SETTING], '90 days'),
})
export function discountLimits(settings: Readonly<Record<string, unknown>>): DiscountLimits {
  const { uses, days } = discountChoices(settings)
  return { usesMax: Number(uses.replace(',', '')), daysMax: Number.parseInt(days, 10) }
}
/** How many agent steps one turn may take (`t:max_turns`, p3-design 4.9). */
export const MAX_TURNS = ['10', '25', '50', '100'] as const
/** `t:max_turns` when unset. A person's turn that reaches it carries on as a long job, so a high cap costs no stop. */
export const DEFAULT_MAX_TURNS: (typeof MAX_TURNS)[number] = '100'

/** `t:webfetch_mode`'s values: only the brand's listed hosts, or any public host. */
export const WEBFETCH_MODES = ['list', 'open'] as const
export type WebFetchMode = (typeof WEBFETCH_MODES)[number]

/** The image models, by the short name their settings use (`im:<name>:on`), in the order Settings lists them. */
export const IMAGE_MODEL_KEYS = ['flux', 'gpt', 'sunburst', 'sunburst25', 'nano', 'muse', 'vector'] as const
export type ImageModelKey = (typeof IMAGE_MODEL_KEYS)[number]
/** The GPT Image models: each has a quality setting of its own (`im:<name>:quality`). Nano Banana's setting is its size. */
export const GPT_IMAGE_KEYS = ['gpt', 'sunburst', 'sunburst25'] as const satisfies readonly ImageModelKey[]
export type GptImageKey = (typeof GPT_IMAGE_KEYS)[number]
export const IMAGE_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export const IMAGE_RESOLUTIONS = ['1K', '2K', '4K'] as const
/** How many pictures a day a brand can allow (`im:day`), and the limit of a brand that set none. */
export const IMAGES_A_DAY = ['200', '500', '1,000'] as const
export const DEFAULT_IMAGES_A_DAY: (typeof IMAGES_A_DAY)[number] = '500'
/** The limit in force from the setting as stored: the default when it was never set, was reset or isn't one of the list. */
export const imagesADay = (stored: unknown): (typeof IMAGES_A_DAY)[number] => listed(IMAGES_A_DAY, stored, DEFAULT_IMAGES_A_DAY)

/** The retention classes the Data and access page offers (and the table registry's terms). */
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
 * Empty is valid and means no host: WebFetch reaches only listed hosts.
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
/** The most tools one set of connected tools names (`{ t: 'connections' }`). */
export const CONNECTION_SET_MAX = 50

/**
 * A set of connected tools as a setting stores it: account ids joined by a newline, each once, at most
 * CONNECTION_SET_MAX; the empty text is the empty set. Null when the text isn't one (a bad id, a repeat, a blank line).
 */
export function parseConnectionSet(v: string): string[] | null {
  if (v === '') return []
  const ids = v.split('\n')
  if (ids.length > CONNECTION_SET_MAX || new Set(ids).size !== ids.length) return null
  return ids.every(id => CONNECTION_ID_PATTERN.test(id)) ? ids : null
}

/**
 * The tools an Admin can leave out of the built-in store check, by the check's own name for each (today-kinds.ts
 * `CHECK_TOOLS`; written out since this file has no imports, and compared with it in settings-table.test.ts). Never
 * Shopify: the check is the store's, and a check without it would clear the store's figures from Today.
 */
export const CHECK_OFF_TOOLS = ['stripe', 'klaviyo', 'gorgias', 'shipbob', 'loopreturns', 'triplewhale'] as const
export type CheckOffTool = (typeof CHECK_OFF_TOOLS)[number]

/**
 * A set of those tools as a setting stores it: names joined by a newline, each once; the empty text is the empty set.
 * Null when the text isn't one (a tool the check can't leave out, a repeat, a blank line).
 */
export function parseCheckToolSet(v: string): CheckOffTool[] | null {
  if (v === '') return []
  const tools = v.split('\n')
  if (new Set(tools).size !== tools.length) return null
  return tools.every(t => (CHECK_OFF_TOOLS as readonly string[]).includes(t)) ? tools as CheckOffTool[] : null
}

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
  // The brand's web switches, an Admin's to flip (a stored row keeps its value, since rows are keyed by owner and key and
  // the scope comes from here). Web search is on only when stored
  // true (`webSearchOn`; new brands seed it on in `server/seed/brand.ts`, so existing brands without a row stay off);
  // reading web pages is on unless set to false (`webFetchOn`). Which hosts a page may come from is a
  // technical setting (`t:webfetch_mode`, which alone can set `open`), an Admin's on route 12. The host list `t:webfetch` is an Admin's
  // too, since the default is the list (`webFetchMode`) and an Admin adds the sites the brand's agent may read. A row saved
  // earlier keeps its value (rows are keyed by owner and key, so the move needs no migration).
  't:websearch': safe('brand', bool),
  't:webfetch_on': safe('brand', bool),
  // Whether the agent may make images, an Admin's: on unless set to false (`imagesOn`).
  't:images': safe('brand', bool),
  // Whether the agent may read a customer's details (a name, an email) from the brand's store, an Admin's: on unless set
  // to false (`customerDetailsOn`). Off, no read that answers them is listed or run (server/egress/customer-details.ts).
  't:customer_details': safe('brand', bool),
  // How it makes them, an Admin's too (`imageChoices`, shared/image-models.ts): the model it uses unless the task needs
  // another, which models it may use at all (`imageChoices` says what an unset one is), their quality, and how many pictures a day.
  'im:default': safe('brand', oneOf(IMAGE_MODEL_KEYS)),
  ...Object.fromEntries(IMAGE_MODEL_KEYS.map(k => [`im:${k}:on`, safe('brand', oneOf(['off', 'on']))])),
  ...Object.fromEntries(GPT_IMAGE_KEYS.map(k => [`im:${k}:quality`, safe('brand', oneOf(IMAGE_QUALITIES))])),
  'im:nano:quality': safe('brand', oneOf(IMAGE_RESOLUTIONS)),
  'im:day': safe('brand', oneOf(IMAGES_A_DAY)),
  // A host list is free text, so it's redacted in the log like any text.
  't:webfetch': spec('brand', { t: 'hostlist' }),
  // "Members can use changes": the tools connected by address whose writes a member may use as an Admin would (run on a
  // tool switched On, their own card on Ask each time), by account id (`mcp:<slug>`), joined by a newline, an Admin's
  // to set (route 10). Every other connected tool stays admin only. Unset, empty or a reset: none (`membersApproveTools`).
  // An account id is ours (audit lines already carry it), so it's logged as it is.
  't:mcp_member_approve': safe('brand', { t: 'connections' }),
  // The tools the built-in store check leaves out, by the check's name for each, joined by a newline, an Admin's to set
  // (route 10). Unset, empty or a reset: it reads every connected tool (`checkToolsOff`). The names are ours, so it's
  // logged as it is.
  't:check_off': safe('brand', { t: 'checktools' }),
  // The largest price drop, an Admin's (route 10).
  [PRICE_DROP_SETTING]: safe('brand', oneOf(PRICE_DROPS)),
  // The limits on a new discount code, an Admin's (route 10).
  [DISCOUNT_USES_SETTING]: safe('brand', oneOf(DISCOUNT_USES)),
  [DISCOUNT_DAYS_SETTING]: safe('brand', oneOf(DISCOUNT_DAYS)),
  // technical
  'stage': safe('technical', oneOf(STAGES)),
  // Free text until the server holds a closed list of model mode labels (a later phase makes it an enum): redacted in the log.
  'g:mode': spec('technical', text(1, 80)),
  'l:daily': safe('technical', oneOf(DAILY_LIMITS)),
  'l:restock': safe('technical', oneOf(RESTOCK_LIMITS)),
  'd:chats': safe('technical', oneOf(RETENTION)),
  'd:steps': safe('technical', oneOf(RETENTION)),
  't:max_turns': safe('technical', oneOf(MAX_TURNS)),
  // How far reading web pages reaches, an Admin's: `list` (only `t:webfetch`'s hosts) or `open` (any
  // public host, every other check kept). Missing: `list` (`webFetchMode`).
  't:webfetch_mode': safe('technical', oneOf(WEBFETCH_MODES)),
}

/**
 * How far reading web pages reaches, from `t:webfetch_mode` as stored. Pass `undefined` for a setting with no row:
 *  - the mode set to `open` is `open`: only an Admin can store it (the mode is a technical setting);
 *  - anything else is `list`: no mode, a reset (null), `list`, or a value that isn't a mode (fail closed). The brand's
 *    Admins then decide the hosts (`t:webfetch`); a brand with no host listed reaches none.
 * `open` keeps every other check of the egress: the off switch, scheme, port, the address block and the leak check
 * before DNS on every hop (server/egress/webfetch.ts).
 */
export const webFetchMode = (storedMode: unknown): WebFetchMode => (storedMode === 'open' ? 'open' : 'list')

/**
 * Whether web search is on from `t:websearch` as stored: only an explicit `true` is on; missing (undefined), reset
 * (null), false, or any other value is off (fail closed so existing brands without a row stay off). New brands seed
 * `t:websearch = true` in `server/seed/brand.ts`.
 */
export const webSearchOn = (stored: unknown): boolean => stored === true
/**
 * Whether reading web pages is on from `t:webfetch_on` as stored: missing (undefined) or a reset (null) is the default,
 * on; true is on; false is off, and so is any other value (fail closed).
 */
export const webFetchOn = (stored: unknown): boolean => stored === undefined || stored === null || stored === true
/** Whether the agent may make images, from `t:images` as stored: on by default, and off for `false` or any value that isn't a switch's, as `webFetchOn`. */
export const imagesOn = (stored: unknown): boolean => stored === undefined || stored === null || stored === true

/** The key of the Admin's block on customer details. */
export const CUSTOMER_DETAILS_SETTING = 't:customer_details'
/**
 * Whether the agent may read a customer's details, from `t:customer_details` as stored: on by default (a brand that
 * gave the store's permission gets the read), and off for `false` or any value that isn't a switch's, as `webFetchOn`.
 */
export const customerDetailsOn = (stored: unknown): boolean => stored === undefined || stored === null || stored === true

/** The key of "Members can use changes": the connected tools whose writes members may use. */
export const MEMBERS_APPROVE_SETTING = 't:mcp_member_approve'

/**
 * The tools connected by address whose writes members may use, from `t:mcp_member_approve` as stored: each line of the
 * text that is an account id (`mcp:<slug>`), once, in order; none when the value isn't text (missing, a reset, anything
 * else: fail closed). Lenient on purpose, line by line, so it reads exactly what the server's SQL matches (an id between
 * newlines, server/permissions/members-approve.ts `membersApproveSql`); only a valid set is ever written.
 */
export const membersApproveTools = (stored: unknown): string[] =>
  typeof stored === 'string' ? [...new Set(stored.split('\n').filter(id => CONNECTION_ID_PATTERN.test(id)))] : []

/** The key of the built-in store check's "Reads" list: the connected tools it leaves out. */
export const CHECK_OFF_SETTING = 't:check_off'

/**
 * The tools the store check leaves out, from `t:check_off` as stored: each line that names a tool it can leave out,
 * once, in the check's order; none when the value isn't text (missing, a reset, anything else). Line by line, so a
 * name a newer build stored and this one doesn't know costs that name alone; only a valid set is ever written.
 */
export const checkToolsOff = (stored: unknown): CheckOffTool[] => {
  if (typeof stored !== 'string') return []
  const lines = new Set(stored.split('\n'))
  return CHECK_OFF_TOOLS.filter(t => lines.has(t))
}

/** An id inside a key (a mode, a run-limit job). */
const ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,63}'
/** Keys with an id in them, tried after the exact keys (so `l:daily` is never read as the job `daily`). */
export const PATTERN_ROWS: [RegExp, SettingRow][] = [
  [new RegExp(`^tm:${ID}:effort$`), safe('technical', oneOf(EFFORT_LABELS))],
  [new RegExp(`^tm:${ID}:on$`), safe('technical', oneOf(['off', 'on']))],
  [new RegExp(`^tm:${ID}:model$`), safe('technical', oneOf(MODEL_KEYS))],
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
    case 'connections': return typeof value === 'string' && parseConnectionSet(value) !== null
    case 'checktools': return typeof value === 'string' && parseCheckToolSet(value) !== null
  }
}
