// The morning check's result, normalised then checked (p4-w3.md section 3, step 2). The SDK checks only the reduced wire
// schema, so cosmetic overruns are fixed here and counted, never failed; a structural error is `invalid_result`. Leads
// are never fatal: a bad one is dropped and counted, and a result with no list of them has none. Gaps come out in their
// stored form (shared/contract/today-kinds.ts `gapOf`), each once.
import { ITEMS_MAX, KIND_KEYS, LEADS_MAX, MorningCheckLeadSchema, MorningCheckResultSchema, PROBLEM_KINDS, WIRE_CELL_MAX, WIRE_SOURCE_TEXT_MAX } from '../../shared/contract/today.ts'
import type { MorningCheckIgnored, MorningCheckLead, MorningCheckResult, ProblemKey, StoredGap } from '../../shared/contract/today.ts'
import { MEASURES, gapOf, unitOf } from '../../shared/contract/today-kinds.ts'
import type { Measure } from '../../shared/contract/today-kinds.ts'
import type { LeadKind } from '../../shared/contract/picks.ts'
import { LEADS, leadValueOf } from '../../shared/picks.ts'
import { currencyDigits } from '../../shared/currency-digits.ts'
import { STRUCTURED_OUTPUT_MAX_BYTES, jsonBytes } from '../../shared/protocol/index.ts'
import { headlineNumber } from '../../shared/today-headline.ts'

export interface Normalised {
  /** Strings cut to their maximum (ending `…`). */
  truncated: number
  /** `found` rows that aren't a pair, `found` and `sources` past their maxima, and `more` entries that name no kind or repeat one. */
  dropped: number
  /** Items whose `key` repeated an earlier item's. */
  deduped: number
  /** Items cut for coming past the cap (amber ones before any red one): their kinds join `more`. */
  overflow: number
  /** Costs nulled for a code that is no currency (the item stays). */
  costsRemoved: number
  /** Headline numbers nulled for not being one its kind can show (the item stays). */
  numbersRemoved: number
  /** Keys of the form `<kind>-<suffix>` put back to their kind (`low-stock-mc-low` is `low-stock`). */
  rekeyed: number
  /** Items whose area or severity wasn't their kind's, set to it. */
  corrected: number
  /** Leads that didn't parse, named a tool that isn't their kind's, repeated an earlier lead's kind, or came past the eighth. */
  leadsDropped: number
}

const isKind = (key: string): key is ProblemKey => (KIND_KEYS as readonly string[]).includes(key)
/**
 * The kind a key names: itself, or (when it starts with a kind and `-`) the longest kind in it as whole words that
 * starts inside that leading kind. Null when it names none.
 */
export function kindOf(key: string): ProblemKey | null {
  if (isKind(key)) return key
  // A key must start with a kind and `-`. Then the longest kind in it as whole hyphen-joined words wins, but only one that
  // starts inside the leading kind: `open-returns-not-restocked` is `returns-not-restocked` (it starts inside
  // `open-returns`), while `oversold-low-stock` stays `oversold` (`low-stock` starts after it, so it's a suffix).
  // `mc-low-stock` names none.
  const leading = KIND_KEYS.filter(k => key.startsWith(`${k}-`))
  if (leading.length === 0) return null
  const lead = leading.reduce((a, b) => (b.length > a.length ? b : a))
  const words = `-${key}-`
  const starts = KIND_KEYS.filter(k => {
    const at = words.indexOf(`-${k}-`)
    return at !== -1 && at < lead.length
  })
  return starts.reduce((a, b) => (b.length > a.length ? b : a), lead)
}

export type { StoredGap }

export type Checked =
  | { ok: { result: Omit<MorningCheckResult, 'gaps' | 'more' | 'ignored'> & { gaps: StoredGap[]; more: ProblemKey[]; ignored: MorningCheckIgnored[] }; counts: Normalised } }
  | { invalid: true }

/** Item strings that may be cut (`key` may not: a cut key breaks its pattern, so it stays and fails). */
const ITEM_MAX = { title: 120, sub: 200, costNote: 100, next: 140, since: 40 } as const
const CELL_MAX = 160
const SOURCE_NAME_MAX = 40
const LEAD_FACT_MAX = 100

/** `s` cut to `max` characters, preferring a word boundary and ending in `…` (a surrogate pair is never split). */
export function cut(s: string, max: number): string {
  if (s.length <= max) return s
  let head = s.slice(0, max - 1)
  if (/\s/.test(s[max - 1]!)) {
    const trimmed = head.trimEnd()
    if (trimmed.length > 0) head = trimmed
  } else {
    const at = head.search(/\s+\S*$/)
    if (at > 0 && /\S/.test(head.slice(0, at))) head = head.slice(0, at)
  }
  const last = head.charCodeAt(head.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1)
  return `${head}…`
}

/** `s` cut as `cut` does until its JSON takes at most `max` bytes, its quotes aside. */
function cutBytes(s: string, max: number): string {
  let out = s
  for (let n = s.length - 1; jsonBytes(out) - 2 > max; n--) out = cut(s, n)
  return out
}

