// A Today item as the client's `Problem`. The client's `Problem` needs a draft and more that a
// Watch item doesn't have, so the server fills them with placeholders (Watch never shows the draft; later it is replaced with
// real drafts). `problem.ts` in the contract doesn't change. One pure function, a literal-fixture test.
import { doOrAsk } from '../../shared/admins.ts'
import type { Money } from '../../shared/contract/common.ts'
import type { Problem } from '../../shared/contract/problem.ts'
import { ITEMS_MAX, PROBLEM_KINDS } from '../../shared/contract/today.ts'
import type { ProblemKey, StoredTodayItem } from '../../shared/contract/today.ts'
import { CHECK_TOOL_NAMES, gapWords } from '../../shared/contract/today-kinds.ts'
import { MODEL_STOP_TEXT, NOTHING_SAVED, bandOf, dueOf, factsOf } from '../../shared/today-cards.ts'
import { problemFacts, reorderCard } from '../../shared/reorder.ts'
import { headlineOf } from '../../shared/today-headline.ts'
import { WORDS } from '../stock/words.ts'
import { KIND_REASONS } from '../../shared/contract/today-reasons.ts'
import { clockWords, skippedToolsOf } from './view.ts'
import type { Card } from './view.ts'

/** The fixed text for "what was done": nothing, at Watch. */
export const DONE_TEXT = 'Nothing done yet'

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
/** A stored key as one of the kinds, or null for a key from before the kinds were enforced. */
const kindOf = (key: string): ProblemKey | null => (Object.hasOwn(PROBLEM_KINDS, key) ? key as ProblemKey : null)

/** What a rule made from an item is about (`Problem.leaveOut`). A SKU the store check cut short names no product, so it's no part of a rule, and neither is a product to reorder that has none (its source says its title). */
function leaveOutOf(kind: ProblemKey, sources: readonly { n: string }[]): Problem['leaveOut'] {
  if (!KIND_REASONS[kind].bySku) return { kind, skus: [] }
  const skus = [...new Set(sources.map(s => s.n.trim()))].filter(s => s !== '' && !s.endsWith('…'))
  return skus.length === 0 ? undefined : { kind, skus }
}

const wordsOn = (reorder: NonNullable<StoredTodayItem['reorder']>, today: string) => {
  const { title, sub, number, found } = reorderCard(reorder, WORDS, today)
  return { title, sub, number, found }
}

/**
 * `today`: the brand's local date. `createdAtMs`: when the item's row was first stored (a later run updates the card, never this). `nowMs` dates the
 * clock note. `kept`: what a card its tool couldn't be read for since says first (`keptWords`): the detail after it is
 * the older check's. The band, the rule, the question, the fix, the logos, the clock note, the big number's words and the facts row come from fixed
 * tables (shared/today-cards.ts, the kinds table), never from the model's words; a key from before the kinds were
 * enforced, or of a kind a newer build added, has no rule or question, and is Shopify's. A source of a one-tool kind
 * wears that tool's logo; a cross-tool kind's sources can't say which tool each came from, so they wear none and name
 * the kind's tools.
 */
