// Routes 52 to 56, 68, 86, 175 and 194: the Routines page. `baseline`: members and Admins (the matrix decides). Switching, deleting
// and restoring is the creator's or an Admin's (part of each write's statement); Run now is anyone's. Every write is one
// `rev`-guarded batch with its audit and Activity lines (routines/store.ts); a write that the tick must see pokes it.
import type { z } from 'zod'
import { RoutineIdSchema } from '../../shared/contract/audit.ts'
import type { AgentErrorCode } from '../../shared/contract/common.ts'
import { RoutineRunSchema, type RoutineDef, type RoutineRun } from '../../shared/contract/routine.ts'
import type { RoutineHistoryRun } from '../../shared/contract/routines.ts'
import { runReportId } from '../../shared/run-report-id.ts'
import type { StoredMessage } from '../../shared/contract/chats.ts'
import { ROUTINE_RUNS_MAX } from '../../shared/contract/keys.ts'
import { RoutineEnabledInputSchema, RoutineRevInputSchema, RoutineRunChatSchema, RoutineRunHistorySchema, RoutineRunInputSchema, RoutineStateSchema, RoutinesListSchema } from '../../shared/contract/routines.ts'
import { ChatIdSchema } from '../../shared/contract/chat-ids.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { historyCursor, historyPage } from './chats.ts'
import { readBody, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { apiError, apiJson } from '../http.ts'
import type { HandlerContext } from '../routes.ts'
import { freqAndDay, parseTime } from '../routines/schedule.ts'
import { NEXT_WITHIN_MS, nextSlot, timesOf } from '../routines/slots.ts'
import type { ChatRun, ListedOutcome, ListedRoutine, RunSlot } from '../routines/store.ts'
import { mayReadRoutineTrace, notRunOf, resultWords, runOutcome } from '../routines/store.ts'
import type { SlotRow } from '../routines/rows.ts'
import { systemDescription } from '../routines/prompts.ts'
import { RESULT_HANDLERS } from '../routines/results.ts'
import { mayReadRunChat } from '../routines/run-access.ts'
import { runCallSummary } from '../routines/run-tools.ts'
import { FORMER, instantOf } from '../activity/render.ts'

/** A question's `asked_of` for a routine whose creator is no longer an active member: any Admin answers it. */
const ADMINS = 'admins'

/** Who reads: whether they may switch, delete and restore any routine (an Admin). */
interface Viewer { memberId: string; manageAll: boolean }

function viewerOf(c: Pick<ApiCtx, 'principal'>): Viewer | null {
  const p = c.principal
  if (p.kind === 'person') return { memberId: p.memberId, manageAll: p.role === 'admin' }
  return null
}

/**
 * `text` whole when it fits in `max` characters, else cut at the last word that fits, with "…" (`max` with it). The cut
 * never splits an emoji or other two-unit character, and text that is only spaces past the cut comes back empty.
 */
export function firstChars(text: string, max: number): string {
  if (text.length <= max) return text
  const end = /[\uD800-\uDBFF]/.test(text[max - 2]!) ? max - 2 : max - 1
  const cut = text.slice(0, end)
  // The cut ends mid-word unless the next character is a space: then drop that word's part.
  const space = /\s/.test(text[end]!) ? -1 : cut.search(/\s\S*$/)
  const kept = (space > 0 ? cut.slice(0, space) : cut).trimEnd()
  return kept === '' ? '' : `${kept}…`
}

/** A routine as the page shows it (`RoutineDef`): the schedule in words, its next run in the brand's zone, its last end. */
export function routineDef(r: ListedRoutine, tz: string, viewer: Viewer, nowMs: number): RoutineDef {
  const next = nextSlot(r, tz, nowMs, NEXT_WITHIN_MS)
  if (!next) throw new Error('routineDef: a schedule with no run in the next 32 days')
  const ended = r.last_state !== null && r.last_ended_at_ms !== null
  const notRun = notRunOf(r)
  const lastReadable = r.last_creator_id !== null && r.last_creator_personal !== null
    && mayReadRunChat({ turn_id: r.last_turn_id, creator_id: r.last_creator_id, creator_personal: r.last_creator_personal }, viewer.memberId)
  // The last finished run's steps name its tools and write, only for a viewer who may read it.
  const calls = ended && lastReadable && r.last_tools_json !== null
    ? runCallSummary(stringList(r.last_tools_json, 'last_tools_json'), new Set(stringList(r.connection_slugs_json, 'connection_slugs_json')), r.last_slack_post === 1)
    : null
  const canManage = viewer.manageAll || r.creator_id === viewer.memberId
  return {
    id: r.id,
    name: r.name,
    // Never the instruction: it is written for the agent and names its tools (`instruction` carries it, below).
    what: r.origin === 'system' ? systemDescription(r.prompt_ref) : r.description ?? '',
    ...freqAndDay(r.days_mask, r.month_day),
    time: { hour: r.hour, minute: r.minute },
    // Every time of the day, earliest first, only for a routine that runs more than once a day.
    ...(r.more_times === null ? {} : { times: timesOf(r).map(parseTime) }),
    // The later times' own days, only when they differ from the routine's (the store check: daily, later times on weekdays).
    ...(r.more_times !== null && r.more_days_mask !== null && r.more_days_mask !== r.days_mask && r.month_day === null ? { moreDaysMask: r.more_days_mask } : {}),
    next: instantOf(next.dueAtMs),
    need: r.need as 0 | 1 | 2,
    ...(ended ? {
      last: {
        at: instantOf(r.last_ended_at_ms as number),
        result: resultWords({ state: r.last_state as SlotRow['state'], result_text: r.last_result_text, failure: r.last_failure, outcome: r.last_outcome, reason: r.last_reason }),
        ...(r.last_summary_text !== null && lastReadable ? { summary: r.last_summary_text } : {}),
        ...(r.last_turn_id !== null && !lastReadable ? { privateTo: r.creator_name ?? FORMER } : {}),
        ...(calls !== null && calls.tools.length > 0 ? { tools: calls.tools } : {}),
        ...(calls !== null && calls.write !== undefined ? { write: calls.write } : {}),
        ...(r.last_ask_of !== null ? { openQuestion: openQuestion(r.last_ask_of, r.last_ask_name, viewer) } : {}),
      },
    } : {}),
    ...(notRun === null ? {} : { notRun: { at: instantOf(notRun.atMs), result: notRun.result } }),
    // A system routine is Inhouse's own; a team routine names its maker, unless they're a former member.
    ...(r.origin === 'system' ? { builtIn: true as const, by: 'Inhouse' } : r.creator_name !== null ? { by: r.creator_name } : {}),
    drafts: r.drafted === 1,
    ...(r.creator_personal_now === 1 ? { personal: { by: r.creator_name ?? FORMER, tools: r.creator_id === viewer.memberId ? stringList(r.personal_tools_json, 'personal_tools_json') : [] } } : {}),
    canManage,
    // What the agent was told, only for whoever may change it (as the agent's own `routine_list` answers it). A built-in
    // routine never runs its row's instruction, and a deleted one runs nothing, so neither sends it.
    ...(canManage && r.origin === 'team' && r.deleted_at_ms === null ? { instruction: r.instruction } : {}),
    rev: r.rev,
  }
}

/** A JSON array of strings from a routine row; anything else is a broken row and throws. */
function stringList(json: string, what: string): string[] {
  const list: unknown = JSON.parse(json)
  if (!Array.isArray(list) || !list.every(n => typeof n === 'string')) throw new Error(`routineDef: ${what} is not a list of strings`)
  return list
}

/** The brand's zone, or the 503 when its stored value isn't one (the tick stops deciding then too; the signal is red). */
async function zoneOf(c: ApiCtx): Promise<string | Response> {
  const tz = await storesOf(c).routines.zone()
  return typeof tz === 'string' ? tz : apiError('unavailable')
}

/** Asks the tick to look now. A failure is logged and left: the heartbeat (at most 5 minutes) picks the write up. */
async function poke(c: HandlerContext): Promise<void> {
  try {
    await brandAgent(c.env).poke({ kind: 'routine-tick', id: 'routine-poke' })
  } catch (err) {
    console.error({ event: 'routine_poke_failed', error: err instanceof Error ? err.name : 'unknown' })
  }
}

const routineIdOf = (c: ApiCtx): string | null => (RoutineIdSchema.safeParse(c.params.id).success ? c.params.id : null)

/** A write's answer: the routine as it is now and its switch (`RoutineState`), its current copy on a stale `ifRev`, 404 or 403. */
function answerWrite(o: ListedOutcome, tz: string, viewer: Viewer, nowMs: number): Response {
  const state = (r: ListedRoutine) => RoutineStateSchema.parse({ routine: routineDef(r, tz, viewer, nowMs), enabled: r.enabled === 1 })
  if ('ok' in o) return apiJson(state(o.ok))
  if ('conflict' in o) return apiError('conflict', { current: state(o.conflict) })
  if (o.refused === 'not_found') return apiError('not_found')
  if (o.refused === 'routine_limit') return apiError('forbidden', { reason: 'routine_limit' })
  return apiError('forbidden', { reason: 'not_owner' })
}

/** Route 52, `GET /api/routines`: `{ routines, deleted }`, newest first, and the ids `purged`. */
export async function listRoutines(c: HandlerContext): Promise<Response> {
  if (new URL(c.request.url).search !== '') return apiError('invalid')
  const viewer = viewerOf(c)
  if (!viewer) return apiError('forbidden')
  const tz = await zoneOf(c)
  if (tz instanceof Response) return tz
  const { live, deleted, purged } = await storesOf(c).routines.list(c.nowMs)
  return apiJson(RoutinesListSchema.parse({
    routines: live.map(r => routineDef(r, tz, viewer, c.nowMs)),
    deleted: deleted.map(r => routineDef(r, tz, viewer, c.nowMs)),
    enabled: Object.fromEntries([...live, ...deleted].map(r => [r.id, r.enabled === 1])),
    purged,
  }))
}

/** A write to one routine by its body (53, 55, 56 and 194): answered as the store decided it, with a poke when the tick must see it. */
function routineWrite<S extends z.ZodType>(schema: S, write: (c: HandlerContext, id: string, input: z.infer<S>) => Promise<ListedOutcome>, pokes: boolean) {
  return async (c: HandlerContext): Promise<Response> => {
    const viewer = viewerOf(c)
    if (!viewer) return apiError('forbidden')
    const id = routineIdOf(c)
    if (!id) return apiError('not_found')
    const body = await readBody(c.request, schema)
    if ('error' in body) return body.error
    const tz = await zoneOf(c)
    if (tz instanceof Response) return tz
    const o = await write(c, id, body.ok)
    if ('ok' in o && pokes) await poke(c)
    return answerWrite(o, tz, viewer, c.nowMs)
  }
}
/** Route 53, `PUT /api/routines/:id/enabled` `{ on, ifRev }`: on or off (a change moves its cursor to now). */
export const setRoutineEnabled = routineWrite(RoutineEnabledInputSchema, (c, id, b) => storesOf(c).routines.setEnabled(id, b.on, b.ifRev, writer(c)), true)
/** Routes 55 and 56, `POST /api/routines/:id/delete` and `/restore` `{ ifRev }`. */
export const deleteRoutine = routineWrite(RoutineRevInputSchema, (c, id, b) => storesOf(c).routines.remove(id, b.ifRev, writer(c)), false)
export const restoreRoutine = routineWrite(RoutineRevInputSchema, (c, id, b) => storesOf(c).routines.restore(id, b.ifRev, writer(c)), true)
/** Route 194, `POST /api/routines/:id/purge` `{ ifRev }`: a deleted team routine, removed for good (its runs stay). */
export const purgeRoutine = routineWrite(RoutineRevInputSchema, (c, id, b) => storesOf(c).routines.purge(id, b.ifRev, writer(c)), false)

/**
 * Route 54, `POST /api/routines/:id/run` `{ clientKey }`: one claimed Run now the tick submits (never here). The same key
 * again answers the same run; another open Run now of the routine is `conflict`/`run_open` with that run; a deleted
 * routine is 404. A disabled routine may run.
 */
export async function runRoutineNow(c: HandlerContext): Promise<Response> {
  if (!viewerOf(c)) return apiError('forbidden')
  const id = routineIdOf(c)
  if (!id) return apiError('not_found')
  const body = await readBody(c.request, RoutineRunInputSchema)
  if ('error' in body) return body.error
  const o = await storesOf(c).routines.runNow(id, body.ok.clientKey, writer(c))
  const run = (s: SlotRow): RoutineRun => RoutineRunSchema.parse({ routine: s.routine_id, at: instantOf(s.claimed_at_ms) })
  if ('ok' in o) {
    await poke(c)
    return apiJson(run(o.ok))
  }
  if ('conflict' in o) return apiError('conflict', { reason: 'run_open', current: run(o.conflict) })
  if (o.refused === 'not_found') return apiError('not_found')
  if (o.refused === 'settings') return apiError(o.code as AgentErrorCode, o.reason === undefined ? {} : { reason: o.reason })
  return apiError('unavailable')
}

/**
 * One slot as the panel's run line: when it ran (else was due), how it went, one plain line, and its steps' id, only for
 * a viewer route 33 would show those steps to (`mayReadRoutineTrace`), so nobody else is offered Steps. Its report's chat
 * and a team routine's summary only for a viewer route 175 lets read it (`mayReadRunChat`), so the line opens and tells
 * nothing more for anyone else.
 */
export function historyRun(s: RunSlot, viewer: Viewer): RoutineHistoryRun {
  const readable = mayReadRoutineTrace(s.creator_id, { memberId: viewer.memberId, admin: viewer.manageAll })
  const chat = mayReadRunChat(s, viewer.memberId)
  return {
    at: instantOf(s.started_at_ms ?? s.due_at_ms),
    outcome: runOutcome(s),
    result: resultWords(s),
    manual: s.kind === 'manual',
    ...(s.run_id !== null && readable ? { trace: s.run_id } : {}),
    // What the run did (its summary, how long it took, whether it was quiet) only beside its chat: folding a private run
    // away as quiet would tell that it was.
    ...(chat ? {
      chatId: s.chat_id, ...(s.summary_text !== null ? { summary: s.summary_text } : {}),
      ...(s.duration_ms !== null ? { durationMs: s.duration_ms } : {}), ...(s.quiet === 1 ? { quiet: true as const } : {}),
    } : {}),
    ...(s.turn_id !== null && !chat ? { privateTo: s.creator_name ?? FORMER } : {}),
    ...(s.ask_of !== null ? { openQuestion: openQuestion(s.ask_of, s.ask_name, viewer) } : {}),
  }
}

/** Who a run's open question waits on, as the viewer reads it: them, any Admin, or a teammate by name. Never its words. */
function openQuestion(askOf: string, askName: string | null, viewer: Viewer): NonNullable<RoutineHistoryRun['openQuestion']> {
  if (askOf === ADMINS) return { isSelf: viewer.manageAll, admins: true }
  if (askOf === viewer.memberId) return { isSelf: true }
  return { isSelf: false, waitingOn: askName ?? FORMER }
}

/**
 * Route 86, `GET /api/routines/:id/runs`: the routine's own last runs (its slots), newest first, at most
 * `ROUTINE_RUNS_MAX`. Read like route 52 (anyone who may read the routines); a deleted or unknown routine is 404.
 */
export async function listRoutineRuns(c: HandlerContext): Promise<Response> {
  if (new URL(c.request.url).search !== '') return apiError('invalid')
  const viewer = viewerOf(c)
  if (!viewer) return apiError('forbidden')
  const id = routineIdOf(c)
  if (!id) return apiError('not_found')
  const slots = await storesOf(c).routines.runs(id, ROUTINE_RUNS_MAX)
  if (slots === null) return apiError('not_found')
  return apiJson(RoutineRunHistorySchema.parse({ runs: slots.map(s => historyRun(s, viewer)) }))
}

/**
 * Route 175, `GET /api/routines/:id/runs/:chatId?cursor`: one run's chat, read-only, for anyone who may read the
 * routines (Wasim's decision of 2026-12-10: a routine and its runs are the team's), except a run whose creator holds a
 * personal connection, which only the creator reads (`runOfChat`). Only a chat a run of this routine started, and only
 * one the system member owns: a person's own chat is never read here, whatever ids are asked. There is
 * no way to send in it (route 29 sends only into the sender's own chat), and no chat list shows it. Beside it, the
 * approval cards the run asked for that the reader may see on Approvals. A run whose report is kept on the run (the
 * store check) reads with that report as its text (`withRunReport`). A deleted routine's run still reads, and the answer
 * names the routine, since route 52 may no longer list it.
 */
export async function readRoutineRunChat(c: HandlerContext): Promise<Response> {
  const viewer = viewerOf(c)
  if (!viewer) return apiError('forbidden')
  const id = routineIdOf(c)
  const chatId = ChatIdSchema.safeParse(c.params.chatId)
  if (!id || !chatId.success) return apiError('not_found')
  const before = historyCursor(c)
  if (typeof before === 'object' && before !== null) return before.error
  const stores = storesOf(c)
  const run = await stores.routines.runOfChat(id, chatId.data, viewer.memberId)
  if (!run) return apiError('not_found')
  // A routine run's chat is the routine principal's: any other chat reads as none.
  const page = await historyPage(stores, chatId.data, SYSTEM_MEMBER_ID, before)
  if (!page) return apiError('not_found')
  // The cards the run asked for, as Approvals shows them to this reader: only those they may see there.
  const cardViewer = { memberId: viewer.memberId, role: viewer.manageAll ? 'admin' as const : 'member' as const }
  const approvals = await stores.outbox.cards(cardViewer, await stores.outbox.ofRun(cardViewer, chatId.data), c.nowMs)
  const reportOf = Object.hasOwn(RESULT_HANDLERS, run.routine_kind) ? RESULT_HANDLERS[run.routine_kind].report : undefined
  const messages = reportOf === undefined ? page.messages : withRunReport(page.messages, chatId.data, run, before === null ? reportOf(run) : null)
  // Stored parts pass through, as on a task's page: one of a kind this build doesn't know (a newer build's, read after a
  // rollback) still opens the run, and the browser checks each part itself.
  const rest = RoutineRunChatSchema.omit({ messages: true }).parse({
    files: page.files, nextCursor: page.nextCursor, approvals,
    ...(run.routine_deleted_at_ms === null ? {} : { deletedRoutine: { name: run.routine_name } }),
  })
  return apiJson({ messages, ...rest })
}

/**
 * A page of the chat of a run whose report is kept on the run. Its turn answered with a structured result, so any words
 * it wrote on the way are working notes, never its report: they are left out of every page, and the report (given for the
 * newest page only) stands as the run's one agent text, after everything else on the page. It is served from the run's
 * row and is never a chat message: no search finds it, and nothing is written to the chat.
 */
export function withRunReport(page: readonly StoredMessage[], chatId: string, run: ChatRun, report: string | null): StoredMessage[] {
  const kept = page.filter(m => !(m.role === 'agent' && m.part.type === 'text'))
  if (report === null) return kept
  if (run.turn_id === null || run.run_id === null) throw new Error('route 175: a run that started has no turn or run id')
  return [{
    id: runReportId(chatId), role: 'agent', part: { type: 'text', text: report }, trace: run.turn_id, turnId: run.turn_id, runId: run.run_id,
    at: instantOf(run.ended_at_ms ?? run.started_at_ms ?? run.claimed_at_ms), pos: Math.max(-1, ...page.map(m => m.pos)) + 1,
  }, ...kept]
}
