// Which form a chat's tool list has (`TOOL_LIST_CACHE`), kept with its session. Ways it can go wrong, written first: a
// chat under way changes form when the switch is flipped, on a restart or on a second try of a start (the API then
// refuses its next call); a new session keeps the last one's form; a session a Worker without the column started is
// taken for one of ours; a routine's chat has none; a product build starts one before it is switched on for brands.
import { describe, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { TOOL_LIST_CACHE, toolListCacheOn } from '../../speed-switches.ts'
import { hashOf } from '../../testing/brand-agent/admit-parts.ts'
import { ev, inAgent, MEMBER, settle, type Harness } from '../../testing/brand-agent/core-harness.ts'
import { createAgentTables } from './schema.ts'

function ok<T extends object>(r: T): Exclude<T, { refused: unknown }> {
  if ('refused' in r) throw new Error(`refused: ${JSON.stringify(r)}`)
  return r as Exclude<T, { refused: unknown }>
}
/** Whether the turn's model calls carry the list in `system`, as the egress reads it with each token check. */
const inSystem = (h: Harness, turnId: string) => {
  const g = h.core.checkRunToken(hashOf(h, turnId), 'model')
  if ('refused' in g) throw new Error(`refused: ${g.refused}`)
  return g.toolListInSystem === true
}
let n = 0
async function turn(h: Harness, on: boolean, chat = 'c1') {
  h.core.toolListCache = on
  const { turnId } = ok(await h.submit(chat, `key-list${String(++n).padStart(3, '0')}`))
  await settle()
  const form = inSystem(h, turnId)
  const at = { mainEntries: n * 2, lastUuid: `u${n}`, lastUuidIndex: n * 2 - 1 }
  h.push(turnId, ev.started(), ev.text('ok'), ev.checkpoint(at.mainEntries, at.lastUuid, at.lastUuidIndex), ev.success(), ev.released(at))
  await settle()
  return form
}

describe('the form of a chat\'s tool list', () => {
  it('is the switch as the chat starts, and never changes after it, over messages, a flip and a restart', () => inAgent(async h => {
    expect(await turn(h, true, 'c-new')).toBe(true)
    expect(await turn(h, false, 'c-old')).toBe(false)
    expect(await turn(h, false, 'c-new')).toBe(true)
    expect(await turn(h, true, 'c-old')).toBe(false)
    const again = h.restart()
    expect(await turn(again, false, 'c-new')).toBe(true)
    expect(await turn(again, true, 'c-old')).toBe(false)
  }))

  it('a chat stored before the column existed stays as it was', () => inAgent(async h => {
    expect(await turn(h, false)).toBe(false)
    h.sql.exec('ALTER TABLE chat_state DROP COLUMN tool_list_session')
    createAgentTables(h.sql)
    expect(await turn(h.restart(), true)).toBe(false)
  }))

  it('a session started over takes the switch as it is then', () => inAgent(async h => {
    expect(await turn(h, true)).toBe(true)
    ok(h.core.resetSession('c1', { kind: 'person', memberId: MEMBER }))
    expect(await turn(h, false)).toBe(false)
    ok(h.core.resetSession('c1', { kind: 'person', memberId: MEMBER }))
    expect(await turn(h, true)).toBe(true)
  }))

  it('a start tried again before anything was saved keeps one form from its first call to its last', () => inAgent(async h => {
    h.core.toolListCache = true
    const { turnId } = ok(await h.submit('c1', 'key-list-died'))
    await settle()
    expect(inSystem(h, turnId)).toBe(true)
    h.push(turnId, ev.failed('protocol'), ev.released(null, false))
    await settle()
    expect(await turn(h, false)).toBe(false)
    expect(await turn(h, true)).toBe(false)
  }))

  it('after a rollback: a session the earlier Worker started, which knows nothing of the column, is not one of ours', () => inAgent(async h => {
    expect(await turn(h, true)).toBe(true)
    ok(h.core.resetSession('c1', { kind: 'person', memberId: MEMBER }))
    expect(await turn(h, false)).toBe(false)
    // What the earlier Worker leaves: its own session's id beside the mark of the one before it.
    h.sql.exec("UPDATE chat_state SET tool_list_session = 'the-session-before' WHERE chat_id = 'c1'")
    expect(await turn(h, true)).toBe(false)
  }))

  it('a routine\'s chat has a form of its own too', () => inAgent(async h => {
    h.core.toolListCache = true
    const { turnId } = ok(await h.core.submitTurn({
      chatId: 'c-routine', by: { kind: 'service', memberId: SYSTEM_MEMBER_ID }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium',
      sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: null,
      input: { clientTurnKey: 'key-list-routine', text: 'the morning check', priority: 'next', model: 'sonnet', attachments: [] },
    }))
    await settle()
    expect(inSystem(h, turnId)).toBe(true)
  }))
})

describe('TOOL_LIST_CACHE', () => {
  it('is on for the eval deployment only until its paid evals pass, and each mode names its builds', () => inAgent(async h => {
    // Off for the eval deployment too, so its evals send what brands are sent (the title keeps its older words).
    expect(TOOL_LIST_CACHE).toBe('off')
    expect(h.core.toolListCache).toBe(false)
    expect((['off', 'eval', 'on'] as const).map(m => [toolListCacheOn(false, m), toolListCacheOn(true, m)])).toEqual([[false, false], [false, true], [true, true]])
  }))
})
