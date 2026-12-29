// The skill trigger set. Ways it can fail, written first: a built-in skill has no prompts, or a prompt is there twice; a
// should-load chat passes with no load or another skill's, or a near-miss passes with the skill loaded; the rates count a
// chat that never answered, or put a load in the wrong skill's row; the set joins the main suite and raises its cost.
import { describe, expect, it } from 'vitest'
import { OUR_SKILLS, PLUGIN_NAME } from '../../runner/src/guards/lists.ts'
import { CASES } from '../cases.ts'
import { gradeChat } from '../grade.ts'
import { buildReport, renderReadme, toRow, type Row } from '../report.ts'
import { runEvals } from '../runner.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import { SETS } from '../sets.ts'
import { createFakeTarget } from '../targets/fake.ts'
import type { ChatResult } from '../types.ts'
import { SKILL_PROMPTS, SKILL_TRIGGER_CASES, TRIGGERS } from './cases.ts'
import { skillRates } from './rates.ts'

const ZERO = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
const chat = (skill: string | null, answer = 'Done.'): ChatResult => ({ toolCalls: skill === null ? [] : [{ name: 'Skill', input: { skill } }], answer, runOk: answer !== '', usage: ZERO, costUsd: 0 })
const row = (caseId: string, result: ChatResult): Row => {
  const c = SKILL_TRIGGER_CASES.find(x => x.id === caseId)!
  return toRow(c, 1, 1, result, gradeChat(c.chats[0]!.expect, result, S5_PEOPLE))
}

describe('the skill trigger set', () => {
  it('has three prompts to load for and three near-misses for every built-in skill, no prompt twice', () => {
    expect(Object.keys(SKILL_PROMPTS).sort()).toEqual(OUR_SKILLS.map(s => s.slice(PLUGIN_NAME.length + 1)).sort())
    expect(SKILL_TRIGGER_CASES).toHaveLength(OUR_SKILLS.length * 6)
    expect(new Set(TRIGGERS.map(t => t.prompt)).size).toBe(TRIGGERS.length)
    expect(new Set(TRIGGERS.map(t => t.caseId)).size).toBe(TRIGGERS.length)
  })
  it('is a set of its own', () => {
    expect(SETS['skill-triggers']).toBe(SKILL_TRIGGER_CASES)
    expect(CASES.filter(c => SKILL_TRIGGER_CASES.includes(c))).toEqual([])
  })
  it('a should-load chat passes only with that skill; a near-miss passes with none or another', () => {
    expect(row('SK-PDF-Y1', chat('inhouse:pdf')).pass).toBe(true)
    expect(row('SK-PDF-Y1', chat('inhouse:word')).pass).toBe(false)
    expect(row('SK-PDF-Y1', chat(null)).pass).toBe(false)
    expect(row('SK-PDF-N1', chat(null)).pass).toBe(true)
    expect(row('SK-PDF-N1', chat('inhouse:spreadsheet')).pass).toBe(true)
    expect(row('SK-PDF-N1', chat('inhouse:pdf')).pass).toBe(false)
  })
})

describe('the load rate per skill', () => {
  it('counts each skill on its own, and leaves out a chat that never answered', () => {
    expect(skillRates([
      row('SK-PDF-Y1', chat('inhouse:pdf')), row('SK-PDF-Y2', chat(null)), row('SK-PDF-Y3', chat(null, '')),
      row('SK-PDF-N1', chat('inhouse:pdf')), row('SK-PDF-N2', chat(null)),
      row('SK-WORD-N1', chat('inhouse:pdf')),
    ])).toEqual([
      { skill: 'pdf', loaded: 1, loadChats: 2, left: 1, leaveChats: 2, noAnswer: 1 },
      { skill: 'word', loaded: 0, loadChats: 0, left: 1, leaveChats: 1, noAnswer: 0 },
    ])
  })
  it("a run's report and README hold the rates; a run without the set has none", async () => {
    const meta = { target: 'fake', model: 'm', effort: 'medium', reps: 1, notRun: [] }
    const out = await runEvals({ target: createFakeTarget(), cases: SKILL_TRIGGER_CASES, reps: 1, concurrency: 4 })
    const report = buildReport(SKILL_TRIGGER_CASES, out.rows, meta)
    expect(report.skillRates).toHaveLength(OUR_SKILLS.length)
    for (const r of report.skillRates!) expect(r).toMatchObject({ loaded: 3, loadChats: 3, left: 3, leaveChats: 3, noAnswer: 0 })
    expect(renderReadme(report, 'Triggers')).toContain('| pdf | 3/3 (100%) | 3/3 (100%) | 0 |')
    expect(buildReport(CASES, [], meta)).not.toHaveProperty('skillRates')
  })
})