/**
 * A result over the structured-output cap, with every text cut to as many bytes as the wire allows it characters: a full
 * result at those limits fits the cap in ASCII, so it then fits in any script. No item is dropped. One under it is kept as it is.
 */
function fitCap<T extends Pick<MorningCheckResult, 'items' | 'leads'>>(result: T, counts: Normalised): T {
  if (jsonBytes(result) <= STRUCTURED_OUTPUT_MAX_BYTES) return result
  const fit = (s: string, max: number): string => {
    const out = cutBytes(s, max)
    if (out !== s) counts.truncated++
    return out
  }
  return {
    ...result,
    items: result.items.map(i => ({
      ...i, title: fit(i.title, ITEM_MAX.title), sub: fit(i.sub, ITEM_MAX.sub), costNote: fit(i.costNote, ITEM_MAX.costNote), next: fit(i.next, ITEM_MAX.next),
      found: i.found.map(row => row.map(c => fit(c, WIRE_CELL_MAX))),
      sources: i.sources.map(s => ({ ...s, n: fit(s.n, SOURCE_NAME_MAX), text: fit(s.text, WIRE_SOURCE_TEXT_MAX) })),
    })),
    leads: result.leads.map(l => ({ ...l, fact: fit(l.fact, LEAD_FACT_MAX) })),
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The leads worth keeping, in the model's order (its strongest first): the fact trimmed and cut to its maximum, the
 * value kept only as the sales change's unsigned percent and otherwise none (never cut into a question), then each
 * checked alone. One that doesn't parse, a second of a kind (each kind has one fixed question) and any past the eighth
 * are dropped and counted; a cut is counted only on a lead that is kept.
 */
function normaliseLeads(raw: unknown, counts: Normalised): MorningCheckLead[] {
  if (!Array.isArray(raw)) return []
  const kept: MorningCheckLead[] = []
  for (const l of raw) {
    if (!isObject(l)) {
      counts.leadsDropped++
      continue
    }
    const fact = typeof l.fact === 'string' ? l.fact.trim() : l.fact
    const long = typeof fact === 'string' && fact.length > LEAD_FACT_MAX
    const kind = typeof l.kind === 'string' && Object.hasOwn(LEADS, l.kind) ? (l.kind as LeadKind) : null
    // A value of the wrong type still fails the lead (a broken shape); a string that isn't the kind's value is none.
    const value = kind !== null && (l.value === null || typeof l.value === 'string') ? leadValueOf(kind, l.value) : l.value
    const parsed = MorningCheckLeadSchema.safeParse({ ...l, fact: long ? cut(fact as string, LEAD_FACT_MAX) : fact, value })
    if (!parsed.success || LEADS[parsed.data.kind].tool !== parsed.data.tool || kept.length === LEADS_MAX || kept.some(k => k.kind === parsed.data.kind)) {
      counts.leadsDropped++
      continue
    }
    if (long) counts.truncated++
    kept.push(parsed.data)
  }
  return kept
}

/** The check's red: what makes a card urgent (shared/contract/today-kinds.ts `SEVERITIES`). */
const RED = '#b23c22' satisfies MorningCheckResult['items'][number]['sev']
const isRed = (item: unknown): boolean => isObject(item) && item.sev === RED

/**
 * The kinds `more` names that aren't items already, each once, in the model's order. Never fatal: an entry that names no
 * kind (a suffixed key goes back to its kind, as an item's does) or repeats one is dropped and counted.
 */
function normaliseMore(raw: unknown, taken: ReadonlySet<unknown>, counts: Normalised): ProblemKey[] {
  if (!Array.isArray(raw)) return []
  const kept: ProblemKey[] = []
  for (const m of raw) {
    const kind = typeof m === 'string' ? kindOf(m) : null
    if (kind === null || taken.has(kind) || kept.includes(kind)) counts.dropped++
    else kept.push(kind)
  }
  return kept
}

/**
 * What the run says its rules left out, each kind and severity put right as an item's is. An entry that left out nothing
 * goes. Any other broken one fails the result: what a rule hid is never dropped without a word.
 */
function normaliseIgnored(raw: unknown, counts: Normalised): unknown {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return raw
  return raw.filter(e => !isObject(e) || e.count !== 0).map(e => {
    const kind = isObject(e) && typeof e.kind === 'string' ? kindOf(e.kind) : null
    if (kind === null) return e
    if (kind !== e.kind) counts.rekeyed++
    const { sevs } = PROBLEM_KINDS[kind]
    if ((sevs as readonly unknown[]).includes(e.sev)) return { ...e, kind }
    counts.corrected++
    return { ...e, kind, sev: sevs[0] }
  })
}

/**
 * `itemsMax` is the most items a result keeps. A valid result holds at most one item per kind, so the cap is reached
 * only when a run finds more kinds than ITEMS_MAX: the model names the rest in `more`, and an item past the cap is cut
 * here (counted) with its kind put first in `more`, so a kind that holds is never lost. Finding many things is no gap:
 * the coverage and gaps stay the model's. The cut keeps the red items first, then the others, each in the model's
 * order: a red card is what needs a person now, so it is never the one dropped while an amber one stays. Tests pass a
 * smaller cap to reach it.
 */
export function normaliseResult(raw: unknown, itemsMax: number = ITEMS_MAX): Checked {
  if (!isObject(raw)) return { invalid: true }
  const counts: Normalised = { truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 }
  const fit = (v: unknown, max: number): unknown => {
    if (typeof v !== 'string' || v.length <= max) return v
    counts.truncated++
    return cut(v, max)
  }
  let items: unknown = raw.items
  let cutKinds: ProblemKey[] = []
  if (Array.isArray(items)) {
    const seen = new Set<unknown>()
    const kept: unknown[] = []
    for (const it of items) {
      if (!isObject(it)) {
        kept.push(it)
        continue
      }
      // The key is the kind: a suffixed one goes back to its kind (counted); any other stays and fails the schema.
      const kind = typeof it.key === 'string' ? kindOf(it.key) : null
      const key = kind ?? it.key
      if (kind !== null && kind !== it.key) counts.rekeyed++
      if (typeof key === 'string' && seen.has(key)) {
        counts.deduped++
        continue
      }
      if (typeof key === 'string') seen.add(key)
      const next: Record<string, unknown> = { ...it, key }
      // The area is the kind's; a severity the kind doesn't take becomes its first.
      if (kind !== null) {
        const k = PROBLEM_KINDS[kind]
        if (next.area !== k.area) {
          next.area = k.area
          counts.corrected++
        }
        if (!(k.sevs as readonly unknown[]).includes(next.sev)) {
          next.sev = k.sevs[0]
          counts.corrected++
        }
        // A number the kind can't show is none: the finding matters more than its headline. A missing one stays missing.
        if (it.number !== undefined) {
          // A measure that is none of ours names none, so its number has no words to stand beside.
          if (it.measure !== undefined) next.measure = MEASURES.find(m => m === it.measure) ?? null
          next.number = headlineNumber(kind, it.number, next.measure as Measure | null | undefined)
          if (next.number === null && it.number !== null) counts.numbersRemoved++
        }
      }
      for (const [field, max] of Object.entries(ITEM_MAX)) if (field in next) next[field] = fit(next[field], max)
      if (Array.isArray(it.found)) {
        const rows = it.found.filter(r => Array.isArray(r) && r.length === 2 && r.every(c => typeof c === 'string'))
        counts.dropped += it.found.length - rows.length
        const kept6 = rows.slice(0, 6)
        counts.dropped += rows.length - kept6.length
        next.found = kept6.map(r => (r as string[]).map(c => fit(c, CELL_MAX)))
      }
      if (Array.isArray(it.sources)) {
        const kept10 = it.sources.slice(0, 10)
        counts.dropped += it.sources.length - kept10.length
        next.sources = kept10.map(s => (isObject(s) ? { ...s, ...('n' in s ? { n: fit(s.n, SOURCE_NAME_MAX) } : {}), ...('text' in s ? { text: fit(s.text, CELL_MAX) } : {}) } : s))
      }
      // Any real currency stands: the store's own is what its reads show, whatever "Display currency" says, and Today
      // formats each amount in its own and never adds two. An amount in a code with no known minor unit can't be read.
      if (isObject(it.cost) && typeof it.cost.currency === 'string' && /^[A-Z]{3}$/.test(it.cost.currency) && currencyDigits(it.cost.currency) === undefined) {
        next.cost = null
        counts.costsRemoved++
      }
      kept.push(next)
    }
    if (kept.length > itemsMax) {
      counts.overflow = kept.length - itemsMax
      const ordered = [...kept.filter(isRed), ...kept.filter(it => !isRed(it))]
      items = ordered.slice(0, itemsMax)
      // A kept item's key is a kind or fails the parse below, so only kinds are carried into `more`.
      cutKinds = ordered.slice(itemsMax).flatMap(it => (isObject(it) && typeof it.key === 'string' && isKind(it.key) ? [it.key] : []))
    } else items = kept
  }
  const taken = new Set<unknown>([...(Array.isArray(items) ? items.map(it => (isObject(it) ? it.key : undefined)) : []), ...cutKinds])
  const more = [...cutKinds, ...normaliseMore(raw.more, taken, counts)]
  const parsed = MorningCheckResultSchema.safeParse({ ...raw, items, leads: normaliseLeads(raw.leads, counts), more, ignored: normaliseIgnored(raw.ignored, counts) })
  if (!parsed.success) return { invalid: true }
  // A Shopify unit named either way is one gap, stored by its bare area.
  return { ok: { result: { ...fitCap(parsed.data, counts), gaps: [...new Set(parsed.data.gaps.map(g => gapOf(unitOf(g)!)))], more, ignored: parsed.data.ignored ?? [] }, counts } }
}
