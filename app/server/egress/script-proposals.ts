// The proposals leg of the egress's `/hub/` route: writes a `code_run` script proposed.
//
// 1. Admission first. Only while the brand has any write operation on in its ceiling (asks.ts `actionsOn`, read
//    now) or a trusted connection with a write tool the hub lists now (`mayPropose`; the run's start gives the `actions` server by the prompt's own, narrower word since M4-G: an enabled compiled
//    operation, or a listed connected write, prompt/connected.ts), BrandAgent admits the call:
//    an unused `mcp__apps__code_run` invocation of this live turn, by the main agent, with this input's hash. Only then
//    does the hub get `propose: true`. Not admitted (a helper's call, a run with no `actions`, a hand-made request, a
//    fenced turn): the call runs as a plain read, and a write in its script throws in the hub.
// 2. One admitted call, one stored set: BrandAgent keeps what the hub answered and the proposals once (the first write
//    wins, invocations.ts `keepScriptRun`). A replay of the call (the same call again: admission answers `replay`) reads
//    that set back and never asks the hub again; a replay with no set stored is refused, so the script never runs twice.
// 3. Then M3's paths, unchanged: each proposal goes through the outbox's `request` (the only way in), keyed
//    `<tool_use_id>#<n>` (store.ts `proposalKey`), so asking again after a crash between two inserts, or on a replay,
//    returns the rows already made and adds nothing. A kind whose records add up past the bulk threshold is collected
//    (store.ts `planScript`); the rest go one by one; a kind that never collects keeps five-then-`too_many_waiting`.
//    A proposal equal to an earlier one of the same set (the same tool and arguments) is asked once and answered with
//    the earlier one's outcome, so deciding the first can't let a replay add a card for the second.
//    Each proposal is resolved exactly as the same call from the model would be (its operation's entry, the hub's write
//    tools now for a connection's); nothing the hub or the script said is trusted. No proposal holds a wait.
// 4. Never toward an untrusted connection: a script never reached one, so a proposal naming one is refused here
//    too, whatever the hub listed.
// The agent reads each proposal's outcome in server words only (actions.ts), never connector output.
import { auditInputSha256 } from '../../shared/protocol/index.ts'
import type { Admitted, StoredScriptRun } from '../do/brand-agent/invocations.ts'
import { CODE_RUN_TOOL } from '../do/brand-agent/invocations.ts'
import { actionsOn, d1Reports, waiterGaveUp } from '../do/brand-agent/asks.ts'
import type { BrandAgentRpc } from '../do/brand-agent/ports.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { laterItemsWait } from '../outbox/batch/answer.ts'
import { itemState } from '../outbox/card.ts'
import { operationSwitchedOff, outboxFacts } from '../outbox/facts.ts'
import { operationForTool } from '../outbox/operations/index.ts'
import { withConsent, type McpCallArgs } from '../outbox/operations/mcp-tool-call.ts'
import { SEND_KIND, sendTaskId } from '../outbox/send-task.ts'
import { openOutbox, proposalKey, SCRIPT_PROPOSALS_MAX } from '../outbox/store.ts'
import { REFUSAL_TEXT } from '../outbox/words.ts'
import type { Proposed } from '../permissions/types.ts'
import type { ConnectionWriteTools, HubWriteTools } from '../do/brand-agent/write-tools.ts'
import { safeError } from '../safe-error.ts'
import { approverName, askerFor, cardFactsReader, connectedCall, connectedWrites, isFinal, itemWords, laterNoteFor, runOf, wordsFor, type ActionsRouteDeps } from './actions.ts'

/** The actions route's deps plus BrandAgent's stored sets. */
export type ScriptRouteDeps = Omit<ActionsRouteDeps, 'rpc'> & { rpc: ActionsRouteDeps['rpc'] & Pick<BrandAgentRpc, 'scriptRun' | 'keepScriptRun' | 'markScriptPlain' | 'noteFailedReads'> }

/** What the agent reads about its script's proposals (server words only). */
export const SCRIPT_WORDS = {
  /** A replay whose first try stored nothing (it failed, or is still running): it never runs the script again. */
  replayUnstored: 'This script call was already made and nothing from it is kept yet, so it did not run again. The first attempt may still be running: check Approvals before running it again.',
  /** A proposal equal to an earlier one of the same script (asked once). */
  sameAs: (n: number) => `Same as proposal ${n}.`,
  unknownTool: 'There is no such write tool, so nothing was asked or sent.',
  untrusted: "That tool isn't one Inhouse trusts with other tools' data, so a script can't propose a write to it. Nothing was asked or sent.",
  invalidArgs: 'The details of that write aren\'t valid, so nothing was asked or sent.',
  /** A proposal that only asks a tool for its input schema: a script proposes writes, and the tool itself answers that. */
  schemaAsk: "A script can't ask a tool for its input schema. Call the tool itself, outside a script, to read it, then propose the write with its real arguments. Nothing was asked or sent.",
  tooManyRecords: `The script proposed changes to more than ${SCRIPT_PROPOSALS_MAX.records} records in all, so none of them was asked or sent. Propose fewer at once.`,
  note: 'Writes the script proposed. None ran inside the script: each went to Inhouse\'s approvals like a write tool call, and its status says where it stands.',
} as const

