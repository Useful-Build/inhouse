// The approval tools: `approval_request`, `approval_get`, `approval_list` and
// `approval_withdraw`, as the run's person (the chat's owner) and nobody else.
//  - `approval_request` goes through the outbox's `request` in `ask_only` mode: it only ever makes a card (or returns the
//    one already waiting). It never waits for the answer and never runs under a grant, so nothing goes out until the
//    person approves it. With no operation enabled in the ceiling (every deployable build) it is refused.
//  - `approval_get` and `approval_list` read only this person's own actions, never an admin's wider view; a routine's run,
//    what its routine asked for in any of its runs, without a connected tool's answer.
//  - `approval_withdraw` moves this chat's own `waiting` action to `withdrawn`.
// `approval_request` needs two things only the egress has: the hub's word on each account (pause, label) and the
// admission (this call bound to the main agent's own call in this turn). The egress wires both through the
// tool deps (`ToolDeps.approvals`, egress/actions.ts `approvalsWiring`); a call without that wiring is refused with a
// fixed text. A routine's run asks the routine's creator. Results are fixed texts plus ids and the card's own server
// words; the outbox's audit lines hold ids only. The one connector output: `approval_get` on a connected tool's call
// that went out carries that tool's own answer, framed as its data by the egress (`sentResult` in the wiring) and
// captured as that connection's, so a call approved after its turn stopped waiting still gets its answer read.
import { z } from 'zod'
import { ActionIdSchema, ActionStateSchema } from '../../../../shared/contract/actions.ts'
import type { ActionState } from '../../../../shared/contract/actions.ts'
import type { MemberRole } from '../../../../shared/contract/members.ts'
import type { Asker, RoutineRef } from '../../../permissions/types.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { first, stmt } from '../../../db/sql.ts'
import type { SqlValue } from '../../../db/sql.ts'
import { cardsOf, itemState } from '../../../outbox/card.ts'
import type { Viewer } from '../../../outbox/card.ts'
import { operationSwitchedOff, outboxFacts } from '../../../outbox/facts.ts'
import type { CardFactsReader } from '../../../outbox/detail.ts'
import type { HubAccountFacts } from '../../../outbox/facts.ts'
import { operationForTool } from '../../../outbox/operations/index.ts'
import { cardRows, stepsOfOne } from '../../../outbox/group/read.ts'
import { openOutbox } from '../../../outbox/store.ts'
import type { OutboxActionRow } from '../../../outbox/types.ts'
import { batchMissed } from '../../../outbox/batch/answer.ts'
import { batchShortfall, failedWhyForAgent, partForAgent, REFUSAL_TEXT } from '../../../outbox/words.ts'
import { ROUTINE_CHATS } from '../../../routines/run-access.ts'
import { stepsWords } from '../../../prompt/steps.ts'
import { answer, fromConnection, refusal, tool, withOwnParts } from '../../server/tool.ts'
import type { InhouseToolName, OwnPart, ToolDeps, ToolHandler, ToolScope } from '../../server/tool.ts'
import { TEXT } from './words.ts'

/** The most approvals `approval_list` returns. */
export const LIST_MAX = 50

/**
 * `approval_request`'s input. No transforms: the parsed object is the call's input as the model sent it, so the
 * admission can hash it and match the runner's record of the call.
 */
const RequestInput = z.object({
  operation: z.string().min(1).max(64).describe('The name of the write tool this action would use, for example shopify_order_tag_add.'),
  args: z.record(z.string(), z.unknown()).describe("That write tool's arguments, exactly as you would pass them to it."),
}).strict()
export type ApprovalRequestInput = z.output<typeof RequestInput>

