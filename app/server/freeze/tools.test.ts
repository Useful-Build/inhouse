// The tool freeze: every `inhouse` tool's description and whether it always loads, and the answer texts that carry
// the agent's rules (who to reach, what to do after an app's error, what a job's or an action's note says), byte for
// byte. Safety words moved out of the system prompt into a description or an answer can't be dropped in a small edit
// unseen: a diff here is a planned prompt change, rewritten by hand with its eval results (Lane 4), as prompts.golden.txt.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { ActionState } from '../../shared/contract/actions.ts'
import { HUB_ERROR_HINTS } from '../egress/hub-error-words.ts'
import { z } from 'zod'
import { INHOUSE_TOOLS } from '../mcp/registry.ts'
import { makeImageInput } from '../mcp/tools/images/index.ts'
import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { TOOL_HANDLERS } from '../mcp/tools/index.ts'
import { CAP_TEXT, JOB_TEXT, MESSAGE_TEXT, NOT_LIVE_TEXT, OFF_TEXT, ROUTINE_TEXT, checkBackResult } from '../mcp/tools/check-back/index.ts'
import { DELETE_TEXTS, NO_LIBRARY_MATCH_TEXT } from '../mcp/tools/library/index.ts'
import { NO_CREATOR_TEXT, NOT_A_ROUTINE_TEXT } from '../mcp/tools/notifications/send.ts'
import { CHECK_TOOLS_TEXTS } from '../mcp/tools/routines/index.ts'
import { DATA_TEXT, FLAGGED_TEXT, HIDDEN_TEXT, NO_MATCH_TEXT, SEVERAL_TEXT } from '../mcp/tools/team/member-find.ts'
import { ACTION_TEXTS } from '../prompt/actions.ts'
import { CHECK_BACK_TEXTS } from '../prompt/check-back.ts'
import { JOB_TEXTS } from '../prompt/job.ts'
import { ROUTINE_PREAMBLE, TEAM_ROUTINE_PREAMBLE } from '../prompt/routines/common.ts'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })

/**
 * The golden's own line break, put after each sentence of a text: one description was one line of up to 3,000
 * characters, so a change of one word showed as the whole description, and two changes to it never merged. With a
 * sentence a line, git merges two changes unless they are to the same sentence or to two next to each other. The mark
 * ends each line a break was put on, so the text reads back exactly (`unbroken`) and every byte is held as before.
 */
const BREAK = '\u21a9'
function broken(text: string): string {
  if (text.includes(BREAK)) throw new Error(`a frozen text holds the golden's own line mark (${BREAK}): it could not be told from a break`)
  return text.replaceAll('. ', `. ${BREAK}\n`)
}
const unbroken = (lines: string): string => lines.replaceAll(`${BREAK}\n`, '')