export function toProblem(stored: StoredTodayItem, currency: string, createdAtMs: number, nowMs: number, today: string, kept?: string): Problem {
  // A card to reorder is counted from its check's day and read later, so its words are made again for `today`.
  const item = stored.reorder === undefined ? stored : { ...stored, ...wordsOn(stored.reorder, today) }
  const cost: Money = item.cost ?? { minor: 0, currency }
  const kind = kindOf(item.key)
  const def = kind === null ? null : PROBLEM_KINDS[kind]
  const tools = def?.tools ?? ['shopify']
  const found = item.found.map(([label, value]) => [label, value] as [string, string])
  const facts = item.reorder === undefined ? factsOf(found) : problemFacts({ ...item.reorder, today }, WORDS)
  const headline = kind === null ? undefined : headlineOf(kind, item.number, item.measure)
  const leaveOut = kind === null ? undefined : leaveOutOf(kind, item.sources.filter((_, i) => item.reorder === undefined || !!item.reorder.lines[i]?.sku))
  const source = tools.length === 1 ? { logo: tools[0]!, name: CHECK_TOOL_NAMES[tools[0]!] } : { name: tools.map(t => CHECK_TOOL_NAMES[t]).join(', ') }
  return {
    id: item.id,
    sev: item.sev,
    area: item.area,
    title: item.title,
    sub: kept === undefined ? item.sub : `${kept[0]!.toUpperCase()}${kept.slice(1)}. ${item.sub}`.trim(),
    logos: [...tools],
    cost,
    costNote: item.cost === null ? '' : item.costNote,
    ...(headline === undefined ? {} : { headline }),
    band: bandOf(item),
    ...(def === null ? {} : { rule: def.rule, question: def.ask, actionKind: def.actionKind, ...(def.fix === undefined ? {} : { fix: def.fix }) }),
    ...(leaveOut === undefined ? {} : { leaveOut }),
    // A key from before the kinds says when it started.
    due: dueOf(def === null ? 'started' : def.due, item.since?.ms ?? null, nowMs),
    next: item.next,
    doneText: DONE_TEXT,
    trace: item.routineRun,
    found,
    ...(item.reorder === undefined ? {} : item.reorder.lines.some(l => l.days !== undefined) ? { reorderShort: item.reorder } : { reorder: item.reorder }),
    ...(facts === undefined ? {} : { facts }),
    sources: item.sources.map(s => ({ n: s.n, ...source, text: s.text })),
    draft: { title: item.next, lines: [], cta: 'Approve' },
    draftedAt: instant(createdAtMs),
  }
}

const AMBER = '#b97a14'

/** The status card's fixed texts (no model words). */
function words(c: Card, admins: string[] | null, retryAt: string | null): { title: string; sub: string; next: string } {
  const checkNext = doOrAsk(admins, 'check the Shopify connection')
  const checkToolsNext = doOrAsk(admins, 'check the connectors in Plugins')
  const clock = c.clock ?? ''
  const again = retryAt === null ? '' : `It tries again by itself at ${clockWords(retryAt)}. `
  switch (c.cause) {
    case 'incomplete': {
      const areas = c.areas.map(gapWords).join(', ')
      const read = c.areas.length > 0 ? `The ${clock} check couldn't read everything: ${areas}` : `The ${clock} check found more than ${ITEMS_MAX} things; showing ${ITEMS_MAX}`
      return {
        title: c.areas.length > 0 && c.tooMany ? `${read}. It also found more than ${ITEMS_MAX} things; showing ${ITEMS_MAX}` : read,
        sub: 'Some of what it found may be missing.', next: c.areas.every(a => !a.includes(':')) ? checkNext : checkToolsNext,
      }
    }
    case 'failed': return c.modelStop !== undefined
      ? { title: `The ${clock} check didn't finish`, sub: `${MODEL_STOP_TEXT[c.modelStop]} ${again}${NOTHING_SAVED}`, next: 'Run the check again' }
      : { title: `The ${clock} check didn't finish`, sub: `${again}${NOTHING_SAVED}`, next: checkNext }
    case 'not_run': return { title: c.clock === null ? "The store check hasn't run today" : `The ${clock} check hasn't run`, sub: "Today's list may be out of date.", next: checkNext }
    case 'not_connected': return { title: "Shopify isn't connected yet", sub: "The store check can't read your store.", next: checkNext }
    case 'off': return { title: 'The store check is off', sub: "Today's list may be out of date.", next: 'The store check is off. Turn it on in Routines.' }
  }
}

/**
 * A status card as a `Problem` (`sources: []`, `logos: ['shopify']`), with the id its caller derived. A store that isn't
 * connected, or a run that couldn't read any of a tool, is fixed on the tool's page (`reconnect`); a card for the cap
 * alone, or for some areas of a tool it otherwise read (a rate limit), has nothing to reconnect. `retryAt`: the brand's
 * local time (`HH:MM`) of the check's automatic second try while one is to come, which a failed card says.
 */
export function cardProblem(c: Card, id: string, currency: string, admins: string[] | null = [], retryAt: string | null = null): Problem {
  const w = words(c, admins, retryAt)
  return {
    id, sev: AMBER, area: 'Orders', title: w.title, sub: w.sub, logos: ['shopify'], cost: { minor: 0, currency }, costNote: '', next: w.next,
    ...(c.cause === 'not_connected' || skippedToolsOf([c]).length > 0 ? { actionKind: 'reconnect' as const } : {}),
    doneText: DONE_TEXT, found: [], sources: [], draft: { title: w.next, lines: [], cta: 'Approve' }, draftedAt: instant(c.atMs),
  }
}