/** What `approval_request` needs from the egress (the egress builds it: egress/actions.ts `approvalsWiring`). */
export interface ApprovalsWiring {
  /** The hub's word on each connected account: paused and the label a person reads (outbox/facts.ts). */
  hubAccounts(): Promise<readonly HubAccountFacts[]>
  /**
   * The store's facts for the card's display-only rows (outbox/detail.ts). Absent: the
   * card shows its ids only. Never part of this tool's answer.
   */
  cardFacts?: CardFactsReader
  /**
   * The admission: binds this call to an unused call of `approval_request` by the main agent in this live turn, with
   * this input, and marks it used. Null refuses (a helper's call, a hand-made request, a replay with other arguments).
   * `jobId` is the job the turn belongs to, if any.
   */
  admit(scope: ToolScope, input: ApprovalRequestInput): Promise<{ toolUseId: string; jobId: string | null } | null>
  /**
   * A routine's run (`m_system`) asks the routine's creator, if still an active person; null for a system
   * routine (`decide` then refuses, `no_one_to_ask`). Absent: every routine run is refused.
   */
  routineAsker?(scope: ToolScope): Promise<Asker | null>
  /**
   * A routine's run's routine and its instruction digest, while it is live and unchanged since the run
   * started (egress/actions.ts `askerFor`); null otherwise. Absent: no routine call carries one, so none gets "Always
   * allow for this routine".
   */
  routineRef?(scope: ToolScope): Promise<RoutineRef | null>
  /** A card was made or found for this turn: its `ask` part and the chat's `action.updated`. */
  noted?(scope: ToolScope, actionId: string): Promise<void>
  /**
   * A connected tool's own answer to a call that went out, framed as that tool's data, the same envelope the waiting
   * turn reads (egress/actions.ts `sentResult`); null for any other row. Absent: `approval_get` carries no answer.
   */
  sentResult?(row: OutboxActionRow): Record<string, unknown> | null
}

/**
 * The tools never ask for a send. This is not the guard: the outbox's `request` turns a `run` into an `ask` under
 * `ask_only` (store.ts `decide`), and that clamp is what keeps an approval_request from being approved. The store logs and
 * swallows a failed schedule, and the sweep would still send an approved row, so throwing here only makes such a call
 * loud in the logs.
 */
const neverSchedules = async (actionId: string): Promise<void> => {
  throw new Error(`approval tools: asked to schedule a send for ${actionId}, which ask_only never approves`)
}

/** The run's person as an active member, or null. */
async function activePerson(db: D1Database, memberId: string): Promise<{ memberId: string; role: MemberRole } | null> {
  const row = await first<{ role: MemberRole }>(db, stmt("SELECT role FROM members WHERE id = ? AND kind = 'person' AND status = 'active'", memberId))
  return row ? { memberId, role: row.role } : null
}

/** A row's state as the person would see it now: a waiting card past its 7 days is expired, before the sweep says so. */
const stateOf = (row: OutboxActionRow, nowMs: number): ActionState =>
  row.state === 'waiting' && row.expires_at_ms <= nowMs ? 'expired' : row.state

/**
 * The stored states a filter reads. It's on the state the agent is shown: a waiting card past its 7 days that the sweep hasn't
 * moved yet is `expired`, so it's read with the stored `waiting` rows and kept under `expired`, never under `waiting`.
 */
const storedStates = (status: ActionState): ActionState[] => (status === 'expired' ? ['expired', 'waiting'] : [status])

/**
 * A sent call's answer is its connection's own only while that is still the one the call went to (not removed, at the
 * generation it was sent with): a removed or re-prepared connection's own tokens were dropped on purpose, and a new server
 * under the name must not take the old one's data as its own. Otherwise it's tainted, nobody's own.
 */
const stillThere = async (db: D1Database, row: Pick<OutboxActionRow, 'account_id' | 'account_gen'>): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt('SELECT 1 AS one FROM tool_connections WHERE account_id = ? AND generation = ? AND removed IS NULL', row.account_id, row.account_gen))) !== null

/** What the agent reads of a row only part of which was done, or null. A whole fix's row carries step 1's result: its steps say their own. */
const partly = async (db: D1Database, row: OutboxActionRow): Promise<string | null> => {
  if (row.group_id !== null) return null
  const part = partForAgent(row.state, row.result_json)
  if (part !== null) return TEXT.partly(row.id, part)
  const count = batchShortfall(row)
  if (count === null) return null
  return [TEXT.notAll(row.id, count), await batchMissed(db, row)].filter(t => t !== null).join(' ')
}

/** Why a failed action didn't go out, or null. A whole fix's row stands for step 1 only: each step says its own. */
const failedWhyOf = (row: OutboxActionRow): string | null => (row.state === 'failed' && row.group_id === null ? failedWhyForAgent(row) : null)