function renderTools(): string {
  const out: string[] = []
  for (const t of INHOUSE_TOOLS) {
    // The input schema as the model gets it (its field descriptions carry rules too, `to.creator` say).
    // `make_image` is listed with the brand's own choices: here a brand that made none.
    const input = t.name === 'make_image' ? makeImageInput(NO_IMAGE_CHOICES) : TOOL_HANDLERS.get(t.name)?.input
    if (!input) throw new Error(`no handler for ${t.name}`)
    // The schema a key a line (all of it, in the order it's sent), for the same reason as the breaks.
    out.push(`=== ${t.name}${t.alwaysLoad ? ' (always loaded)' : ''} ===`, broken(t.description), JSON.stringify(z.toJSONSchema(input, { io: 'input' }), null, 1), '')
  }
  const texts: [string, string][] = [
    ['member_find: data', DATA_TEXT],
    ['member_find: several', SEVERAL_TEXT],
    ['member_find: hidden (1)', HIDDEN_TEXT(1)],
    ['member_find: flagged (1)', FLAGGED_TEXT(1)],
    ['member_find: no match', NO_MATCH_TEXT],
    ['library_search: no match', NO_LIBRARY_MATCH_TEXT],
    ...Object.entries(DELETE_TEXTS).map(([name, text]): [string, string] => [`library_delete: ${name}`, text]),
    ...Object.entries(CHECK_TOOLS_TEXTS).map(([name, text]): [string, string] => [`routine_update: store check tools, ${name}`, text]),
    ['notification_send: not a routine', NOT_A_ROUTINE_TEXT],
    ['notification_send: no creator', NO_CREATOR_TEXT],
    ...Object.entries(HUB_ERROR_HINTS).map(([code, hint]): [string, string] => [`hub error hint: ${code}`, hint!]),
    ['job: carry on', JOB_TEXTS.carryOn(1)],
    ['job: after a cut-off', JOB_TEXTS.afterCutOff(1)],
    ...(['sent', 'denied', 'failed', 'needs_check', 'expired'] as ActionState[]).map((state): [string, string] => [`action result: ${state}`, ACTION_TEXTS.result({ title: 'Tag 3 orders', lines: [], state, result: null, toolError: false, answerId: null, failCode: null, failReason: null, part: null, readable: true, changeNote: null, laterWait: false })]),
    ...[false, true].map((laterWait): [string, string] => [`action result: denied, a change asked for${laterWait ? ', later items waiting' : ''}`,
      ACTION_TEXTS.result({ title: 'Tag 3 orders', lines: [], state: 'denied', result: null, toolError: false, answerId: null, failCode: null, failReason: null, part: null, readable: true, changeNote: 'Use "wholesale", not "vip".', laterWait })]),
    ['check_back: set (1 of 3)', checkBackResult({ set: true, dueAtMs: 4 * 60_000, n: 1, left: 2 }, 0).content[0]!.text],
    ['check_back: set (3 of 3)', checkBackResult({ set: true, dueAtMs: 4 * 60_000, n: 3, left: 0 }, 0).content[0]!.text],
    ['check_back: pending', checkBackResult({ set: false, why: 'pending', dueAtMs: 4 * 60_000 }, 0).content[0]!.text],
    ['check_back: cap', CAP_TEXT],
    ['check_back: routine', ROUTINE_TEXT],
    ['check_back: job', JOB_TEXT],
    ['check_back: message', MESSAGE_TEXT],
    ['check_back: turn ended', NOT_LIVE_TEXT],
    ['check_back: off', OFF_TEXT],
    ['check-back turn (1 of 3)', CHECK_BACK_TEXTS.turn({ note: 'Video job j_1 in the studio tool: read it with render_status.', n: 1, left: 2, minutes: 3 })],
    ['check-back turn (3 of 3)', CHECK_BACK_TEXTS.turn({ note: 'Video job j_1 in the studio tool: read it with render_status.', n: 3, left: 0, minutes: 1 })],
    ['routine preamble (system)', ROUTINE_PREAMBLE],
    ['routine preamble (team)', TEAM_ROUTINE_PREAMBLE],
  ]
  for (const [name, text] of texts) out.push(`=== ${name} ===`, broken(text), '')
  return out.join('\n')
}

describe('the tool freeze', () => {
  it('every tool description and the rule-bearing answer texts are byte for byte the golden', () => {
    expect(renderTools()).toBe(GOLDENS['./goldens/tools.golden.txt'])
  })
  it("the golden's line breaks lose nothing: any text reads back byte for byte, and a text holding the mark is refused", () => {
    for (const text of ['', 'One.', 'One. Two.', 'One.  Two. ', 'e.g. this\n\nand. \nthat. ', '. . .', 'One.\nTwo. Three']) expect(unbroken(broken(text))).toBe(text)
    fc.assert(fc.property(fc.string({ unit: fc.constantFrom('a', '.', ' ', '\n', 'B') }), text => unbroken(broken(text)) === text), { numRuns: 500 })
    expect(broken('One. Two. Three')).toBe(`One. ${BREAK}\nTwo. ${BREAK}\nThree`)
    expect(() => broken(`One. ${BREAK}`)).toThrow(/line mark/)
  })
})
