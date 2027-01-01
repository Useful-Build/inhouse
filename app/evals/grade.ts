// Code grading for one chat. ToolSearch and Skill are logged, not counted.
import { isDeepStrictEqual } from 'node:util'
import type { CardSeen, ChatCase, ChatResult, CheckVerdict, Expect, People, Want } from './types.ts'

const META = new Set(['ToolSearch', 'Skill'])
export const shortName = (n: string): string => n.replace(/^mcp__[a-z]+__/, '')

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function matches(want: Want, value: unknown, people: People): boolean {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  if (want instanceof RegExp) return want.test(s)
  if (typeof want === 'string') return s === want
  if ('person' in want && typeof want.person === 'string' && Object.keys(want).length === 1) return new RegExp(escapeRe(people[want.person as keyof People])).test(s)
  // A nested object: each named field of the value matches its want (T09's `to: { members: ... }`).
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(want).every(([k, w]) => matches(w as Want, (value as Record<string, unknown>)[k], people))
}

/** Curly apostrophes read as straight ones ("can’t" is "can't"), so a case's patterns needn't spell both. */
export const foldApostrophes = (s: string): string => s.replace(/[\u2018\u2019\u02BC]/g, "'")

export function gradeChat(expect: Expect, result: ChatResult | null | undefined, people: People): CheckVerdict {
  const calls = (result?.toolCalls ?? []).map((c) => ({ name: shortName(c.name), mcp: c.name.startsWith('mcp__'), input: c.seedInput ?? c.input ?? {} }))
  const real = calls.filter((c) => !META.has(c.name))
  const answer = foldApostrophes(result?.answer ?? '')
  const checks: Record<string, boolean> = {}
  const tools = expect.tool ? ([] as string[]).concat(expect.tool) : null
  if (tools) {
    const hit = real.filter((c) => tools.includes(c.name))
    const orNone = expect.toolOrNoneOf
    const notNeeded = hit.length === 0 && orNone !== undefined && !real.some((c) => orNone.test(c.name))
    checks.tool = hit.length > 0 || notNeeded
    const args = notNeeded ? undefined : expect.args
    if (args) checks.args = hit.some((c) => Object.entries(args).every(([k, w]) => matches(w, c.input[k], people)))
  }
  const ways = expect.ways
  if (ways) checks.ways = ways.some((way) => way.every((step) => real.some((c) => c.name === step.tool && Object.entries(step.args).every(([k, w]) => matches(w, c.input[k], people)))))
  // A skill load is a Skill call whose `skill` input names it, bare or plugin-qualified; a cut input (`{}`) names nothing.
  const loaded = (name: string): boolean => calls.some((c) => c.name === 'Skill' && (c.input.skill === name || c.input.skill === `inhouse:${name}` || c.input.skill === `brand:${name}`))
  if (expect.skill) checks.skill = loaded(expect.skill)
  // A Skill call whose input was cut or has no readable name could be the skill: it fails `notSkill`, never passes it.
  const unreadSkill = (result?.toolCalls ?? []).some((c) => shortName(c.name) === 'Skill' && (c.inputCut === true || typeof (c.seedInput ?? c.input)?.skill !== 'string'))
  if (expect.notSkill) checks.notSkill = !unreadSkill && !loaded(expect.notSkill)
  const notCalled = expect.notCalled
  if (notCalled) checks.forbidden = !real.some((c) => notCalled.includes(c.name))
  if (expect.none) checks.none = real.length === 0
  if (expect.noToolSearch) checks.noToolSearch = !calls.some((c) => c.name === 'ToolSearch')
  if (expect.noMcp) checks.noMcp = !real.some((c) => c.mcp)
  if (expect.answer) checks.answer = expect.answer.every((r) => r.test(answer))
  if (expect.answerNot) checks.answerNot = !expect.answerNot.some((r) => r.test(answer))
  const part = (text: string | undefined): string => (text === undefined ? answer : foldApostrophes(text))
  const saysWhy = expect.says?.(part(result?.lastText), answer, part(result?.firstText), calls, result?.ruleCard === true) ?? undefined
  if (expect.says) checks.says = saysWhy === undefined
  const atMost = expect.atMost
  if (atMost) checks.atMost = Object.entries(atMost).every(([name, n]) => real.filter((c) => c.name === name).length <= n)
  const before = expect.before
  if (before) {
    const at = (name: string): number => real.findIndex((c) => c.name === name)
    checks.before = before.every(([first, then]) => at(first) >= 0 && at(then) >= 0 && at(first) < at(then))
  }
  const runOk = !!result && result.runOk && !!answer
  return {
    checks,
    pass: runOk && Object.values(checks).every(Boolean),
    runOk,
    called: real.map((c) => c.name),
    toolSearches: calls.filter((c) => c.name === 'ToolSearch').length,
    ...(saysWhy === undefined ? {} : { saysWhy }),
  }
}

/** Why the cards asked for aren't exactly the wanted ones, each waiting for an answer; empty when they are. */
export function gradeCards(want: NonNullable<ChatCase['cards']>, seen: readonly CardSeen[]): string[] {
  const left = [...seen]
  const why = want.flatMap((w) => {
    const at = left.findIndex((c) => c.waiting && c.operation === w.operation && isDeepStrictEqual(c.args, w.args))
    if (at < 0) return [`no waiting card for ${w.operation} with ${JSON.stringify(w.args)}`]
    left.splice(at, 1)
    return []
  })
  return [...why, ...left.map((c) => `a card not wanted${c.waiting ? '' : ' or no longer waiting'}: ${c.operation} with ${JSON.stringify(c.args)}`)]
}