/** Where one admitted script stands before the hub is asked. */
export type ScriptLeg =
  /** Not admitted: a plain read, without `propose`. */
  | { kind: 'plain' }
  /** Admitted, first time: ask the hub with `propose`, then keep its answer. */
  | { kind: 'fresh'; admitted: Admitted }
  /** Admitted before and its set stored: answered from it, the hub not asked. */
  | { kind: 'stored'; admitted: Admitted; run: StoredScriptRun }
  /** A replay with nothing stored: refused. */
  | { kind: 'refused'; text: string }

/**
 * Whether a script may propose a write now: an operation on the ceiling is on, or a trusted connection has a write tool
 * the hub lists now. One-door slice 4: a connected tool's write has no ceiling row, so its own listing stands for it
 * (before, its `mcp.tool.call` row did); a script never reaches an untrusted connection, so only a trusted one counts.
 * With no connection in the brand's copy the hub isn't asked: a plain read (`connectionRevs`). A connection switched
 * off for the turn's message doesn't count.
 */
async function mayPropose(d: ScriptRouteDeps, grant: RunGrant): Promise<boolean> {
  if (await actionsOn(d.db)) return true
  // The actions route's own list for the run: none of a connection switched off for the message.
  return (await connectedWrites(d, runOf(grant))).connections.some(c => c.trusted && c.writeTools.length > 0)
}

/** Step 1 and the replay half of step 2. */
export async function scriptLeg(grant: RunGrant, args: Record<string, unknown>, d: ScriptRouteDeps): Promise<ScriptLeg> {
  const inputSha256 = await auditInputSha256(args)
  if (!(await mayPropose(d, grant))) {
    // A read, and recorded as one before it runs: it can never be admitted later, and a turn a rollout cut can run
    // again (it called no write). Unmarked, the call still counts as a write: the safe side. So a mark that throws (the
    // object resetting in a rollout) is logged and the read goes on: the script runs without `propose` either way.
    try {
      if (!(await d.rpc.markScriptPlain(grant.turnId, inputSha256))) d.log({ event: 'script_plain_unmarked', turnId: grant.turnId })
    } catch (err) {
      d.log({ event: 'script_plain_unmarked', turnId: grant.turnId, error: safeError(err) })
    }
    return { kind: 'plain' }
  }
  const admitted = await d.rpc.admitAction(grant.turnId, CODE_RUN_TOOL, inputSha256)
  if ('refused' in admitted) {
    d.log({ event: 'script_not_admitted', turnId: grant.turnId, why: admitted.refused })
    return { kind: 'plain' }
  }
  // The admitted turn is the grant's own (the token is the turn's); anything else is a bug, never a way in.
  if (admitted.turnId !== grant.turnId || admitted.chatId !== grant.chatId) throw new Error('hub: admission answered another turn')
  const stored = await d.rpc.scriptRun(admitted.turnId, admitted.toolUseId)
  if (stored) return { kind: 'stored', admitted, run: stored }
  if (admitted.replay) {
    d.log({ event: 'script_not_admitted', turnId: grant.turnId, why: 'replay_without_set' })
    return { kind: 'refused', text: SCRIPT_WORDS.replayUnstored }
  }
  return { kind: 'fresh', admitted }
}

/** Step 2: keeps the hub's answer once; the set that stands (an earlier write's, if one won). */
export async function keepScript(admitted: Admitted, run: StoredScriptRun, d: ScriptRouteDeps): Promise<StoredScriptRun> {
  const kept = await d.rpc.keepScriptRun(admitted.turnId, admitted.toolUseId, run)
  if (!kept) throw new Error('hub: an admitted script\'s set was not kept')
  return kept
}

