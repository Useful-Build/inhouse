// The outbox's fixed times (N11). Read them through `timing()`, never as literals, so a test sees the same numbers the
// code uses.
const TIMING = Object.freeze({
  /**
   * From an approval to the start of its send (`send_at_ms`): none. An approval goes out at once, from the chat, the
   * Approvals page, a switch or a grant alike, with no Undo window (Wasim, 2026-12-11).
   */
  holdMs: 0,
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
   * send task is late, in backoff or quarantined: an OK is for now, not for whenever. What's left of a batch lapses the
   * same way once nothing of it was tried for this long (batch/send.ts `restTooOld`).
   */
  approvalMaxAgeMs: 10 * 60_000,
  /** The sweep runs this often. */
  sweepEveryMs: 60_000,
})

export type OutboxTiming = typeof TIMING

export const timing = (): OutboxTiming => TIMING
