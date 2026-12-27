// What a person removes stays removed. An answer that ended at its step or budget limit may become a long job, so an open
// tab holds its end line until its runner lets go, and a message sent meanwhile waits as a chip. The server claims that
// message without a word to the tab. Each case is one order of events in that gap, on the real engine: the tab that
// watched and a reload show the same messages.
// Ways this can fail: a chip the person removed is in the thread, live or after a reload; a message nobody removed is
// gone from either; the two differ.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { ASKER, fresh, world } from '../../outbox/test-support.ts'
import { MIN, d1Chat, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { Tab, readStored } from '../../testing/brand-agent/chat-readers.ts'

beforeAll(() => world(env.DB))
const by = { kind: 'person', memberId: ASKER } as const
const gone = ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null })

/** `send a`, `send b now`, `remove a`, `let go` (the first answer's runner; `!`: the next move comes before the start it lets in), `no money` (the next start is put off), `start b`, `end b`. */
const CASES: { sees: string; limit?: 'error_max_turns' | 'error_max_budget_usd'; moves: string[]; kept: string[]; anyOrder?: true }[] = [
  { sees: 'one message, removed', moves: ['send a', 'remove a', 'let go'], kept: [] },
  { sees: 'one message, removed, after the budget limit', limit: 'error_max_budget_usd', moves: ['send a', 'remove a', 'let go'], kept: [] },
  { sees: 'a message removed once a newer one goes now', moves: ['send a', 'send b now', 'remove a', 'let go', 'start b', 'end b'], kept: ['b.u', 'b.0'] },
  { sees: 'the newer one removed', moves: ['send a', 'send b now', 'remove b', 'let go', 'start a', 'end a'], kept: ['a.u', 'a.0'] },
  { sees: 'a message removed when the server had claimed it already', moves: ['send a', 'let go!', 'remove a'], kept: [] },
  // Nobody removed it: the newer message took its place. The tab has it above the first answer's end line, a reload below it.
  { sees: 'a claimed message replaced by one sent to go now', moves: ['send a', 'let go!', 'send b now', 'start b', 'end b'], kept: ['a.u', 'a.x', 'b.u', 'b.0'], anyOrder: true },
  { sees: 'a message put off for the budget, then the one behind it stopped', moves: ['no money', 'send a', 'let go', 'send b', 'remove a', 'remove b'], kept: ['a.u', 'a.x', 'b.u', 'b.x'] },
  { sees: 'a message stopped while it was being answered', moves: ['send a', 'let go', 'remove a'], kept: ['a.u', 'a.x'] },
  { sees: 'a message answered as usual', moves: ['send a', 'let go', 'start a', 'end a'], kept: ['a.u', 'a.0'] },
]

describe('a message sent after an answer ended at its limit, before its runner let go', () => {
  it.each(CASES)('$sees', ({ limit = 'error_max_turns', moves, kept, anyOrder }) => inAgent(async h => {
    const id = `c_${fresh('held')}`
    await d1Chat(id, ASKER)
    const chat = { h, id, owner: ASKER }
    const turns: Record<string, string> = {}
    const send = async (name: string, priority: 'now' | 'next' = 'next') => {
      const r = await h.submit(id, `key-${fresh('held')}`, { member: ASKER, priority })
      if ('refused' in r) throw new Error(r.refused.code)
      turns[name] = r.turnId
    }
    const tab = new Tab(chat, 'the tab that watched')
    await send('first'); await settle()
    h.push(turns.first!, ev.started(), ev.checkpoint(2, null, null), ev.finished(limit)); await settle()
    expect(h.turn(turns.first!)).toMatchObject({ state: 'ending', outcome: 'failed' })
    for (const m of moves) {
      const [what, name = '', now] = m.split(' ')
      if (what === 'let') h.push(turns.first!, gone)
      else if (m === 'no money') {
        const reserve = h.usage.reserve.bind(h.usage)
        h.usage.reserve = async () => { h.usage.reserve = reserve; return { refused: 'budget_busy' } }
      } else if (what === 'send') await send(name, now === 'now' ? 'now' : 'next')
      else if (what === 'remove') expect(h.core.stop(turns[name]!, by)).toEqual({ ok: true })
      else if (what === 'start') h.push(turns[name]!, ev.started())
      else h.push(turns[name]!, ev.text('the answer'), ev.checkpoint(4, null, null), ev.success(), gone)
      if (m.endsWith('!')) continue
      await settle()
      await tab.read()
    }
    for (let i = 0; i < 3; i++) { await h.tick(MIN); await settle() }
    await tab.read()
    const named = (ids: string[]) => ids.map(x => Object.entries(turns).reduce((s, [name, t]) => s.replace(t, name), x))
    const [live, after] = [named(tab.messages().map(m => m.id)), named((await readStored(chat)).messages.map(m => m.id))]
    expect(after).toEqual(['first.u', 'first.f', ...kept])
    expect(anyOrder ? [...live].sort() : live).toEqual(anyOrder ? [...after].sort() : after)
  }))
})
