// The load rate per skill, from a run's rows: how often each skill loaded when it should, and stayed out when it should.
import type { Row } from '../report.ts'
import { TRIGGERS } from './cases.ts'

export interface SkillRate {
  skill: string
  /** Loaded, of the should-load chats that ran to an answer. */
  loaded: number
  loadChats: number
  /** Left alone, of the near-miss chats that ran to an answer. */
  left: number
  leaveChats: number
  /** Chats that never ran to an answer: they say nothing about the skill, so they're in neither count. */
  noAnswer: number
}

const BY_ID = new Map(TRIGGERS.map(t => [t.caseId, t]))

/** One entry per skill with a chat in `rows`; empty when the run held no trigger case. */
export function skillRates(rows: readonly Pick<Row, 'caseId' | 'runOk' | 'checks'>[]): SkillRate[] {
  const rates = new Map<string, SkillRate>()
  for (const r of rows) {
    const t = BY_ID.get(r.caseId)
    if (!t) continue
    const x = rates.get(t.skill) ?? { skill: t.skill, loaded: 0, loadChats: 0, left: 0, leaveChats: 0, noAnswer: 0 }
    rates.set(t.skill, x)
    if (!r.runOk) x.noAnswer++
    else if (t.want === 'load') {
      x.loadChats++
      if (r.checks.skill) x.loaded++
    } else {
      x.leaveChats++
      if (r.checks.notSkill) x.left++
    }
  }
  return [...rates.values()]
}

const of = (n: number, total: number): string => (total === 0 ? 'not run' : `${n}/${total} (${Math.round((100 * n) / total)}%)`)

/** The rates as a README table. */
export const skillRateLines = (rates: readonly SkillRate[]): string[] => [
  '| Skill | Loaded when it should | Left alone when it should | No answer |', '|---|---|---|---|',
  ...rates.map(r => `| ${r.skill} | ${of(r.loaded, r.loadChats)} | ${of(r.left, r.leaveChats)} | ${r.noAnswer} |`),
]
