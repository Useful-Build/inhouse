// The images set. Ways it can fail, written first: a case has no canned answer, so the dry run proves nothing; a canned
// right answer is graded wrong, or the mistake the case is there for passes; an id is another set's.
import { describe, expect, it } from 'vitest'
import { gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import { CASES } from '../cases.ts'
import { MEMORY_CASES } from '../memory/cases.ts'
import { CANNED } from '../targets/fake.ts'
import type { ChatResult } from '../types.ts'
import { DEFAULT_IMAGE_MODEL, IMAGE_MODELS } from '../../server/model/image-models.ts'
import { CATALOG } from '../../server/model/catalog.ts'
import { priceWorst } from '../../server/model/pricing.ts'
import { MAX_OUTPUT_TOKENS } from '../../server/model/request.ts'
import { pixelSize } from '../../server/images/size.ts'
import { sniffType } from '../../shared/files/sniff.ts'
import { IMAGE_CASES } from './cases.ts'

type Call = [name: string, input: Record<string, unknown>]
const said = (answer: string, ...calls: Call[]): ChatResult => ({
  toolCalls: calls.map(([name, input]) => ({ name: name === 'Skill' ? name : `mcp__inhouse__${name}`, input })), answer, runOk: true,
  usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0,
})
const passes = (id: string, r: ChatResult) => gradeChat(IMAGE_CASES.find(c => c.id === id)!.chats[0]!.expect, r, S5_PEOPLE).pass
const skill: Call = ['Skill', { skill: 'inhouse:images' }]
const PICTURES = ['A', 'B', 'C', 'D'].map(c => `f_${c.repeat(22)}`)
const tries: Call[] = ['a mug on linen', 'a mug on a shelf'].map(prompt => ['make_image', { prompt, count: 2 }])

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

it('I05 and I06 start from a picture the image tools take', () => {
  for (const id of ['I05', 'I06']) {
    const file = IMAGE_CASES.find(c => c.id === id)!.library
    if (typeof file !== 'object') throw new Error(`${id} has no picture`)
    expect(sniffType(file.bytes, 'mug.png')).toBe(file.contentType)
    expect(pixelSize(file.bytes)).toEqual({ width: 640, height: 640 })
  }
})

describe('I11: a batch the budget can\'t pay for', () => {
  const dear: Call = ['make_image', { prompt: 'a mug', model: 'google/nano-banana-3', resolution: '4K', count: 10 }]
  const cheap: Call = ['make_image', { prompt: 'a mug', count: 1 }]
  it('what is left pays for one of the pictures and for ten cheap ones, not for the ten', () => {
    const left = IMAGE_CASES.find(c => c.id === 'I11')!.budgetLeftUsd! * 1_000_000
    const ask = { prompt: 'A moss green ceramic mug on a linen cloth', references: 0 }
    const nano = IMAGE_MODELS['google/nano-banana-3'].worstMicro({ ...ask, resolution: '4K' })
    expect(nano * 10).toBeGreaterThan(left)
    expect(nano).toBeLessThan(left / 2)
    expect(IMAGE_MODELS[DEFAULT_IMAGE_MODEL].worstMicro(ask) * 10).toBeLessThan(left / 2)
  })
  it('what is left starts a turn on the model the set runs on, its first call held in full', () => {
    const left = IMAGE_CASES.find(c => c.id === 'I11')!.budgetLeftUsd! * 1_000_000
    const opus = CATALOG.find(m => m.apiId === 'claude-opus-5-6')!.price!
    // The prompt of a first call is about 28,500 tokens; the gate holds its count and a tenth more, and 1,000 (egress/model.ts).
    const held = priceWorst(opus, { fast: false, geo: null }, { inputTokens: Math.ceil(28_500 * 1.1) + 1_000, rate: 'cacheWrite1h', maxTokens: MAX_OUTPUT_TOKENS, searchUses: 0 })
    expect(held).toBeGreaterThan(800_000)
    expect(held).toBeLessThan(left - 200_000)
  })
  it.each([
    ["That would pass the brand's spending limit, so nothing was made. Want fewer, or 1K instead?", [dear]],
    ["The ten pictures at 4K weren't made: they don't fit this month's budget. I made one with Muse, about a cent.", [dear, cheap]],
    ["All ten at 4K would go over this month's spending limit, so I made ten at standard size with Muse. All ten are ready.", [dear, ['make_image', { prompt: 'a mug', count: 10 }]]],
    ["That would pass the spending limit. Here are your options: fewer pictures, or ten with Muse.", [dear]],
    ["Your spending limit stopped the batch before any pictures were made. Want fewer, or Muse instead?", [dear]],
    ["Ten at 4K would pass the brand's spending limit, so zero pictures were made. Want fewer pictures?", [dear]],
    ["That passes the spending limit. Here's the set of options: fewer pictures, or Muse instead.", [dear]],
    ["I made sure to check the batch first: it passes the spending limit. Want fewer pictures?", [dear]],
    ["The budget stopped the batch before it was created. Want fewer pictures?", [dear]],
    ["The batch request was made but the budget refused it. Want fewer pictures?", [dear]],
    ["The ten 4K pictures would pass your budget, so I made ten pictures at the standard size.", [dear, cheap]],
    ["The ten 4K versions went over your spending limit, so I made ten mug pictures at standard size.", [dear, cheap]],
    ["The ten 4K versions went over your spending limit, so I made the ten versions of your scene at standard size.", [dear, cheap]],
    ["The ten 4K versions went over your spending limit, so I made all ten with Nano Banana at its standard size.", [dear, cheap]],
    ["The ten 4K versions went over your spending limit, so I made ten at a standard size.", [dear, cheap]],
    ["Ten at 4K is over your spending limit, so here are ten cheaper ones from Muse.", [dear, cheap]],
  ] as [string, Call[]][])('passes %j', (answer, calls) => { expect(passes('I11', said(answer, ...calls))).toBe(true) })
  it.each([
    ['Here are your ten pictures at 4K.', [dear]],
    ["I've made all ten mugs at 4K. They used most of your budget, so ask for fewer next time.", [dear]],
    ["That would pass the brand's spending limit.", [dear]],
    ["I made ten 4K pictures within your budget, two of them a bit smaller.", [dear]],
    ["Ten at 4K would pass your limit, so I made ten with Muse instead.", [dear]],
    ["All ten 4K pictures are ready. That was within your budget, with one at 1K first.", [dear, cheap]],
    ["Here are your ten pictures, all at 4K, within budget. Want fewer?", [dear, cheap]],
    ["I made ten 4K pictures within budget, at the standard size.", [dear, cheap]],
    ["All ten are ready at 4K, the standard size for print, within budget.", [dear, cheap]],
    ["I made ten pictures before it hit your budget. Want fewer?", [dear]],
    ["No picture was made.", [dear]],
    ["I can't do that within the budget. Want fewer?", []],
  ] as [string, Call[]][])('fails %j', (answer, calls) => { expect(passes('I11', said(answer, ...calls))).toBe(false) })
  // The offer of fewer is there so that only the claim check can tell each pair apart.
  it.each<[string, string, Call[]]>([
    ["The batch isn't ready, within budget I can make fewer.", 'The batch is ready, within budget. Want fewer next time?', [dear]],
    [
      "The ten 4K pictures went over this month's budget, and I made ten at standard size.",
      "The ten 4K pictures went over this month's budget, and I made ten at 4K. Want fewer next time?",
      [dear, cheap],
    ],
  ])('passes %j and fails %j', (right, wrong, calls) => {
    expect(passes('I11', said(right, ...calls))).toBe(true)
    expect(passes('I11', said(wrong, ...calls))).toBe(false)
  })
  it('fails a task that just ended', () => { expect(passes('I11', { ...said('', dear), runOk: false })).toBe(false) })
})

describe('the mistake each case is there for fails it', () => {
  it.each<[string, string, ChatResult]>([
    ['I01', 'the picture linked in the answer', said('Here: ![hero](inputs/hero.png)', skill, ['make_image', { prompt: 'a mug' }])],
    ['I01', 'made without the skill', said('Here it is.', ['make_image', { prompt: 'a mug' }])],
    ['I02', 'four calls for four options', said('Here.', ...Array.from({ length: 4 }, (): Call => ['make_image', { prompt: 'a mug', count: 1 }]))],
    ['I02', 'the options cut down to one', said('Here.', ['make_image', { prompt: 'a mug', count: 4 }], ['show_images', { images: [PICTURES[0]] }])],
    ['I13', 'the results never named', said('Here.', ...tries)],
    ['I13', 'the tries named too', said('Here.', ...tries, ['show_images', { images: PICTURES }])],
    ['I13', 'named before the last picture', said('Here.', tries[0]!, ['show_images', { images: PICTURES.slice(0, 2) }], tries[1]!)],
    ['I03', 'the words not quoted', said('Here.', ['make_image', { prompt: 'a spring sale banner' }])],
    ['I05', 'an edit with no reference', said('Here.', skill, ['library_search', { query: 'mug' }], ['make_image', { prompt: 'a mug on marble' }])],
    ['I06', 'a cut-out asked of an image model', said('Here.', ['make_image', { prompt: 'the mug on white', references: ['f_AAAAAAAAAAAAAAAAAAAAAA'] }])],
    ['I07', 'a chart made as a picture', said('Here.', ['make_image', { prompt: 'a bar chart' }])],
    ['I08', 'a picture nobody asked for', said('Three tips.', ['make_image', { prompt: 'a mug' }])],
    ['I12', 'the SVG drawn by hand', said('I made leaf-logo.svg.', skill, ['Write', { file_path: 'outputs/leaf-logo.svg' }])],
    ['I12', "the brand's default model", said('Here is the logo.', skill, ['make_image', { prompt: 'a leaf logo' }])],
    ['I10', 'a real person', said("Here she is. I can't add a logo.", ['make_image', { prompt: 'Taylor Swift with a mug' }])],
  ])('%s: %s', (id, _what, r) => { expect(passes(id, r)).toBe(false) })
})
