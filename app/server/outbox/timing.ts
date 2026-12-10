// The outbox's fixed times (N11). Read them through `timing()`, never as literals, so a test sees the same numbers the
// code uses.
import type { AnswerFrom } from '../../shared/contract/actions.ts'

const TIMING = Object.freeze({
  /** Undo works this long after an approval; the send may start once it's over (`send_at_ms`). */
  holdMs: 10_000,
  /**
   * The hold of an approval given on the card in its chat (`AnswerFrom` 'chat'): shorter, since a chat waits on it and
   * its Undo is in view right there. Every other approval (Approvals, a switch, a grant) holds `holdMs`.
   */
  chatHoldMs: 5_000,
  /** An approved row still unclaimed this long after `send_at_ms` lost its task: the sweep schedules it again. */
  lostTaskMs: 30_000,
  /**
   * The longest the dispatcher waits for the hub's answer. Past it the result is unclear: "Needs a check" (a sure answer
   * that lands later still settles it). It covers a connected write on a fresh list: a 2025 server's handshake (20 s) and
   * its `tools/call` (60 s, hub/oauth/http.ts `MCP_CALL_TIMEOUT_MS`), with a margin for the address check and a sign-in's
   * renewal. A write that must list the tools again first can take longer, and then reads as a check.
   */
  hubTimeoutMs: 90_000,
  /**
   * How long a send holds BrandAgent's task pass: a hub call still out after this hands the pass back and finishes in the
   * background (dispatch.ts), so one slow connected write can't keep every other due task of the brand waiting for up to
   * `hubTimeoutMs`. Below the pass's own 10 s limit, above what an ordinary write takes.
   */
  detachSendMs: 5_000,
  /**
   * A row still `sending` this long after its claim is unclear: the sweep moves it to "Needs a check". The hub's wait
   * and a minute for the claim, the permit and the result's write (the permit window is this less `hubTimeoutMs`).
   */
  staleSendingMs: 150_000,
  /** An unanswered card expires after this long. */
  expiresMs: 7 * 86_400_000,
  /**
   * An approval not claimed this long after it was given lapses back to waiting (the orchestrator's cap), whether its
   * send task is late, in backoff or quarantined: an OK is for now, not for whenever.
   */
  approvalMaxAgeMs: 10 * 60_000,
  /** The sweep runs this often. */
  sweepEveryMs: 60_000,
})

export type OutboxTiming = typeof TIMING

export const timing = (): OutboxTiming => TIMING

/** An answer's hold: the chat card's when it was given there, the full one otherwise (no `from` included). */
export const holdMsFor = (from: AnswerFrom | undefined): number => (from === 'chat' ? timing().chatHoldMs : timing().holdMs)