/** What the agent reads of where an action stands now, a failed one with why. */
const statusText = async (db: D1Database, row: OutboxActionRow, nowMs: number): Promise<string> =>
  [TEXT.status(row.id, stateOf(row, nowMs), row.approver_kind), failedWhyOf(row), row.state === 'needs_check' ? await batchMissed(db, row) : null].filter(t => t !== null).join(' ')

/** An action as the agent reads it: ids, the state and the card's own server words. Never the hub's result (`approval_get` adds it). */
async function view(db: D1Database, row: OutboxActionRow, scope: ToolScope) {
  const [card] = await cardsOf(db, [row], { memberId: row.asked_by, role: 'member' }, scope.nowMs)
  if (!card) throw new Error(`approval tools: no card for ${row.id}`)
  const why = failedWhyOf(row)
  return {
    approval_id: row.id,
    status: stateOf(row, scope.nowMs),
    title: card.title,
    lines: card.lines,
    tool: card.tool.label,
    records: card.records,
    asked: card.askedAt.iso,
    this_chat: row.chat_id === scope.chatId,
    ...(card.lapsed !== undefined ? { lapsed: card.lapsed } : {}),
    ...(card.changeNote !== undefined ? { change_note: card.changeNote } : {}),
    ...(card.partDone && card.result !== undefined ? { partly_done: card.result } : {}),
    ...(card.batch !== undefined ? { items: card.batch.itemCount } : {}),
    // Not `result`: that is a connected tool's own answer (`approval_get`).
    ...(card.batch !== undefined && (row.state === 'sent' || row.state === 'failed') && card.result !== undefined ? { outcome: card.result } : {}),
    ...(why !== null ? { why } : {}),
    ...(card.batch?.failedCount !== undefined ? { failed: card.batch.failedCount } : {}),
    ...(card.batch?.notRunCount !== undefined ? { not_run: card.batch.notRunCount } : {}),
    ...(card.steps !== undefined
      ? {
        steps: card.steps.items.map(s => ({
          step: s.n, status: s.state, title: s.title, lines: s.lines, ...(s.result !== undefined ? { result: s.result } : {}), ...(s.lapsed !== undefined ? { lapsed: s.lapsed } : {}),
        })),
      }
      : {}),
  }
}

/**
 * The outbox as this person reads it. The viewer is always given the member's view, whatever their role: an admin's
 * wider view of other people's cards belongs to Approvals, never to a chat's agent.
 */
function reader(deps: ToolDeps, scope: ToolScope) {
  const port = openOutbox({ db: deps.db, requestId: scope.requestId, now: () => scope.nowMs, schedule: neverSchedules })
  const viewer: Viewer = { memberId: scope.memberId, role: 'member' }
  // A routine's run acts as `m_system`, while its rows carry the routine's creator, who may ask for much else: it reads what
  // its own routine asked for, in this run or another, by the runs' chats.
  if (scope.memberId === SYSTEM_MEMBER_ID) {
    const chats = scope.othersRead ? { sql: '?', params: [scope.chatId] } : { sql: ROUTINE_CHATS, params: [scope.chatId, scope.chatId] }
    const where = ["origin = 'routine'", `chat_id IN (${chats.sql})`]
    const rows = (also: string, params: readonly SqlValue[], limit: number) => cardRows(deps.db, also === '' ? where : [...where, also], [...chats.params, ...params], limit)
    return {
      port,
      get: async (id: string) => (await rows('id = (SELECT COALESCE(group_id, id) FROM outbox_actions WHERE id = ?)', [id], 1))[0] ?? null,
      list: async (status: ActionState | undefined) => {
        const states = status === undefined ? [] : storedStates(status)
        return (await rows(states.length === 0 ? '' : `card_state IN (${states.map(() => '?').join(', ')})`, states, 200))
          .filter(r => status === undefined || stateOf(r, scope.nowMs) === status).slice(0, LIST_MAX)
      },
    }
  }
  const theirs = (row: OutboxActionRow) => row.asked_by === scope.memberId && (!scope.othersRead || row.chat_id === scope.chatId)
  const mine = (row: OutboxActionRow | null) => (row && theirs(row) ? row : null)
  return {
    port,
    get: async (id: string) => mine(await port.get(viewer, id)),
    list: async (status: ActionState | undefined) =>
      (await port.list(viewer, status ? { states: storedStates(status) } : {}))
        .filter(r => theirs(r) && (status === undefined || stateOf(r, scope.nowMs) === status))
        .slice(0, LIST_MAX),
  }
}

