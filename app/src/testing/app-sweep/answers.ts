// Answers for the app sweep, made from the same schemas the client reads the server with (src/agent/http/schemas.ts), so a
// new field, state or kind is in the sweep the day it's in the contract. Every place in an answer where the schema leaves
// a choice (a field there or not, which kind, which state, how many) asks `Choose`; choice 0 everywhere is the plain
// answer: one ordinary, full one. The choices are fixed by the place's own name, never drawn, so a run is the same every
// time and a new field moves no other: main green means a red PR broke the page itself.
import { fc } from '@fast-check/vitest'
import type { z } from 'zod'

/** Which of the choices `of` (by name) the place `at` takes; 0 is the plain one. `hides`: another choice takes what's under it off the page. */
export type Choose = (at: string, of: readonly string[], hides: boolean) => number
/** The ordinary answer: nothing missing, no trouble. */
export const plainly: Choose = at => (TROUBLE.has(placeOf(at).name) ? 1 : 0)
/** Places whose first choice is a trouble that takes over the page (the agent or a tool is paused, the limit is reached, the task is Slack's): the plain answer has none. */
export const TROUBLE: ReadonlySet<string> = new Set([
  'pause.paused', 'chatPage.slack there', 'tools.connectionsUnreadable there', 'tools.connection length', 'tools.beingConnected length', 'tools.details.paused', 'usage.capReached',
])

/** How many items a list has when nothing says otherwise: enough to show several kinds side by side. */
const LIST = 4
/** The lists whose items come in more kinds than that: a chat's messages. */
export const LONG: ReadonlyMap<string, number> = new Map([['chatPage.messages length', 24], ['routineRunChat.messages length', 24]])

