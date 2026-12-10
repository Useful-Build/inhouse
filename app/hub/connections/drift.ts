// The call's two drift hooks, filled into connections/hooks.ts:
//
// `beforeCall` is part of call.ts's last check: synchronous, run at the start, after every await and on every hop right
// before the send, with no await between it and the send. A read or a write passes only when, in the record read now:
// - the tool is in the snapshot and confirmed for exactly this kind (`read`, or for a write `write` or `ask`, and a
//   `switch` write only `write`: `writeModeRefusal`; `new` and `off` never run);
// - it isn't hidden (`changed`, `gone`, `rejected`) and its hash is the confirmed one (call.ts's fence already holds the
//   generation, `policyRev`, state and pause it started from). A list that updates a
//   confirmed tool moves its confirm to the new hash (snapshot.ts `nextTools`), so an update never stops it here;
// - a write's pinned hash (`expect.defHash`) is not compared: a write a person approved, or a tool On sent, is of the
//   tool, not of its text (decision 0033 as amended on 2026-12-10), so an update meanwhile doesn't refuse it. Its
//   generation and `policyRev` pins still hold (call.ts);
// - a script's read (`trustedOnly`) is to a connection that is trusted now (an untrusted one isn't in
//   a script's `tools`, so it answers as unknown there);
// - on a built connector, a read is of a tool its code marks `read` (the mark is the floor; it is hashed too);
// - the stored list is fresh, or is the list this call started on or a newer one, with no failure since (`refreshed`,
//   within 30 s of that list's freshness: snapshot.ts `callFresh`). A stale list blocks every other call
//   (`upstream_unavailable`).
// A list always passes: it is how the snapshot is refreshed.
//
// `afterCall` stores what a call learned, under the call's own fence (`commit`, one synchronous step, nothing written when
// the record moved meanwhile):
// - a list that answered whole: the new snapshot (snapshot.ts `withList`; only a complete list ever replaces it, and
//   never one older than the list stored now). The list answers ok only when it was stored: a store the fence refused
//   is `definition_changed`, `sent: 'no'`, so no caller takes it for a fresh list;
// - a list that failed: the failure only (snapshot.ts `listFailed`): no tool changes, nothing is marked `gone`; and only
//   when the stored list is still the one it started from (a late failure never lands on a newer list);
// - a call answered `HeaderMismatch` (`definition_changed` after a request left): the list is marked incomplete, so the
//   next call refreshes first. The answer itself is returned as it came.
// An unknown-tool answer (JSON-RPC -32602) can't be told from any other refused call through the SDK's mapping
// (`upstream_rejected`), so it doesn't trigger a refresh here; the 2026-07-28 server answers a changed tool with
// `HeaderMismatch` first, and the list's own `ttlMs` bounds how long a stale definition is used.
import type { HubErrorCode } from '../index/contract'
import { hubError } from '../index/errors'
import type { AfterCallContext, BeforeCallContext } from './hooks'
import type { CallResult } from './call'
import { freshForCall, listFailed, listRefused, markedStale, readList, withList } from './snapshot'
import { isWriteMode, readStampDue, type ConnectionToolRecord } from './record'
import { loadManifests } from '../connectors/mcp/manifests/index'
import { manifestOf } from './defaults'

/**
 * A write's mode against what let it out: `switch` only while the tool is On (`write`), `approval` while it is On or Ask
 * each time (`ask`). A mode flipped during the hold bumps `policyRev` too (snapshot.ts `confirmed`), so the fence stops it
 * first; this is the rule itself, at every last check.
 */
export function writeModeRefusal(mode: ConnectionToolRecord['mode'], authority: 'switch' | 'approval'): HubErrorCode | null {
  if (!isWriteMode(mode)) return 'unknown_tool'
  return authority === 'switch' && mode !== 'write' ? 'write_refused' : null
}

