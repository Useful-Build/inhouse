// The run's live frames (`SPEED_VERSION`, the `STREAM_LIVE` switch), read from the SDK's stream events: the main agent's
// words as the model writes them, and its state (`thinking` as each model call opens, `writing` as each text block's
// first words come, `thinking` again when a block that isn't words (a tool call) starts after words in the same call: the
// words were a note, and the browser draws them as one, not as the answer, while the call is written). Only messages with
// a null `parent_tool_use_id` count, so a helper sends none (and the SDK streams none of a subagent's anyway). Thinking text is
// never read, only that a call is open. Pure and synchronous: it only counts.
//
// Blocks are numbered from 0 in the turn, in the order their first words come: the browser keeps each one's text by its
// number and drops a block (or a late frame of one) once a stored event of the turn has its words.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { LIVE_TEXT_MAX_CHARS } from '../../../shared/protocol/index.ts'
import type { SessionLiveFrame } from '../protocol/local.ts'

type StreamEvent = { type?: unknown; index?: unknown; content_block?: { type?: unknown }; delta?: { type?: unknown; text?: unknown } }

/** Cuts `text` into pieces of at most `max` UTF-16 units, never between the two halves of a surrogate pair. */
export function pieces(text: string, max = LIVE_TEXT_MAX_CHARS): string[] {
  const out: string[] = []
  let at = 0
  while (at < text.length) {
    let end = Math.min(text.length, at + max)
    const code = text.charCodeAt(end - 1)
    if (end < text.length && end - at > 1 && code >= 0xd800 && code <= 0xdbff) end--
    out.push(text.slice(at, end))
    at = end
  }
  return out
}

export class LiveWords {
  /** The next block number. */
  #next = 0
  /** The open model call's text blocks with words so far: the stream's content index to the block's number and length. */
  #blocks = new Map<number, { block: number; offset: number }>()
  /** The open call's newest block is words: a block that isn't, starting now, makes them a note. */
  #wordsLast = false

  /** The frames one SDK message gives (none for most). */
  see(m: SDKMessage): SessionLiveFrame[] {
    if ((m as { parent_tool_use_id?: unknown }).parent_tool_use_id !== null) return []
    if (m.type !== 'stream_event') return []
    const e = (m as { event?: StreamEvent }).event
    if (e?.type === 'message_start') {
      // Every model call says so, even after one that wrote nothing: a step stored since then shows until it does.
      this.#blocks.clear()
      this.#wordsLast = false
      return [{ kind: 'state', state: 'thinking' }]
    }
    // A tool call after this call's words: they weren't the answer. Its step is stored only once its input is whole, which
    // for a script or a file can take many seconds; until then the line says Thinking and the words draw as a note.
    if (e?.type === 'content_block_start' && e.content_block?.type !== 'text') {
      const after = this.#wordsLast
      this.#wordsLast = false
      return after ? [{ kind: 'state', state: 'thinking' }] : []
    }
    if (e?.type !== 'content_block_delta' || e.delta?.type !== 'text_delta' || typeof e.delta.text !== 'string' || e.delta.text === '') return []
    const index = typeof e.index === 'number' ? e.index : -1
    let b = this.#blocks.get(index)
    this.#wordsLast = true
    let out: SessionLiveFrame[] = []
    if (b === undefined) {
      b = { block: this.#next++, offset: 0 }
      this.#blocks.set(index, b)
      // Each new block says so: the stored part of the one before it ended the last word of state.
      out = [{ kind: 'state', state: 'writing' }]
    }
    for (const text of pieces(e.delta.text)) {
      out.push({ kind: 'text', block: b.block, offset: b.offset, text })
      b.offset += text.length
    }
    return out
  }
}