/** A place's name whichever item it's in, and the last item it's in. */
export const placeOf = (at: string) => ({ name: at.replace(/[[{]\d+[\]}]/g, ''), index: ((i?: string) => (i === undefined ? null : Number(i)))(/\[(\d+)\][^[]*$/.exec(at)?.[1]) })

/** How many sets of varied answers a page opens over. */
const RUNS = 12
/**
 * The choices of those runs, for use in their order. Every place takes its choices in turn, over a list's items and then
 * over the runs, so together they make them all. One that hides what's under it, or brings a trouble, comes up one time in
 * six: the rest show the page.
 */
export function variedRuns(): Choose[] {
  const times = new Map<string, number>()
  return Array.from({ length: RUNS }, () => {
    const made = new Map<string, number>()
    return (at, of, hides) => {
      const known = made.get(at)
      if (known !== undefined) return known
      const { name } = placeOf(at)
      const nth = times.get(name) ?? hash(name)
      times.set(name, nth + 1)
      const plain = plainly(at, of, hides)
      const turn = nth % (hides || TROUBLE.has(name) ? Math.max(6, of.length) : of.length)
      const i = turn < of.length ? (plain + turn) % of.length : plain
      made.set(at, i)
      return i
    }
  })
}

/** A schema's definition, as zod types it for libraries that read schemas (`_zod.def`). */
const defOf = (s: z.core.$ZodType) => (s as z.core.$ZodTypes)._zod.def
type Def = z.core.$ZodTypes['_zod']['def']

interface Rules { min: number; max: number; formats: string[]; patterns: RegExp[]; refined: boolean }
/** The limits and patterns a string, number or list carries, its own format (`z.email()`) included. */
function rulesOf(s: z.core.$ZodType): Rules {
  const r: Rules = { min: -Infinity, max: Infinity, formats: [], patterns: [], refined: false }
  const def = defOf(s)
  const checks = [...('check' in def ? [def as unknown as z.core.$ZodChecks['_zod']['def']] : []), ...(def.checks ?? []).map(c => (c as z.core.$ZodChecks)._zod.def)]
  for (const c of checks) {
    // Each check has some of these, by what it is.
    const { minimum, maximum, length, format, pattern } = c as Partial<{ minimum: number; maximum: number; length: number; format: string; pattern: RegExp }>
    r.min = Math.max(r.min, minimum ?? length ?? -Infinity)
    r.max = Math.min(r.max, maximum ?? length ?? Infinity)
    if (format !== undefined) r.formats.push(format)
    if (pattern !== undefined) r.patterns.push(pattern)
    if ((c.check as string) === 'custom') r.refined = true
  }
  return r
}

/** The sweep's "now": a Thursday morning. */
export const NOW_MS = Date.UTC(2026, 10, 19, 14)
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** An hour ago, over a year ago, next month. */
const MOMENTS = [NOW_MS - HOUR, NOW_MS - 400 * DAY, NOW_MS + 30 * DAY].map(ms => ({ iso: new Date(ms).toISOString(), ms }))
const PROSE = [
  { text: 'Paused the Kestrel bottle at {at:time}.', times: { at: MOMENTS[0]! } },
  { text: 'It moves on {at:weekday}.', times: { at: MOMENTS[2]! } },
  { text: 'Nothing to do.', times: { at: MOMENTS[0]! } },
]
const hasFields = (def: Def, fields: string) => def.type === 'object' && Object.keys(def.shape).sort().join() === fields

const WORDS = ['Kestrel bottle', 'Harbour tote', 'Sunday list', 'Pine candle', 'Olive apron', 'Copper mug', 'Linen throw', 'Juniper soap']

/** A steady number for a place's name, so an answer is the same on every run and two rows never share an id. */
function hash(text: string): number {
  let h = 2166136261
  for (const c of text) h = Math.imul(h ^ c.codePointAt(0)!, 16777619) >>> 0
  return (h ^ (h >>> 15)) >>> 0
}
const parses = (s: z.core.$ZodType, v: unknown) => (s as z.ZodType).safeParse(v).success
const cannot = (what: string, at: string) => new Error(`The app sweep can't make ${what} for ${at}: teach src/testing/app-sweep/answers.ts.`)

const strings = new WeakMap<z.core.$ZodType, Map<string, string>>()
/** A string the schema takes: ordinary words, or made from its pattern. The same place always gets the same one. */
function string(s: z.core.$ZodType, at: string): string {
  const kept = strings.get(s) ?? new Map<string, string>()
  strings.set(s, kept)
  const known = kept.get(at)
  if (known !== undefined) return known
  const { max, formats, patterns } = rulesOf(s)
  const { name, index } = placeOf(at)
  // Its number is long, so two places never share a name by accident.
  const word = `${WORDS[(hash(name) + (index ?? 0)) % WORDS.length]!} ${hash(at) % 90_000 + 10_000}`
  const ordinary = formats.includes('datetime') ? [MOMENTS[0]!.iso] : formats.includes('date') ? ['2026-11-18']
    : formats.includes('email') ? [`${word.split(' ')[0]!.toLowerCase()}${hash(at) % 90 + 10}@example.test`]
    : formats.includes('url') ? ['https://tools.example.test/mcp']
    : [word, word.slice(0, Math.min(word.length, max)), '']
  // A pattern beside another rule: some of its strings fit. None of 100 doing so is a rule to teach, never an endless search.
  const made = ordinary.find(v => parses(s, v))
    ?? (patterns[0] && fc.sample(fc.stringMatching(patterns[0]), { numRuns: 100, seed: hash(at) }).find(v => parses(s, v)))
  if (made === undefined) throw cannot(`a string${patterns[0] ? ` like ${patterns[0].source}` : ''}`, at)
  kept.set(at, made)
  return made
}

const pickOf = <T,>(choose: Choose, at: string, of: readonly T[], hides = false, names = of.map(String)): T => (of.length === 1 ? of[0]! : of[choose(at, names, hides)]!)
/** A union's kinds, those of a union inside it among them. */
const kindsOf = (options: readonly z.core.$ZodType[]): z.core.$ZodType[] => options.flatMap(o => { const d = defOf(o); return d.type === 'union' ? kindsOf(d.options) : [o] })
/** What tells one kind of a union from the others: its `type`, `kind` or `role`, else where it stands. */
const kindOf = (s: z.core.$ZodType, i: number): string => {
  const d = defOf(s)
  const told = d.type === 'object' ? Object.values(d.shape).map(v => defOf(v)).find(v => v.type === 'literal') : undefined
  return told?.type === 'literal' ? told.values.join('/') : d.type === 'literal' ? d.values.join('/') : `${d.type} ${i}`
}

/** An answer `s` allows, by `choose`. `at` is where it sits, the name its choices go by. */
export function answer(s: z.core.$ZodType, at: string, choose: Choose): unknown {
  const made = unruled(s, at, choose)
  if (!rulesOf(s).refined || defOf(s).type === 'string' || parses(s, made)) return made
  // A rule across fields that this one breaks: the nearest that keeps it.
  for (let run = 0; run < 50; run++) { const other = unruled(s, at, (place, of, hides) => { const h = hash(`${place} ${run}`); return hides && h % 6 !== 0 ? 0 : (h >>> 8) % of.length }); if (parses(s, other)) return other }
  throw cannot('a value its own rule takes', at)
}

function unruled(s: z.core.$ZodType, at: string, choose: Choose): unknown {
  const d = defOf(s)
  // The contract's moment, whose two fields must agree, and its sentence with times in it, whose text names them.
  if (hasFields(d, 'iso,ms')) return pickOf(choose, at, MOMENTS, false, ['an hour ago', 'over a year ago', 'next month'])
  if (hasFields(d, 'text,times')) return pickOf(choose, at, PROSE, false, PROSE.map(p => p.text))
  switch (d.type) {
    case 'object': return Object.fromEntries(Object.entries(d.shape).flatMap(([k, v]) => {
      const made = defOf(v).type === 'never' ? undefined : answer(v, `${at}.${k}`, choose)
      return made === undefined ? [] : [[k, made]]
    }))
    case 'array': {
      const { min, max } = rulesOf(s)
      const place = `${at} length`
      const full = Math.max(min, Math.min(LONG.get(place) ?? LIST, max))
      const n = pickOf(choose, place, [full, 0, 1].filter(x => x === full || (x >= min && x < full)), true)
      return Array.from({ length: n }, (_, i) => answer(d.element, `${at}[${i}]`, choose))
    }
    case 'record': {
      const key = defOf(d.keyType)
      // zod wants every key an enum names; else as many as a list, or none.
      const keys = key.type === 'enum' ? Object.values(key.entries).map(String)
        : pickOf(choose, `${at} length`, [LIST, 0], true) === 0 ? [] : Array.from({ length: LIST }, (_, i) => String(answer(d.keyType, `${at}{${i}}`, choose)))
      return Object.fromEntries(keys.map((k, i) => [k, answer(d.valueType, `${at}[${i}]`, choose)]))
    }
    case 'tuple': return d.items.map((x, i) => answer(x, `${at}.${i}`, choose))
    case 'intersection': return { ...answer(d.left, at, choose) as object, ...answer(d.right, at, choose) as object }
    case 'union': {
      const kinds = kindsOf(d.options).map((option, i) => ({ option, name: kindOf(option, i) }))
      const { option, name } = pickOf(choose, `${at} kind`, kinds, false, kinds.map(k => k.name))
      return answer(option, `${at}:${name}`, choose)
    }
    case 'optional': return pickOf(choose, `${at} there`, [true, false], true) ? answer(d.innerType, at, choose) : undefined
    case 'nullable': return pickOf(choose, `${at} null`, [true, false], true) ? answer(d.innerType, at, choose) : null
    case 'default': case 'prefault': case 'catch': case 'readonly': case 'nonoptional': return answer(d.innerType, at, choose)
    case 'pipe': return answer(d.in, at, choose)
    case 'enum': return pickOf(choose, at, Object.values(d.entries))
    case 'literal': return pickOf(choose, at, d.values)
    case 'boolean': return pickOf(choose, at, [true, false])
    case 'string': return string(s, at)
    case 'number': {
      const fits = [12, 0, 1, 2, 5, 100].filter(v => parses(s, v)).slice(0, 3)
      if (fits.length === 0) throw cannot('a number', at)
      return pickOf(choose, at, fits)
    }
    case 'unknown': case 'any': return 'Kestrel'
    case 'null': return null
    case 'undefined': case 'void': return undefined
    default: throw cannot(`a ${d.type}`, at)
  }
}
