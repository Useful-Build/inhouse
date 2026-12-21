// The quotes kept on a turn, on the object's real storage. Ways it can go wrong, written first:
//  - another person's quote, another task's, another connection's or another read's is found;
//  - a quote prices two cards (it isn't marked used), or one the tool answered again stays old;
//  - a later turn of the same task can't find what an earlier one was told ("0.15 credits, shall I?", then "yes");
//  - a loop of quotes grows the turn's row without end.
import { describe, expect, it } from 'vitest'
import { inAgent, MEMBER, settle, T0, type Harness } from '../../testing/brand-agent/core-harness.ts'
import { keepQuote, QUOTES_PER_TURN, takeQuote } from './quotes.ts'
import type { SpendQuote } from '../../outbox/spend.ts'

const quote = (o: Partial<SpendQuote> = {}): SpendQuote => ({ accountId: 'mcp:higgsfield', tool: 'higgsfield_estimate_image_cost', ref: 'quote:sampleQuoteRef00000001', credits: 0.15, what: 'A mug', count: 1, ...o })
const { accountId, tool, ref } = quote()
const KEY = { accountId, tool, ref }
async function turnIn(h: Harness, chatId: string, key: string, member = MEMBER): Promise<string> {
  const a = await h.submit(chatId, key, { member })
  if ('refused' in a) throw new Error(JSON.stringify(a))
  await settle()
  return a.turnId
}

describe('a kept quote', () => {
  it('is found once by its exact connection, read and ref, from a later turn of the same task too', () => inAgent(async h => {
    const first = await turnIn(h, 'c_quote', 'k1')
    keepQuote(h.sql, first, quote(), T0)
    const second = await turnIn(h, 'c_quote', 'k2')
    for (const wrong of [{ accountId: 'mcp:other' }, { tool: 'higgsfield_estimate_video_cost' }, { ref: 'quote:sampleQuoteRef00000002' }]) expect(takeQuote(h.sql, second, { ...KEY, ...wrong })).toBeNull()
    expect(takeQuote(h.sql, second, KEY)).toEqual({ ...quote(), atMs: T0 })
    expect(takeQuote(h.sql, second, KEY)).toEqual({ ...quote(), atMs: T0, used: true })
    // The tool answers the same ref again, at a new price: that is its price now.
    keepQuote(h.sql, first, quote({ credits: 0.2 }), T0 + 1)
    expect(JSON.parse(h.turn(first).quotes_json!)).toEqual([{ ...quote({ credits: 0.2 }), atMs: T0 + 1 }])
    expect(takeQuote(h.sql, second, KEY)).toEqual({ ...quote({ credits: 0.2 }), atMs: T0 + 1 })
  }))

  it('is never found from another task, or by another person', () => inAgent(async h => {
    const mine = await turnIn(h, 'c_quote_mine', 'k1')
    keepQuote(h.sql, mine, quote(), T0)
    const otherTask = await turnIn(h, 'c_quote_else', 'k2')
    expect(takeQuote(h.sql, otherTask, KEY)).toBeNull()
    // The same task's row under another owner stands for any way two people's turns could share one.
    h.sql.exec('UPDATE turns SET chat_id = ?, owner_id = ? WHERE turn_id = ?', 'c_quote_mine', 'mem_someone_else', otherTask)
    expect(takeQuote(h.sql, otherTask, KEY)).toBeNull()
    expect(takeQuote(h.sql, 't_no_such_turn', KEY)).toBeNull()
    expect(takeQuote(h.sql, mine, KEY)).toEqual({ ...quote(), atMs: T0 })
  }))

  it('a turn keeps its newest quotes only, and one for a turn that isn\'t there fails loud', () => inAgent(async h => {
    const id = await turnIn(h, 'c_quote', 'k1')
    const refOf = (i: number) => `quote:sampleQuoteRef${String(i).padStart(8, '0')}`
    for (let i = 0; i <= QUOTES_PER_TURN; i++) keepQuote(h.sql, id, quote({ ref: refOf(i) }), T0 + i)
    expect(takeQuote(h.sql, id, { ...KEY, ref: refOf(0) })).toBeNull()
    expect(takeQuote(h.sql, id, { ...KEY, ref: refOf(QUOTES_PER_TURN) })).not.toBeNull()
    expect(() => keepQuote(h.sql, 't_no_such_turn', quote(), T0)).toThrow('no such turn')
  }))
})
