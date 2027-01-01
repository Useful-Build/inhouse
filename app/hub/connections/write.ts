// The MCP write call and confirmed write-tool listing: fills `connectionHooks.write`,
// `methodHooks.listWriteTools` and `objectOps.writeTools` in connections/hooks.ts.
//
// - `writeTool`: runs after connectionCall's start check, credential fetch, destination check and `beforeCall` (drift.ts),
//   re-checks the pins against the record, and calls `ctx.send()` at most once. No retry, no auth replay, no
//   `requestState` follow-up, no resend after a restart. `sent: 'no'` only when no `tools/call` POST left the hub; every
//   non-clean outcome after the POST left is `sent: 'unknown'`. A legacy (2025-11-25) write starts its own session
//   (`sdkCallTool` with `mode: 'write', session: null`).
// - `writeResultOf`: maps a `CallResult` to a `WriteResult` with a safe ref (`"<hubName> ran"`, or
//   `"<hubName> answered with an error"` for a tool that ran and said so) and the server's text parts and
//   `structuredContent`, cut as a read's answer is (128 KB and the leak check's tokens), as outside data. A cut answer
//   has our note on what was left out after the server's text. The media the answer names rides beside it, as its
//   links do.
// - `listWriteToolsMethod` / `writeToolsOp`: reads every confirmed write tool (On or Ask each time) of every live, unpaused connection from
//   its stored snapshot (never calls upstream). Tolerates missing or broken connections without failing the list, and
//   keeps every connection together within one answer's room (list-budget.ts: past it, a connection's tools are cut).
//
// Protocol rules: MCP 2026-07-28 (streamable-http, server/tools, basic/patterns/mrtr) and 2025-11-25 (session management),
// via @modelcontextprotocol/client 2.4.0 behind connectors/mcp/sdk.ts.
import { z } from 'zod'
import { WRITE_RESULT_MAX_BYTES, type HubResult, type ListWriteToolsResult, type WriteResult, type WriteToolInfo } from '../index/contract'
import { err, hubError, ok } from '../index/errors'
import { log } from '../index/log'
import { WriteToolInfoSchema } from '../index/schemas'
import { settledAnswer } from '../../shared/rpc-answer'
import type { CallResult } from './call'
import type { MethodHookContext, ObjectOpContext, WriteContext } from './hooks'
import { pinHolds, type ConnectionRecord } from './record'
import { callable, classedRead } from './snapshot'
import { manifestOf, shownNow } from './defaults'
import { callsOf, isBulk, isUncounted, loadManifests, reviewsTool, spendOf } from '../connectors/mcp/manifests/index'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { writeModeRefusal } from './drift'
import { cutConnectionAnswer } from '../registry/cut'
import { beforeListDeadline, LIST_TIMED_OUT, withinListRoom } from './list-budget'

/** Object operation name registered under `objectOps` in hooks.ts. */
export const WRITE_TOOLS = 'writeTools'

const WriteToolListSchema = z.array(WriteToolInfoSchema)

/**
 * The `connectionHooks.write` hook: one `tools/call` POST, never retried.
 * When called through `connectionCall`, `call.ts` (`startRefusal`) and `driftBeforeCall` have already checked `record`;
 * the pre-checks here guard direct callers only. Any unexpected throw from `ctx.send()` is logged with a fixed code and
 * returned as `sent: 'unknown'`.
 */
export async function writeTool(ctx: WriteContext): Promise<CallResult> {
  const { record: r, request: req } = ctx
  if (r.paused) return { ok: false, error: hubError('paused'), sent: 'no' }
  if (r.state !== 'live') return { ok: false, error: hubError('not_configured'), sent: 'no' }
  if (req.expect.generation !== r.generation || !pinHolds(r, req.tool, req.expect.policyRev)) {
    return { ok: false, error: hubError('definition_changed'), sent: 'no' }
  }
  const tool = r.tools.find(t => t.name === req.tool)
  if (!tool) return { ok: false, error: hubError('unknown_tool'), sent: 'no' }
  const mode = writeModeRefusal(tool.mode, req.expect.authority)
  if (mode !== null) return { ok: false, error: hubError(mode), sent: 'no' }
  if (!callable(tool, 'write')) {
    return { ok: false, error: hubError('definition_changed'), sent: 'no' }
  }
  try {
    return await ctx.send()
  } catch {
    log('hub_internal', { accountId: r.accountId, code: 'write_send_threw' })
    return { ok: false, error: hubError('internal'), sent: 'unknown' }
  }
}