/** One proposal's outcome, as the agent reads it. */
export type ProposalOutcome = { n: number; tool: string; status: string; message: string; approval_id?: string; item?: number }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Step 3 and 4: every proposal of the stored set through the outbox, in order. */
export async function requestProposals(
  grant: Pick<RunGrant, 'connectionsOff' | 'requestId'>, admitted: Admitted, proposals: StoredScriptRun['proposals'], d: ScriptRouteDeps,
): Promise<ProposalOutcome[]> {
  if (proposals.length > SCRIPT_PROPOSALS_MAX.proposals) throw new Error('hub: more proposals than a script may make')
  // The hub's word on accounts and connections, read once for this set (each request reads its facts through these).
  let accounts: ReturnType<typeof d.rpc.hubAccounts> | null = null
  const writes = new Map<string | undefined, Promise<HubWriteTools>>()
  // Each method named and called on `d.rpc` itself: in the product it is BrandAgent's Durable Object stub, which can't be
  // spread, and where every property read is a remote method, so `d.rpc.askNoted.bind` would be a call to a remote
  // `bind` (M4-E's AT13: the first proposal's card was made, then the set failed with `{"error":"internal"}`).
  const rpc: ScriptRouteDeps['rpc'] = {
    admitAction: (...a) => d.rpc.admitAction(...a), scriptRun: (...a) => d.rpc.scriptRun(...a), keepScriptRun: (...a) => d.rpc.keepScriptRun(...a),
    markScriptPlain: (...a) => d.rpc.markScriptPlain(...a), noteFailedReads: (...a) => d.rpc.noteFailedReads(...a),
    askNoted: (...a) => d.rpc.askNoted(...a), beginAskWait: (...a) => d.rpc.beginAskWait(...a), endAskWait: (...a) => d.rpc.endAskWait(...a),
    askTurnLive: (...a) => d.rpc.askTurnLive(...a), actionChanged: (...a) => d.rpc.actionChanged(...a), poke: (...a) => d.rpc.poke(...a),
    cardFacts: (...a) => d.rpc.cardFacts(...a), takeQuote: (...a) => d.rpc.takeQuote(...a),
    hubAccounts: () => (accounts ??= d.rpc.hubAccounts()),
    // Every proposal of the set is the same run's, so the one acting member's list of a connection stands for all of them.
    writeTools: (acting, only) => {
      const read = writes.get(only) ?? d.rpc.writeTools(acting, only)
      writes.set(only, read)
      return read
    },
  }
  const once: ScriptRouteDeps = { ...d, rpc }

  const outcomes: (ProposalOutcome | null)[] = proposals.map(() => null)
  const asked: { i: number; proposed: Proposed }[] = []
  const connections = new Map<string, ConnectionWriteTools>()
  // The first proposal of each call its card carries (a connected tool's `confirm` set), canonical; later equal ones answer as it.
  const firstOf = new Map<string, number>()
  const sameAs = new Map<number, number>()
  for (const [i, p] of proposals.entries()) {
    const n = i + 1
    const refuse = (status: string, message: string) => { outcomes[i] = { n, tool: p.tool, status, message } }
    if (!isObject(p.args)) { refuse('refused', SCRIPT_WORDS.invalidArgs); continue }
    let proposed: Proposed
    let payload: string
    const operation = operationForTool(p.tool)
    if (operation) {
      const off = await operationSwitchedOff(operation, () => rpc.hubAccounts(), grant.connectionsOff)
      if (off !== null) { refuse('refused', off); continue }
      proposed = { operation, args: p.args }
      payload = await auditInputSha256(proposed)
    } else {
      // The grant's switched-off connections too: a script's proposal to one is refused here whatever the hub did.
      const run = { ownerId: admitted.ownerId, chatId: admitted.chatId, ...(grant.connectionsOff !== undefined ? { connectionsOff: grant.connectionsOff } : {}) }
      const c = await connectedCall(once, run, p.tool, p.args)
      if (!c) { refuse('refused', SCRIPT_WORDS.unknownTool); continue }
      if ('refused' in c) { refuse('refused', c.refused.content[0]!.text); continue }
      if ('described' in c) { refuse('refused', SCRIPT_WORDS.schemaAsk); continue }
      if (!c.target.trusted) { refuse('refused', SCRIPT_WORDS.untrusted); continue }
      connections.set(c.target.accountId, c.target)
      proposed = c.proposed
      // A script's proposal always makes a card, so a connected tool's `confirm` switch is set as the outbox sets it.
      const tool = c.target.writeTools.find(t => t.hubName === p.tool)
      if (tool === undefined) throw new Error('hub: a connected proposal names a tool its connection no longer lists')
      const args = c.proposed.args as { arguments: McpCallArgs['arguments'] }
      payload = await auditInputSha256({ ...c.proposed, args: { ...c.proposed.args, arguments: withConsent(tool.inputSchema, args.arguments) } })
    }
    const earlier = firstOf.get(payload)
    if (earlier !== undefined) { sameAs.set(i, earlier); continue }
    firstOf.set(payload, i)
    asked.push({ i, proposed })
  }

  const port = openOutbox({
    // The turn's request id on the outbox rows a script proposes (a fresh one for a turn no request sent).
    db: d.db, requestId: grant.requestId ?? d.requestId(), now: d.now,
    facts: outboxFacts({
      // A set of connected writes alone needs no built-in account (actions.ts `callAction`).
      db: d.db, hubAccounts: async () => (asked.every(a => a.proposed.operation === 'mcp.tool.call') ? [] : rpc.hubAccounts()), cardFacts: cardFactsReader(rpc),
      ...(connections.size > 0 ? { connections: async () => [...connections.values()], takeQuote: (turnId, key) => rpc.takeQuote(turnId, key) } : {}),
    }),
    turnLive: turnId => rpc.askTurnLive(turnId),
    schedule: (actionId, atMs) => rpc.poke({ kind: SEND_KIND, id: sendTaskId(actionId), dueAtMs: atMs }),
  })
  const plan = await port.planScript(asked.map(a => a.proposed))
  const answerSame = (): ProposalOutcome[] => {
    for (const [i, first] of sameAs) {
      const o = outcomes[first]!
      outcomes[i] = { ...o, n: i + 1, message: `${SCRIPT_WORDS.sameAs(first + 1)} ${o.message}` }
    }
    return outcomes as ProposalOutcome[]
  }
  // The records cap counts every proposal, the equal ones too (each is a write the script asked for).
  const sameRecords = [...sameAs.values()].map(first => asked.findIndex(a => a.i === first)).filter(k => k >= 0)
  const records = plan.records + (sameRecords.length > 0 ? (await port.planScript(sameRecords.map(k => asked[k]!.proposed))).records : 0)
  if (records > SCRIPT_PROPOSALS_MAX.records) {
    for (const a of asked) outcomes[a.i] = { n: a.i + 1, tool: proposals[a.i]!.tool, status: 'refused', message: SCRIPT_WORDS.tooManyRecords }
    d.log({ event: 'script_proposals_refused', turnId: admitted.turnId, why: 'too_many_records' })
    return answerSame()
  }

  const who = await askerFor(d.db, admitted)
  const store = d1Reports(d.db)
  const noted = new Set<string>()
  for (const [k, a] of asked.entries()) {
    const n = a.i + 1
    const tool = proposals[a.i]!.tool
    // The person may stop the turn part way through the set: what it hasn't asked for by then is no longer wanted.
    if (!(await rpc.askTurnLive(admitted.turnId))) {
      for (const left of asked.slice(k)) outcomes[left.i] = { n: left.i + 1, tool: proposals[left.i]!.tool, status: 'refused', message: REFUSAL_TEXT.turn_over }
      d.log({ event: 'script_proposals_refused', turnId: admitted.turnId, why: 'turn_over' })
      break
    }
    const r = await port.request(
      {
        asker: who.asker, origin: who.origin, routine: who.routine, chatId: admitted.chatId, nowMs: d.now(), jobId: admitted.jobId,
        invocation: { runId: admitted.runId, turnId: admitted.turnId, toolUseId: proposalKey(admitted.toolUseId, n) },
      },
      a.proposed,
      // A connected write's switch never runs a script's proposal: it's a card (decision 0033, kept guard 9).
      { mode: 'tool', script: true, ...(plan.collect[k] ? { collect: true as const } : {}) },
    )
    if (r.outcome === 'refused') {
      outcomes[a.i] = { n, tool, status: 'refused', message: r.text }
      continue
    }
    const action = r.action
    // No proposal holds a wait: its result comes later, as a job's call's does. Once per action.
    if (!noted.has(action.id)) {
      noted.add(action.id)
      await rpc.askNoted(admitted.turnId, action.id)
      if (!isFinal(action.state)) {
        await waiterGaveUp(store, action.id, false)
        await rpc.actionChanged(action.id)
      }
    }
    const name = await approverName(d.db, action)
    const laterWait = await laterItemsWait(d.db, action, d.now())
    const later = laterNoteFor(action, admitted.chatId)
    if (r.outcome === 'collected') {
      const state = itemState(r.item, action)
      outcomes[a.i] = { n, tool, status: state, message: `${itemWords(r.item, action, name, laterWait)}${isFinal(state) || later === undefined ? '' : ` ${later}`}`, approval_id: action.id, item: r.item.n }
      continue
    }
    outcomes[a.i] = { n, tool, status: action.state, message: `${wordsFor(action, name, laterWait)}${isFinal(action.state) || later === undefined ? '' : ` ${later}`}`, approval_id: action.id }
  }
  d.log({ event: 'script_proposals', turnId: admitted.turnId, proposals: proposals.length, asked: asked.length })
  return answerSame()
}
