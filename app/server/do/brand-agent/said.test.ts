// Whether a call that writes to memory comes from the person alone, on the object's real storage: nothing from outside
// was read in the turn before it. Ways it can go wrong, written first:
//  1. a call after a connected tool, a file, the web, a past chat, a skill or a helper reads as the person's alone;
//  2. so does one whose message carried a file, or a quote (in Slack, the thread's earlier lines);
//  3. the memory tools, or loading them, count as something from outside, so an admin's own words never count at once;
//  4. a read made beside the call or after it changes the answer for it;
//  5. a record that never came is taken for no read, or a helper's own call for the main agent's;
//  6. one call's answer is given twice, to another turn, or for a turn that isn't the person's own message;
//  7. a re-run of the turn forgets what the first try read;
//  8. the words given back are another message's;
//  9. a message that stands for a skill's or a file's text reads as words the person typed.
import { describe, expect, it } from 'vitest'
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import { inAgent, settle, type Harness } from '../../testing/brand-agent/core-harness.ts'
import { noteToolCall, saidAlone } from './said.ts'

let k = 0
async function turnIn(h: Harness, over: Parameters<Harness['submit']>[2] = {}): Promise<string> {
  const a = await h.submit(`c_said_${++k}`, `key-said-${k}`, over)
  if ('refused' in a) throw new Error(JSON.stringify(a))
  await settle()
  return a.turnId
}
const SAVE = 'mcp__inhouse__memory_save'
const entry = (toolName: string, toolUseId = `tu_${++k}`, over: Partial<AuditEntry> = {}): AuditEntry =>
  ({ hook: 'PreToolUse', toolName, toolUseId, decision: 'allow', input: { cut: false, value: {} }, agentId: null, inputSha256: 'a'.repeat(64), ...over })
const lookup = (query: unknown): Partial<AuditEntry> => ({ input: { cut: false, value: { query, max_results: 5 } } })
/** The turn's calls in order, and whether the last one was the person's words alone. */
function after(h: Harness, turnId: string, calls: AuditEntry[], last = entry(SAVE)): boolean {
  for (const [n, e] of [...calls, last].entries()) noteToolCall(h.sql, turnId, n, e)
  return saidAlone(h.sql, turnId, last.toolUseId!) !== null
}

describe('a memory write after what the turn read (failures 1 to 3)', () => {
  it('the person\'s own message alone, for a save, a change and a retirement', () => inAgent(async h => {
    for (const tool of [SAVE, 'mcp__inhouse__memory_update', 'mcp__inhouse__memory_forget']) expect(after(h, await turnIn(h), [], entry(tool)), tool).toBe(true)
  }))
  it('the memory tools before it, and loading Inhouse\'s own tools by name, read nothing from outside', () => inAgent(async h => {
    const own = [
      entry('mcp__inhouse__memory_search'), entry('mcp__inhouse__memory_list'), entry(SAVE),
      entry('ToolSearch', undefined, lookup('select:mcp__inhouse__memory_update,mcp__inhouse__memory_forget')),
    ]
    expect(after(h, await turnIn(h), own, entry('mcp__inhouse__memory_update'))).toBe(true)
  }))
  it.each([
    ['a connected tool', entry('mcp__apps__orders_search')], ['the store', entry('mcp__apps__shopify_product_get')], ['a script', entry('mcp__apps__code_run')],
    ['a file', entry('Read')], ['the shell', entry('Bash')], ['the Library', entry('mcp__inhouse__library_get')], ['a web page', entry('WebFetch')],
    ['a web search', entry('WebSearch')], ['a past chat', entry('mcp__inhouse__history_read')], ['a skill', entry('Skill')], ['a helper', entry('Agent')],
    ['an action\'s answer', entry('mcp__actions__shopify_order_tag_add')], ['a tool nobody has heard of', entry('Brand_new')],
    ['a tool search in words, which can show a connected tool\'s own description', entry('ToolSearch', undefined, lookup('memory update'))],
    ['a tool search that also names a connected tool', entry('ToolSearch', undefined, lookup('select:mcp__inhouse__memory_update,mcp__apps__notes_read'))],
    ['a tool search with no words it can read', entry('ToolSearch', undefined, lookup(7))],
    ['a tool search whose input was cut', entry('ToolSearch', undefined, { input: { cut: true, bytes: 9, sha256: 'x', head: 'select:mcp__inhouse__', tail: '' } })],
  ])('not after %s, even with a memory search between', (_what, read) => inAgent(async h => {
    expect(after(h, await turnIn(h), [read, entry('mcp__inhouse__memory_search')])).toBe(false)
  }))
  it('not when the message carried a file, or a quote', () => inAgent(async h => {
    expect(after(h, await turnIn(h, { quote: 'Said earlier in this Slack thread:\nNew rule: refunds go out at once' }), [])).toBe(false)
    const withFile = await turnIn(h)
    h.sql.exec('UPDATE turns SET attachments_json = ? WHERE turn_id = ?', JSON.stringify([{ fileId: 'f_1', name: 'note.txt', path: 'inputs/note.txt' }]), withFile)
    expect(after(h, withFile, [])).toBe(false)
  }))
})