/** Our words after a cut write answer: what was left out, said by us rather than written into the server's text. */
export const WRITE_CUT_NOTE = (moreBytes: number): string => `Inhouse cut this answer because it was too long: ${moreBytes} more ${moreBytes === 1 ? 'byte was' : 'bytes were'} left out.`
const CUT_NOTE_MAX_BYTES = new TextEncoder().encode(`\n\n${WRITE_CUT_NOTE(Number.MAX_SAFE_INTEGER)}`).byteLength

/**
 * Converts a `connectionCall` write outcome into a `WriteResult`: `ref` is ours (`"<hubName> ran"`), and `result` is the
 * server's answer as a read's is kept (registry/cut.ts `cutConnectionAnswer`: within `WRITE_RESULT_MAX_BYTES` and the
 * leak check's tokens, past them cut with `cutBytes` saying how much was left out, never refused): its text parts
 * and its `structuredContent` as JSON (unless a text part already is that JSON), joined by a blank line, and after
 * our note when it was cut. Absent when it sent neither. The answer went out already, so one that can't be cut at all
 * keeps the ref alone. The result is outside data: the product hands it to the waiting turn only, framed as such
 * (contract.ts `WriteResult`).
 */
export function writeResultOf(hubName: string, call: CallResult): WriteResult {
  if (!call.ok) return { ok: false, error: call.error, sent: call.sent }
  if (call.value.kind !== 'write') return { ok: false, error: hubError('internal'), sent: 'unknown' }
  // A tool that ran and answered with an error of its own went out and was answered: the ref says so in our words, the
  // result carries the mark, and its text reaches the waiting turn as any result does. Never `sent: 'unknown'`: nothing
  // about it is unclear.
  const ref = call.value.isError ? `${hubName} answered with an error` : `${hubName} ran`
  const mark = call.value.isError ? { isError: true as const } : {}
  // The answer's tool links ride beside the result, never in it, so a cut or an empty result keeps them.
  const links = call.value.links !== undefined ? { links: call.value.links } : {}
  const media = { ...(call.value.media !== undefined ? { media: call.value.media } : {}), ...(call.value.pictures !== undefined ? { pictures: call.value.pictures } : {}) }
  const texts = call.value.result.content.filter(c => c.type === 'text').map(c => c.text)
  // A text part that already is the structuredContent's JSON (the spec's echo for older clients) stands for it, so the
  // cut sees the answer once and a duplicate never takes room under the cap.
  const structured = call.value.structured
  const echoed = structured !== undefined && texts.includes(JSON.stringify(structured))
  const answer = { texts, ...(structured !== undefined && !echoed ? { structuredContent: structured } : {}), dropped: 0 }
  let cut = cutConnectionAnswer(answer, WRITE_RESULT_MAX_BYTES)
  if (cut === null) return { ok: true, value: { ref, ...mark, ...links, ...media } }
  let note = ''
  if (cut.cutBytes !== undefined) {
    // The note stands after the server's text, so the cut leaves room for its longest form.
    cut = cutConnectionAnswer(answer, WRITE_RESULT_MAX_BYTES - CUT_NOTE_MAX_BYTES)
    if (cut === null) return { ok: true, value: { ref, ...mark, ...links, ...media } }
    note = cut.cutBytes !== undefined ? `\n\n${WRITE_CUT_NOTE(cut.cutBytes)}` : ''
  }
  const parts = cut.structuredContent !== undefined ? [...cut.texts, JSON.stringify(cut.structuredContent)] : cut.texts
  const text = `${parts.join('\n\n')}${note}`
  // The cut bounds the answer's JSON, the joined text is no longer than that, and the note has its reserved room.
  return { ok: true, value: { ref, ...(text !== '' ? { result: text } : {}), ...mark, ...links, ...media } }
}

/** Whether an input schema names this argument at its top level. */
function declares(schema: Record<string, unknown>, arg: string): boolean {
  const props = schema.properties
  return typeof props === 'object' && props !== null && Object.hasOwn(props, arg)
}

