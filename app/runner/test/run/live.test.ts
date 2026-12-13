// A run's live frames, read from the SDK's stream events (src/session/live.ts). Ways it could fail, written first:
// - a helper's words (a non-null `parent_tool_use_id`) or thinking text go live;
// - a delta split anywhere gives other text than the whole, or an offset that isn't the end of what came before;
// - a piece cut between the two halves of a surrogate pair (an emoji) or longer than the wire's cap;
// - a model call that opens after one that wrote nothing says nothing, so a step's label stays as the state;
// - words followed by a tool call in the same call stay the newest thing said, so they draw as the answer (#1767).
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { LIVE_TEXT_MAX_CHARS } from '../../../shared/protocol/index.ts'
import { LiveWords, pieces } from '../../src/session/live.ts'

const stream = (event: Record<string, unknown>, parent: string | null = null) => ({ type: 'stream_event', parent_tool_use_id: parent, uuid: 'x', session_id: 's', event }) as unknown as SDKMessage
const start = (parent: string | null = null) => stream({ type: 'message_start' }, parent)
const delta = (index: number, text: string, parent: string | null = null) => stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }, parent)
const thinking = (index: number) => stream({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: 'secret reasoning' } })

describe('pieces', () => {
  it.prop([fc.string({ unit: 'grapheme', maxLength: 300 }), fc.integer({ min: 2, max: 50 })])('joins back to the text, each piece at most the cap and never half a pair', (text, max) => {
    const out = pieces(text, max)
    expect(out.join('')).toBe(text)
    for (const p of out) {
      expect(p.length).toBeGreaterThan(0)
      expect(p.length).toBeLessThanOrEqual(max)
      expect(/^[\uDC00-\uDFFF]/.test(p) || /[\uD800-\uDBFF]$/.test(p) && p !== out.at(-1)).toBe(false)
    }
  })
})

describe('LiveWords', () => {
  it("sends the main agent's state and words, never a helper's and never thinking text", () => {
    const w = new LiveWords()
    const frames = [start(), thinking(0), delta(1, 'Hi'), delta(1, ' you'), start('toolu_1'), delta(0, 'helper', 'toolu_1')].flatMap((m) => w.see(m))
    expect(frames).toEqual([
      { kind: 'state', state: 'thinking' },
      { kind: 'state', state: 'writing' },
      { kind: 'text', block: 0, offset: 0, text: 'Hi' },
      { kind: 'text', block: 0, offset: 2, text: ' you' },
    ])
    expect(JSON.stringify(frames)).not.toContain('secret')
  })

  it('numbers blocks in the turn, across model calls, and says thinking at every call even one that wrote nothing', () => {
    const w = new LiveWords()
    const frames = [start(), start(), delta(0, 'First'), start(), delta(0, 'Second'), delta(2, 'Third')].flatMap((m) => w.see(m))
    expect(frames).toEqual([
      { kind: 'state', state: 'thinking' },
      { kind: 'state', state: 'thinking' },
      { kind: 'state', state: 'writing' },
      { kind: 'text', block: 0, offset: 0, text: 'First' },
      { kind: 'state', state: 'thinking' },
      { kind: 'state', state: 'writing' },
      { kind: 'text', block: 1, offset: 0, text: 'Second' },
      { kind: 'state', state: 'writing' },
      { kind: 'text', block: 2, offset: 0, text: 'Third' },
    ])
  })

  // #1767: a note's words, then a tool call whose input takes seconds to write (its step is stored only once it is whole).
  it('says thinking when a tool call starts after words in the same call, once per run of words, never before any', () => {
    const w = new LiveWords()
    const tool = (index: number) => stream({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_${index}`, name: 'Bash', input: {} } })
    const textStart = (index: number) => stream({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
    const frames = [start(), tool(0), start(), textStart(0), delta(0, 'Plain JS.'), tool(1), tool(2), textStart(3), delta(3, 'Then'), tool(4), start(), tool(0)].flatMap((m) => w.see(m))
    expect(frames).toEqual([
      { kind: 'state', state: 'thinking' },
      { kind: 'state', state: 'thinking' },
      { kind: 'state', state: 'writing' },
      { kind: 'text', block: 0, offset: 0, text: 'Plain JS.' },
      { kind: 'state', state: 'thinking' },
      { kind: 'state', state: 'writing' },
      { kind: 'text', block: 1, offset: 0, text: 'Then' },
      { kind: 'state', state: 'thinking' },
      { kind: 'state', state: 'thinking' },
    ])
    // A helper's tool call after the main agent's words says nothing.
    const h = new LiveWords()
    expect([start(), delta(0, 'Hi'), stream({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use' } }, 'toolu_9')].flatMap((m) => h.see(m)).at(-1)).toEqual({ kind: 'text', block: 0, offset: 0, text: 'Hi' })
  })

  it.prop([fc.array(fc.string({ unit: 'grapheme', minLength: 1, maxLength: 3000 }), { minLength: 1, maxLength: 8 })])('any split of a block into deltas gives back the block, each offset the end of what came before', (deltas) => {
    const w = new LiveWords()
    w.see(start())
    let text = ''
    for (const f of deltas.flatMap((d) => w.see(delta(0, d)))) {
      if (f.kind !== 'text') continue
      expect(f.offset).toBe(text.length)
      expect(f.text.length).toBeLessThanOrEqual(LIVE_TEXT_MAX_CHARS)
      text += f.text
    }
    expect(text).toBe(deltas.join(''))
  })
})