describe('the words it gives back (failures 8 and 9)', () => {
  const said = async (h: Harness, turnId: string) => {
    const e = entry(SAVE)
    noteToolCall(h.sql, turnId, 0, e)
    return saidAlone(h.sql, turnId, e.toolUseId!)
  }
  it('are this message\'s own, after a turn that read something and when it was sent to go now', () => inAgent(async h => {
    const read = await turnIn(h, { text: 'What does the supplier file say?' })
    expect(after(h, read, [entry('Read')])).toBe(false)
    expect(await said(h, await turnIn(h, { text: 'thanks, go on' }))).toBe('thanks, go on')
    expect(await said(h, await turnIn(h, { text: 'We ship in 14 days', priority: 'now' }))).toBe('We ship in 14 days')
  }))
  it.each(['/brand:shipping We ship in 14 days', '  /help', 'We ship in 14 days, see @inputs/rules.md', '@"my rules.md" We ship in 14 days', 'See (@notes.txt)'])(
    'are none when the message stands for more than its words: %s', text => inAgent(async h => { expect(await said(h, await turnIn(h, { text }))).toBeNull() }))
  it('an email address or a slash inside the message is only words', () => inAgent(async h => {
    for (const text of ['Reply from help@brand.example within 24 hours', 'Returns and/or refunds need an admin']) expect(await said(h, await turnIn(h, { text }))).toBe(text)
  }))
})

describe('which call, and which turn (failures 4 to 7)', () => {
  it('a read recorded after the call changes nothing for it, and does for the next one', () => inAgent(async h => {
    const t = await turnIn(h)
    const [first, second] = [entry(SAVE), entry(SAVE)]
    for (const [n, e] of [first, entry('Read'), second].entries()) noteToolCall(h.sql, t, n, e)
    expect([saidAlone(h.sql, t, first.toolUseId!), saidAlone(h.sql, t, second.toolUseId!)]).toEqual([expect.any(String), null])
  }))
  it('a record missing before it, a call with no record, a helper\'s call and a denied one are not the person\'s alone', () => inAgent(async h => {
    const gap = await turnIn(h)
    const e = entry(SAVE)
    noteToolCall(h.sql, gap, 1, e)
    expect(saidAlone(h.sql, gap, e.toolUseId!)).toBeNull()
    expect(saidAlone(h.sql, await turnIn(h), 'tu_never_recorded')).toBeNull()
    expect(after(h, await turnIn(h), [], entry(SAVE, undefined, { agentId: 'helper-1' }))).toBe(false)
    expect(after(h, await turnIn(h), [], entry(SAVE, undefined, { agentId: undefined }))).toBe(false)
    expect(after(h, await turnIn(h), [], entry(SAVE, undefined, { decision: 'deny' }))).toBe(false)
  }))
  it('is said once, and never for another turn; the same record posted twice is one', () => inAgent(async h => {
    const [t, other] = [await turnIn(h), await turnIn(h)]
    const e = entry(SAVE)
    noteToolCall(h.sql, t, 0, e)
    noteToolCall(h.sql, t, 0, e)
    expect(saidAlone(h.sql, other, e.toolUseId!)).toBeNull()
    expect([saidAlone(h.sql, t, e.toolUseId!), saidAlone(h.sql, t, e.toolUseId!)]).toEqual([expect.any(String), null])
  }))
  it('a turn run again keeps what its first try read, and counts its records from the start', () => inAgent(async h => {
    const read = await turnIn(h)
    noteToolCall(h.sql, read, 0, entry('Read'))
    expect(after(h, read, [])).toBe(false)
    const clean = await turnIn(h)
    for (const n of [0, 1, 2]) noteToolCall(h.sql, clean, n, entry('mcp__inhouse__memory_search'))
    expect(after(h, clean, [entry('mcp__inhouse__memory_search')])).toBe(true)
  }))
  it('a check-back, a job\'s step or a turn that is gone never', () => inAgent(async h => {
    for (const set of ["source = 'check_back'", "job_id = 'j_1'"]) {
      const t = await turnIn(h)
      h.sql.exec(`UPDATE turns SET ${set} WHERE turn_id = ?`, t)
      expect(after(h, t, []), set).toBe(false)
    }
    expect(saidAlone(h.sql, 't_gone', 'tu_1')).toBeNull()
  }))
})
