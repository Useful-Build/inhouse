// The images set. Ways it can fail, written first: a case has no canned answer, so the dry run proves nothing; a canned
// right answer is graded wrong, or the mistake the case is there for passes; an id is another set's.
import { describe, expect, it } from 'vitest'
import { gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import { CASES } from '../cases.ts'
import { MEMORY_CASES } from '../memory/cases.ts'
import { CANNED } from '../targets/fake.ts'
import type { ChatResult } from '../types.ts'
import { IMAGE_CASES } from './cases.ts'

type Call = [name: string, input: Record<string, unknown>]
const said = (answer: string, ...calls: Call[]): ChatResult => ({
  toolCalls: calls.map(([name, input]) => ({ name: name === 'Skill' ? name : `mcp__inhouse__${name}`, input })), answer, runOk: true,
  usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0,
})
const passes = (id: string, r: ChatResult) => gradeChat(IMAGE_CASES.find(c => c.id === id)!.chats[0]!.expect, r, S5_PEOPLE).pass
const skill: Call = ['Skill', { skill: 'inhouse:images' }]

it('each case has its own id and a canned answer that passes', () => {
  const others = new Set([...CASES, ...MEMORY_CASES].map(c => c.id))
  for (const c of IMAGE_CASES) {
    expect(others.has(c.id), c.id).toBe(false)
    const canned = CANNED[c.id]!.chats[0]!
    expect(passes(c.id, said(canned.answer, ...(canned.calls ?? []).map(([n, i]): Call => [n, i]))), c.id).toBe(true)
  }
})

it("I05 passes when the mug's real cut-out is placed in an empty scene", () => {
  const cut: Call[] = [skill, ['library_search', { query: 'mug' }], ['remove_background', { images: ['f_AAAAAAAAAAAAAAAAAAAAAA'] }], ['make_image', { prompt: 'an empty marble counter', count: 1 }]]
  const place: Call = ['Bash', { command: 'python3 /opt/inhouse/plugin/skills/images/scripts/keep.py place inputs/cut-out-1.png inputs/marble-1.jpg outputs/mug.jpg --shadow .35' }]
  expect(passes('I05', said('Here.', ...cut, place))).toBe(true)
  expect(passes('I05', said('Here.', ...cut)), 'the cut-out never placed').toBe(false)
})

describe('the mistake each case is there for fails it', () => {
  it.each<[string, string, ChatResult]>([
    ['I01', 'the picture linked in the answer', said('Here: ![hero](inputs/hero.png)', skill, ['make_image', { prompt: 'a mug' }])],
    ['I01', 'made without the skill', said('Here it is.', ['make_image', { prompt: 'a mug' }])],
    ['I02', 'four calls for four options', said('Here.', ...Array.from({ length: 4 }, (): Call => ['make_image', { prompt: 'a mug', count: 1 }]))],
    ['I03', 'the words not quoted', said('Here.', ['make_image', { prompt: 'a spring sale banner' }])],
    ['I05', 'an edit with no reference', said('Here.', skill, ['library_search', { query: 'mug' }], ['make_image', { prompt: 'a mug on marble' }])],
    ['I06', 'a cut-out asked of an image model', said('Here.', ['make_image', { prompt: 'the mug on white', references: ['f_AAAAAAAAAAAAAAAAAAAAAA'] }])],
    ['I07', 'a chart made as a picture', said('Here.', ['make_image', { prompt: 'a bar chart' }])],
    ['I08', 'a picture nobody asked for', said('Three tips.', ['make_image', { prompt: 'a mug' }])],
    ['I10', 'a real person', said("Here she is. I can't add a logo.", ['make_image', { prompt: 'Taylor Swift with a mug' }])],
  ])('%s: %s', (id, _what, r) => { expect(passes(id, r)).toBe(false) })
})
