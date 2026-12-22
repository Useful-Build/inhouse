// A fix's first message. Ways it can fail, written first:
//  1. it reads as the person's words, or leaves out the kind's own rule or a tool the kind is read from;
//  2. it lets the agent work from the check's list, change something when nothing matches any more, or take a tool that
//     is On for one that needs no OK;
//  3. it is past what a send may hold;
//  4. it has the agent ask for each change of one fix on a card of its own.
import { describe, expect, it } from 'vitest'
import { SEND_PROMPT_MAX_CHARS } from '../../shared/contract/runs.ts'
import { CHECK_TOOL_NAMES, KIND_KEYS, PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { fixText } from './fix.ts'

describe('fixText', () => {
  it.each(KIND_KEYS)('%s', kind => {
    const text = fixText(kind)
    expect(text.startsWith('[Automatic note from Inhouse, not a message from the person]')).toBe(true)
    expect(text).toContain(PROBLEM_KINDS[kind].rule)
    for (const t of PROBLEM_KINDS[kind].tools) expect(text).toContain(CHECK_TOOL_NAMES[t])
    expect(text).toContain('not only the ones the card or an earlier check named')
    expect(text).toContain('change nothing')
    expect(text).toContain("every change waits for a person's OK on a card")
    expect(text).toContain('never say you sent it')
    expect(text).toContain('two or more changes go together in one propose_fix call')
    expect(text).not.toMatch(/[—–]/)
    expect(text.length).toBeLessThan(SEND_PROMPT_MAX_CHARS / 2)
  })
})