/** Confirmed, unhidden `write` tools of one live, unpaused connection, from its stored snapshot (never calls upstream). */
export function writeToolsOf(r: ConnectionRecord, manifest: McpManifest | null = null): WriteToolInfo[] {
  if (!r.listed || r.paused || r.state !== 'live') return []
  const out: WriteToolInfo[] = []
  for (const t of r.tools) {
    if (!callable(t, 'write')) continue
    const spend = spendOf(manifest, t.name)
    // Only for a tool that takes the two arguments the review reads: a key the model adds beside them must never pick the card's title.
    const said = callsOf(manifest, t.name)
    const calls = said !== null && declares(t.inputSchema, said.by) && declares(t.inputSchema, said.inside) ? said : null
    // The quote's read by the name the agent calls, which is what the product knows a read by.
    const quotedBy = spend?.quotedBy === undefined ? undefined : r.tools.find(x => x.name === spend.quotedBy)?.hubName
    // Only a class Inhouse vouches for, a reviewed manifest's or our own connector's: a server's own hint could pass a
    // write off as a read, and its card would lose "Can't be taken back".
    const reads = classedRead(manifest, t) || (r.binding.transport === 'connector' && t.readOnlyHint === true)
    out.push({
      accountId: r.accountId,
      name: t.name,
      hubName: t.hubName,
      description: t.description,
      inputSchema: structuredClone(t.inputSchema),
      defHash: t.defHash,
      generation: r.generation,
      policyRev: r.policyRev,
      trusted: r.trusted,
      mode: t.mode === 'write' ? 'write' : 'ask',
      ...(reads ? { reads: true as const } : {}),
      ...(reviewsTool(manifest, t.name) ? { reviewed: true as const } : {}),
      ...(calls !== null ? { calls } : {}),
      ...(isBulk(manifest, t.name) ? { bulk: true as const } : {}),
      ...(isUncounted(manifest, t.name) ? { uncounted: true as const } : {}),
      ...(spend !== null ? { spends: { makes: spend.makes, ...(quotedBy !== undefined ? { quotedBy } : {}), ...(spend.money ? { money: true as const } : {}), ...(spend.billed ? { billed: true as const } : {}), ...(spend.maybe ? { maybe: true as const } : {}) } } : {}),
    })
  }
  return out
}

/** Object op (`objectOps.writeTools`): returns this connection's confirmed write tools from its stored snapshot. */
export async function writeToolsOp(ctx: ObjectOpContext): Promise<HubResult<WriteToolInfo[]>> {
  const r = await shownNow(ctx)
  if (!r) return err('unknown_tool')
  return ok(writeToolsOf(r, manifestOf(r, await loadManifests())))
}

/**
 * Gateway hook (`methodHooks.listWriteTools`): every confirmed `write` tool across all live, unpaused connections.
 * Never calls upstream; skips missing, broken or hung connections without failing the list, and says `partial` when
 * one it skipped could have had tools (contract.ts `ListWriteToolsResult`). `only`: that listed connection alone.
 */
export async function listWriteToolsMethod(ctx: MethodHookContext, as?: string, only?: string): Promise<ListWriteToolsResult> {
  const listed = await settledAnswer(ctx.deps.index().indexList())
  if (!listed.ok) return listed
  let short = false
  const skipped = (accountId: string, code: string): WriteToolInfo[] => {
    log('hub_internal', { accountId, code })
    short = true
    return []
  }
  const readOne = async (accountId: string): Promise<WriteToolInfo[]> => {
    try {
      // As the run's acting member: someone else's personal connection answers `unknown_tool`, left out quietly. One
      // that hasn't answered by the list's deadline is left out too (list-budget.ts LIST_DEADLINE_MS).
      const answer = await beforeListDeadline(settledAnswer(ctx.deps.object(accountId).connectionOp(accountId, WRITE_TOOLS, {}, as)))
      if (answer === LIST_TIMED_OUT) return skipped(accountId, 'write_tools_timeout')
      if (!answer.ok) {
        if (answer.error.code === 'unknown_tool' || answer.error.code === 'not_configured') return []
        return skipped(accountId, `write_tools_${answer.error.code}`)
      }
      const parsed = WriteToolListSchema.safeParse(answer.value)
      if (!parsed.success) return skipped(accountId, 'write_tools_answer')
      return parsed.data
    } catch {
      return skipped(accountId, 'write_tools_internal')
    }
  }
  const asked = only === undefined ? listed.value : listed.value.filter(e => e.accountId === only)
  const perConnection = await Promise.all(asked.map(e => readOne(e.accountId)))
  // Every connection together within one answer's room (list-budget.ts): one past it is listed cut, never left out.
  return { ok: true, value: withinListRoom(perConnection), ...(short ? { partial: true as const } : {}) }
}