export function driftBeforeCall(ctx: BeforeCallContext): HubErrorCode | null {
  const { record: r, request: req } = ctx
  if (req.kind === 'list') return null
  // A script reaches only a trusted connection; a trust flip lands here at the next last check.
  if (req.kind === 'read' && req.trustedOnly === true && !r.trusted) return 'unknown_tool'
  const t = r.tools.find(x => x.name === req.tool)
  // Not in the snapshot, or not confirmed for this kind: as if it weren't there (nothing lists it).
  if (!t) return 'unknown_tool'
  if (req.kind === 'write') {
    const why = writeModeRefusal(t.mode, req.expect.authority)
    if (why !== null) return why
  } else if (t.mode !== req.kind) return 'unknown_tool'
  if (t.hidden !== null || t.confirmedHash !== t.defHash) return 'definition_changed'
  // A built connector's mark is the floor (snapshot.ts `confirmed` holds it at the confirm): a read of a tool its code
  // doesn't mark `read` never runs, whatever the stored mode says.
  if (req.kind === 'read' && r.binding.transport === 'connector' && t.readOnlyHint !== true) return 'write_refused'
  if (!freshForCall(r, req.refreshed, ctx.nowMs)) return 'upstream_unavailable'
  return null
}

export async function driftAfterCall(ctx: AfterCallContext): Promise<CallResult> {
  const { request: req, result } = ctx
  if (req.kind === 'list') {
    if (result.ok && result.value.kind === 'list') {
      const list = result.value
      // A script's refresh read the list whether or not it is stored: each failure below keeps its bytes.
      const read = list.bytes !== undefined ? { bytes: list.bytes } : {}
      // Hashing is async; the commit isn't, so every tool is hashed and judged first.
      let listed: Awaited<ReturnType<typeof readList>>
      try {
        listed = await readList(list, ctx.record.binding.transport === 'connector')
      } catch {
        // Defence only (readList judges what it can't read as rejected): a list that can't be read is a failed one, and
        // answers so, never as a list a caller could take for stored.
        ctx.commit(r => listRefused(r, 'internal', ctx.nowMs))
        return { ok: false, error: hubError('internal', 'list_unreadable'), sent: 'no', ...read }
      }
      // A reviewed server's fixed arguments are left out of the schemas stored (call.ts already left its hidden tools out).
      const manifest = manifestOf(ctx.record, await loadManifests())
      // The list answers ok only when this call stored it: a change that broke the fence meanwhile (a confirm, a pause,
      // a new generation) stored nothing, and a list that couldn't be stored is the failure it recorded.
      let failed: HubErrorCode | null = null
      const committed = ctx.commit(r => {
        const next = withList(r, listed, list, ctx.nowMs, manifest)
        if (next.lastError !== null && next.lastError !== r.lastError) failed = next.lastError.code
        return next
      })
      if (!committed) return { ok: false, error: hubError('definition_changed', 'list_not_stored'), sent: 'no', ...read }
      // A script's refresh whose list was read whole but can't be held (its confirmed tools outgrew the snapshot) is the server's
      // list refused, never "too large for the script's budget": the script isn't spent by it (codemode/api.ts).
      if (failed === 'result_too_large' && req.budget !== undefined) return { ok: false, error: hubError('upstream_rejected', 'list_not_stored'), sent: 'no', ...read }
      if (failed) return { ok: false, error: hubError(failed), sent: 'no', ...read }
    } else if (!result.ok && req.budget === undefined) {
      // A script's refresh (`budget`) may fail on the script's own budget: that says nothing about the server, so
      // it never marks the list failed or the connection `unavailable`.
      // Only on the list this one started from: a failure that lands after another call stored a newer list
      // says nothing about that list, and must not mark it failed or the connection `unavailable`.
      const startedOn = ctx.record.list?.fetchedAtMs ?? null
      ctx.commit(r => ((r.list?.fetchedAtMs ?? null) === startedOn ? listFailed(r, result.error.code, ctx.nowMs) : r))
    }
    return result
  }
  // Only an answer from the server (a request left: `sent: 'unknown'`) marks the list stale; our own last check's
  // refusal is about the record, not the server.
  if (!result.ok && result.error.code === 'definition_changed' && result.sent === 'unknown') ctx.commitSameGeneration(markedStale)
  // A read the server answered (its own error answer isn't one) is the connection's last read: stamped at most once a
  // step, so a busy connection isn't written to on every call.
  if (req.kind === 'read' && result.ok && result.value.kind === 'read' && result.value.isError !== true && readStampDue(ctx.record, ctx.nowMs)) {
    ctx.commitSameGeneration(r => ({ ...r, lastReadAtMs: ctx.nowMs }))
  }
  return result
}
