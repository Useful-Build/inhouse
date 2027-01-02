// The live words a page gets when it attaches mid-answer (sockets.ts holds in memory what no stored event has yet).
// Ways it can fail, written down first: a reloaded page gets nothing, or only the words after it came; the runner is told
// to pause while the page is gone, which leaves a hole in the block; words already stored are sent a second time; a block
// with a lost frame shows with its middle missing.
import { describe, expect, it } from 'vitest'
import { MEMBER, T0, ev, inAgent, ok, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import type { SocketPrincipal } from './sockets.ts'
import type { FakeSocket } from './testing/fake-socket.ts'
import { hashRunToken } from './tokens.ts'

const owner: SocketPrincipal = { kind: 'person', memberId: MEMBER, role: 'member', expMs: T0 + 2 * 60 * 60_000 }
const text = (offset: number, t: string) => ({ kind: 'text' as const, block: 0, offset, text: t, after: 0 })
const lives = (ws: FakeSocket) => ws.out.filter(m => m.type === 'live')

/** A page of the owner's that follows the run. */
async function page(h: Harness, runId: string) {
  const ws = h.connect(owner, '2').ws!
  await h.say(ws, { type: 'attach', runId, fromSeq: 0 })
  return ws
}
/** A live run, its run token's hash and one page following it. */
async function answering(h: Harness) {
  const minted: string[] = []
  const mint = h.tokens.mint.bind(h.tokens)
  h.tokens.mint = async (g, now) => { const t = await mint(g, now); minted.push(t); return t }
  const a = ok(await h.submit('c1', 'key-livewd'))
  await settle()
  h.push(a.turnId, ev.started())
  const first = await page(h, a.runId)
  return { a, first, hash: await hashRunToken(minted[0]!) }
}

describe('live words on attach', () => {
  it('a page that reloads mid-answer gets the words not stored yet, and the runner is not paused meanwhile', () => inAgent(async h => {
    const { a, first, hash } = await answering(h)
    h.core.liveFrames(hash, { turnId: a.turnId, frames: [{ kind: 'state', state: 'writing', after: 0 }, text(0, 'Hel')] })
    // The page goes: its socket closes, and nothing follows the run until the next one attaches.
    h.hub.closed(first)
    await h.say(first, { type: 'detach', runId: a.runId })
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(3, 'lo')] })).toEqual({ followed: true })
    const reloaded = await page(h, a.runId)
    expect(lives(reloaded)).toEqual([{ type: 'live', runId: a.runId, frames: [
      { kind: 'state', turnId: a.turnId, state: 'writing' },
      { kind: 'text', turnId: a.turnId, block: 0, offset: 0, text: 'Hello' },
    ] }])
    // Once their stored part is out they are in the replay, and not sent a second time.
    h.push(a.turnId, ev.text('Hello'))
    expect(lives(await page(h, a.runId))).toEqual([])
  }))

  it('a block with a lost frame is not sent to a page that attaches', () => inAgent(async h => {
    const { a, hash } = await answering(h)
    h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(0, 'He'), text(5, '!')] })
    expect(lives(await page(h, a.runId))).toEqual([])
  }))

  it('a call answered while the model still writes takes no words away', () => inAgent(async h => {
    const { a, hash } = await answering(h)
    const sdk = (type: string, block: Record<string, unknown>) => ({ type: 'sdk' as const, truncated: false, message: { type, parent_tool_use_id: null, message: { content: [block] } } })
    h.push(a.turnId, sdk('assistant', { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }))
    h.core.liveFrames(hash, { turnId: a.turnId, frames: [{ ...text(0, 'Hel'), after: 2 }] })
    h.push(a.turnId, sdk('user', { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }))
    await settle()
    expect(h.events(a.runId).at(-1)!.type).toBe('step.ended')
    expect(lives(await page(h, a.runId))).toEqual([{ type: 'live', runId: a.runId, frames: [{ kind: 'text', turnId: a.turnId, block: 0, offset: 0, text: 'Hel' }] }])
  }))
})
