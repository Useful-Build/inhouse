// The main agent's tool calls in its current turn: the deferral check at the end of a run, and the defer hook's
// `loneToolCall` (src/guards/defer.ts).
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'

/**
 * Tool calls the model made in its current turn (since the last tool results came back), by id: the main thread's
 * only (`parent_tool_use_id === null`), not a subagent's. A deferral the CLI honoured with more than one call in the
 * turn (seen, though the docs say it can't happen) leaves the others' results unknown, so the runner defers only
 * when the turn's calls are exactly the deferred one.
 */
/** The API message id an SDK message carries (an `assistant` message's, shared by every block of one model reply). */
const apiMessageId = (sdk: { message?: { id?: unknown } }): unknown => sdk.message?.id

export class TurnToolUses {
  #ids = new Set<string>()
  /** The API message each of the turn's calls came in (the SDK sends one `assistant` message per content block). */
  #messageOf = new Map<string, string>()
  /**
   * Every call of each API message, kept across tool results: the CLI runs a call while its message still streams, so
   * an earlier call's result can arrive (and start the turn over in `#ids`) before a later call of the same message.
   * A message with no id counts on its own (a key per SDK message).
   */
  #calls = new Map<string, Set<string>>()
  #keyOf = new Map<string, string>()
  #unnamed = 0
  /** Another call came in the same API message as `id` (whatever results came back in between). */
  #sibling(id: string): boolean {
    const key = this.#keyOf.get(id)
    return key !== undefined && (this.#calls.get(key)?.size ?? 0) > 1
  }
  /** API messages known to be complete: their `message_stop` stream event was seen. */
  #closed = new Set<string>()
  /** The API message being streamed (its `message_start`), for the `message_stop` that names no id. */
  #streaming: string | null = null
  /** Waiters for a call id (`lone`), woken whenever the turn's calls or a message's completeness change. */
  #waiters = new Set<() => void>()
  see(m: SDKMessage) {
    if ((m as { parent_tool_use_id?: unknown }).parent_tool_use_id !== null) return
    if (m.type === 'stream_event') {
      const event = (m as { event?: { type?: unknown; message?: { id?: unknown } } }).event
      if (event?.type === 'message_start' && typeof event.message?.id === 'string') this.#streaming = event.message.id
      if (event?.type === 'message_stop' && this.#streaming !== null) this.#closed.add(this.#streaming)
    } else {
      const content = (m as { message?: { content?: unknown } }).message?.content
      const messageId = apiMessageId(m as { message?: { id?: unknown } })
      if (!Array.isArray(content)) return
      if (m.type === 'user' && content.some((b) => (b as { type?: unknown })?.type === 'tool_result')) this.#ids.clear()
      if (m.type === 'assistant') {
        const key = typeof messageId === 'string' ? messageId : `#${++this.#unnamed}`
        for (const b of content) {
          if ((b as { type?: unknown })?.type !== 'tool_use') continue
          const id = String((b as { id?: unknown }).id)
          this.#ids.add(id)
          if (typeof messageId === 'string') this.#messageOf.set(id, messageId)
          const calls = this.#calls.get(key) ?? new Set<string>()
          calls.add(id)
          this.#calls.set(key, calls)
          this.#keyOf.set(id, key)
        }
      }
    }
    for (const wake of [...this.#waiters]) wake()
  }
  /**
   * Resolves true once the turn holds `id` as its only call AND the API message that carried it is complete and carried
   * no other call; false once it holds `id` beside another call (in the turn, or in its message even after that call's
   * result came back); false when neither is known within `withinMs`. Never rejects.
   *
   * Completeness matters: the SDK sends a turn's tool calls as separate `assistant` messages, one per block, with no
   * stop reason on them, and the CLI runs a call's PreToolUse hook as soon as its block is streamed, before the blocks
   * after it arrive (seen on CLI 2.1.328). So "only one call so far" proves nothing until the message is
   * complete, which only its `message_stop` stream event says. Stream events come only with `includePartialMessages`,
   * which `baseOptions` turns on; the run loop keeps them off the wire.
   */
  lone(id: string, withinMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const check = () => {
        if (!this.#ids.has(id)) return false
        if (this.#ids.size > 1 || this.#sibling(id)) return done(false), true
        const message = this.#messageOf.get(id)
        if (message === undefined || !this.#closed.has(message)) return false
        return done(true), true
      }
      const done = (v: boolean) => {
        clearTimeout(timer)
        this.#waiters.delete(wake)
        resolve(v)
      }
      const wake = () => void check()
      const timer = setTimeout(() => done(false), withinMs)
      timer.unref?.()
      if (!check()) this.#waiters.add(wake)
    })
  }
  get count() {
    return this.#ids.size
  }
  /** The turn's calls are this one call and nothing else, and its model message carried no other call. */
  only(id: string) {
    return this.#ids.size === 1 && this.#ids.has(id) && !this.#sibling(id)
  }
}