export function approvalHandlers(wiringOf: (deps: ToolDeps) => ApprovalsWiring | null): Partial<Record<InhouseToolName, ToolHandler>> {
  // A connected tool answers its asker alone. A routine's run isn't them, and others may read its report.
  const sentAnswer = (row: OutboxActionRow, scope: ToolScope, deps: ToolDeps) =>
    (scope.memberId === SYSTEM_MEMBER_ID ? null : wiringOf(deps)?.sentResult?.(row) ?? null)
  return {
    approval_request: tool({
      input: RequestInput,
      async call(a, scope, deps) {
        const wiring = wiringOf(deps)
        if (!wiring) return refusal('not_switched_on', TEXT.notSwitchedOn)
        const admitted = await wiring.admit(scope, a)
        if (!admitted) return refusal('not_admitted', TEXT.notAdmitted)
        const operation = operationForTool(a.operation)
        if (!operation) return refusal('unknown_operation', REFUSAL_TEXT.unknown_operation)
        // One hub read per call, so the switched-off check and the outbox always see the same accounts.
        let accounts: ReturnType<typeof wiring.hubAccounts> | null = null
        const hubAccounts = () => (accounts ??= wiring.hubAccounts())
        const off = await operationSwitchedOff(operation, hubAccounts, scope.connectionsOff)
        if (off !== null) return refusal('connection_off', off)
        // A routine's own run (`m_system`) asks the routine's creator; a system routine has no one: `decide` refuses
        // it (`no_one_to_ask`).
        const system = scope.memberId === SYSTEM_MEMBER_ID
        const asker = system ? (wiring.routineAsker ? await wiring.routineAsker(scope) : null) : await activePerson(deps.db, scope.memberId)
        if (!system && !asker) return refusal('no_one_to_ask', TEXT.noPerson)
        const port = openOutbox({
          db: deps.db, requestId: scope.requestId, now: () => scope.nowMs, schedule: neverSchedules,
          facts: outboxFacts({ db: deps.db, hubAccounts, ...(wiring.cardFacts ? { cardFacts: wiring.cardFacts } : {}) }),
        })
        const r = await port.request(
          {
            asker, origin: system ? 'routine' : admitted.jobId !== null ? 'job' : 'chat', chatId: scope.chatId, nowMs: scope.nowMs,
            routine: system && wiring.routineRef ? await wiring.routineRef(scope) : null,
            invocation: { runId: scope.runId, turnId: scope.turnId, toolUseId: admitted.toolUseId }, jobId: admitted.jobId,
          },
          { operation, args: a.args },
          { mode: 'ask_only' },
        )
        if (r.outcome !== 'refused') await wiring.noted?.(scope, r.action.id)
        switch (r.outcome) {
          case 'refused':
            return refusal(r.reason, r.text)
          case 'waiting':
            return answer(
              r.existing ? TEXT.alreadyWaiting(r.action.id) : r.action.approver_kind === 'admins' ? TEXT.madeForAdmins(r.action.id) : TEXT.made(r.action.id),
              { ...(await view(deps.db, r.action, scope)), created: !r.existing },
            )
          case 'existing':
            return answer(await partly(deps.db, r.action) ?? TEXT.replay(r.action.id, stateOf(r.action, scope.nowMs), r.action.approver_kind), { ...(await view(deps.db, r.action, scope)), created: false })
          case 'approved':
            // `ask_only` never runs (store.ts `decide`). Reaching here is a bug in the outbox: fail loud, never report a send.
            throw new Error(`approval_request: the outbox approved ${r.action.id} under ask_only`)
          case 'collected': {
            // The request joined one card other calls share. It's answered from its own item: its
            // state, never the card's (other calls' items are on it too).
            const state = itemState(r.item, r.action)
            const part = partForAgent(state, r.item.result_json)
            const text = part !== null ? TEXT.partly(r.action.id, part) : r.existing ? TEXT.replay(r.action.id, state, r.action.approver_kind) : TEXT.collected(r.action.id, r.item.n)
            return answer(text, { ...(await view(deps.db, r.action, scope)), status: state, item: r.item.n, created: !r.existing })
          }
        }
      },
    }),

    approval_get: tool({
      input: z.object({ approval_id: ActionIdSchema.describe('The approval_id approval_request or approval_list gave.') }).strict(),
      async call(a, scope, deps) {
        const row = await reader(deps, scope).get(a.approval_id)
        if (!row) return refusal('not_found', TEXT.notFound)
        const data = await view(deps.db, row, scope)
        if (row.group_id !== null) {
          // Each step's own answer from its connected tool, framed as that tool's. They may come from several connections, so
          // each is its own connection's, with the step as that connection was sent it, and never the others'.
          const steps = await stepsOfOne(deps.db, row.group_id)
          const answers: Record<string, unknown>[] = []
          const own: OwnPart[] = []
          for (const s of steps) {
            const got = sentAnswer(s, scope, deps)
            if (got === null) continue
            answers.push({ step: s.group_step, ...got })
            if (await stillThere(deps.db, s)) own.push({ accountId: s.account_id, text: JSON.stringify([data.steps?.find(v => v.step === s.group_step), got]) })
          }
          const ran = row.state === 'sent' || row.state === 'failed' || row.state === 'needs_check'
          const text = row.change_note !== null ? TEXT.changeAsked(row.id) : ran ? TEXT.steps(row.id, stepsWords(steps, null), answers.length > 0) : TEXT.status(row.id, stateOf(row, scope.nowMs), row.approver_kind)
          return withOwnParts(answer(text, { ...data, ...(answers.length > 0 ? { answers } : {}) }), own)
        }
        const result = sentAnswer(row, scope, deps)
        if (result === null) return answer(await partly(deps.db, row) ?? (row.change_note === null ? await statusText(deps.db, row, scope.nowMs) : TEXT.changeAsked(row.id)), data)
        const answered = answer(TEXT.answered(row.id, result.error === true), { ...data, result })
        // Everything else in this answer is the card's, whose values went to this same connection.
        return await stillThere(deps.db, row) ? fromConnection(answered, row.account_id) : answered
      },
    }),

    approval_list: tool({
      input: z.object({ status: ActionStateSchema.optional().describe('Only approvals in this state, for example "waiting".') }).strict(),
      async call(a, scope, deps) {
        const rows = await reader(deps, scope).list(a.status)
        const approvals = []
        for (const r of rows) approvals.push(await view(deps.db, r, scope))
        return answer(rows.length === 0 ? TEXT.none : TEXT.listed(rows.length), { approvals })
      },
    }),

    approval_withdraw: tool({
      input: z.object({ approval_id: ActionIdSchema.describe('The approval_id of a waiting approval this chat asked for.') }).strict(),
      async call(a, scope, deps) {
        const read = reader(deps, scope)
        const row = await read.get(a.approval_id)
        if (!row) return refusal('not_found', TEXT.notFound)
        if (row.chat_id !== scope.chatId) return refusal('forbidden', TEXT.otherChat)
        // A collecting batch (no call of its own) is shared by other calls' items; withdrawing it would
        // withdraw them all. One call's own batch (its `tool_use_id` on the row) is that call's, like a single action.
        if (row.kind === 'batch' && row.tool_use_id === null) return refusal('conflict', TEXT.batch)
        const state = stateOf(row, scope.nowMs)
        if (state !== 'waiting') return refusal('conflict', TEXT.notWaiting(row.id, state, row.approver_kind))
        const r = await read.port.withdraw({ kind: 'agent', chatId: scope.chatId, turnId: scope.turnId }, row.id, { ifRev: row.rev })
        if ('refused' in r) return refusal('conflict', TEXT.changed)
        return answer(TEXT.withdrawn(r.action.id), await view(deps.db, r.action, scope))
      },
    }),
  }
}

/** The served map: `approval_request` runs with the egress's wiring (`ToolDeps.approvals`), else it's refused. */
export const handlers = approvalHandlers(deps => deps.approvals ?? null)
