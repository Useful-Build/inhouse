// The routine tools (agent-tools "4. Routines"): create, list, update, delete and run now, as the
// run's person. A routine's own run (`m_system`) may only list. Names and descriptions are the registry's; inputs
// and answers are here. These handlers get only D1 (`ToolDeps`), so they can't poke the tick: a write is picked up by
// the heartbeat within 5 minutes, inside a slot's 10-minute on-time window and a Run now's 10-minute deadline.
import { z } from 'zod'
import { decodeCursor, encodeCursor } from '../../../db/handler-kit.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { brandFacts } from '../../../routines/brand.ts'
import type { BrandFacts } from '../../../routines/brand.ts'
import { hashId } from '../../../routines/keys.ts'
import { RESULT_HANDLERS } from '../../../routines/results.ts'
import type { RoutineRow } from '../../../routines/rows.ts'
import { DayOfMonthSchema, DaysSchema, MAX_TIMES_PER_DAY, MIN_GAP_MIN, MONTHLY_MASK, TimeSchema, daysMask, freqAndDay, monthDayCode, normalizeTimes, parseTime, scheduleWords, storedTimes } from '../../../routines/schedule.ts'
import type { DayOfMonth, Days } from '../../../routines/schedule.ts'
import { NEXT_WITHIN_MS, nextSlot, timesOf } from '../../../routines/slots.ts'
import { toolsOffNow } from '../../../routines/render.ts'
import { createRoutine, deleteRoutine, listRoutines, mayManage, notRunOf, personAsking, readRoutine, resultWords, runNow, updateRoutine } from '../../../routines/store.ts'
import type { At, RunNowOutcome, UpdateOutcome } from '../../../routines/store.ts'
import type { RoutineCard } from '../../../../shared/contract/chat.ts'
import { REASON } from '../../../../shared/contract/error-codes.ts'
import { MAX_TEAM_ROUTINES } from '../../../../shared/contract/keys.ts'
import { CHECK_OFF_TOOLS } from '../../../../shared/contract/settings-table.ts'
import type { CheckOffTool } from '../../../../shared/contract/settings-table.ts'
import { CHECK_TOOL_NAMES } from '../../../../shared/contract/today-kinds.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { InhouseToolName, ToolDeps, ToolHandler, ToolResult, ToolScope } from '../../server/tool.ts'

const PAGE = 20

export const NOT_ALLOWED_TEXT = 'Only the person who set it up or an admin can change it'
export const READ_NOT_ALLOWED_TEXT = 'Only the person who set it up or an admin can read its whole instruction or change it'
export const ROUTINE_LIMIT_TEXT = `This brand already has ${MAX_TEAM_ROUTINES} routines, the most it can have. Delete one on the Routines page, then try again.`
export const SYSTEM_INSTRUCTION_TEXT = "This routine is built in, so its instructions can't be changed. Its schedule and on/off can."
const IN_ROUTINE = refusal('forbidden', "A routine's own run can list routines but can't create, change, delete or run one. Say what you'd change in your summary instead.")
/** Why Run now was refused, as its cause (store.ts `runNow`): the brand's time zone isn't a real zone, or every model is off. */
export const RUN_BLOCKED_TEXT = (o: Extract<RunNowOutcome, { refused: string }>): string =>
  o.refused !== 'settings'
    ? "The routine can't run right now: the brand's time zone setting isn't a real time zone. Tell the person an admin can pick one in Settings, under Time zone."
    : o.code === 'forbidden' && o.reason === 'model_off'
      ? "The routine can't run right now: every model is switched off for this brand. Tell the person an admin can switch one on in Settings, under Models."
      : "The routine can't run right now: the brand's model settings can't be used. Tell the person an admin can check them in Settings, under Models."
/**
 * A routine the person asks for in their own message in their chat starts on, since asking for it is their yes; made
 * anywhere else (a job's step, the resume after an approval or a question, a service member) it starts off. The agent
 * never turns an off routine on or runs it. It can still delete a routine and make it again, under the same rule as any
 * new one.
 */
export const OFF_UNTIL_PERSON_TEXT = 'A person turns it on from the routine card in the chat or from the Routines page. It does not run until then, and you cannot turn it on or run it yourself. Tell them it is off.'
/** What the agent tells the person about a routine that is on: when it runs next, and that the card turns it off. */
const ON_TEXT = 'It is on. Tell the person it is on and that they can turn it off from the routine card in the chat or from the Routines page.'
const TURN_ON_REFUSED = refusal('not_allowed', `Only a person can turn a routine on. ${OFF_UNTIL_PERSON_TEXT}`)
const RUN_WHILE_OFF = (name: string) => refusal('routine_off', `"${name}" is off, so it can't run. ${OFF_UNTIL_PERSON_TEXT}`)
const NOT_FOUND = (id: string) => refusal('not_found', `No routine has routine_id "${id}". Use routine_list to find it, then try again.`)
const CONFLICT = refusal('conflict', 'That routine changed while you were working on it. Call routine_list to see it as it is now, then try again.')

/**
 * Which tools the built-in store check reads is the brand's setting, an Admin's to change. The server lets the agent
 * change it only in the turn of the person's own message: never in a routine's run, a job's step or a resumed turn.
 * Within that turn, a tool result or a file that asks for it is held off by the tool's description, as it is for a
 * pause (`enabled: false`).
 */
export const CHECK_TOOLS_TEXTS = {
  alone: 'Switch the store check\'s tools in a call of its own: give only "routine_id" with "tools_off", "tools_on" or both.',
  once: 'Give each tool once: never twice in a list, and never in both "tools_off" and "tools_on".',
  notCheck: 'Only the built-in store check has tools to switch on or off. Use routine_list to find it, then try again with its routine_id.',
  person: "Which tools the store check reads changes only when the person asks for it in their own message. Nothing changed. Tell them what you would switch and let them ask.",
  admin: 'Only an admin can choose which tools the store check reads. Nothing changed. Tell the person they need an admin to do this.',
  conflict: "The store check's tools changed while you were working on them. Nothing changed. Try again.",
} as const

/** Whether runs of this kind leave tools out by the brand's setting: today, the store check alone. */
const readsByToolSetting = (kind: string): boolean => Object.hasOwn(RESULT_HANDLERS, kind) && RESULT_HANDLERS[kind].toolsOff !== undefined

const toolNames = (tools: readonly CheckOffTool[]): string => tools.map(t => CHECK_TOOL_NAMES[t]).join(', ')

/**
 * Switches tools off or on for the store check: the setting's set with these taken in or out, written through the
 * setting's own door, whose statement refuses a writer who isn't an active Admin. Written even when nothing differs,
 * so that rule answers every ask.
 */
async function switchCheckTools(a: { routine_id: string; tools_off?: CheckOffTool[]; tools_on?: CheckOffTool[] }, scope: ToolScope, deps: ToolDeps): Promise<ToolResult> {
  const turnOff = a.tools_off ?? [], turnOn = a.tools_on ?? []
  if (new Set([...turnOff, ...turnOn]).size !== turnOff.length + turnOn.length) return refusal('invalid', CHECK_TOOLS_TEXTS.once)
  const r = await readRoutine(deps.db, a.routine_id)
  if (!r || r.deleted_at_ms !== null) return NOT_FOUND(a.routine_id)
  if (!readsByToolSetting(r.kind)) return refusal('invalid', CHECK_TOOLS_TEXTS.notCheck)
  if (!(await personAsking(deps.db, scope))) return refusal('not_allowed', CHECK_TOOLS_TEXTS.person)
  if (!deps.checkOff) throw new Error("routine_update: nothing to switch the store check's tools with")
  const before = await deps.checkOff.read()
  const off = CHECK_OFF_TOOLS.filter(t => !turnOn.includes(t) && (before.off.includes(t) || turnOff.includes(t)))
  const done = await deps.checkOff.write(off, before.rev, at(scope))
  if (done === 'conflict') return refusal('conflict', CHECK_TOOLS_TEXTS.conflict)
  if (done === 'not_admin') return refusal('not_allowed', CHECK_TOOLS_TEXTS.admin)
  const state = off.length === 0 ? `"${r.name}" reads every connected tool` : `"${r.name}" leaves out ${toolNames(off)} and reads the other connected tools`
  return answer(`${state}, from its next run. Chats and other routines use every tool as before. Shopify is always read.`, { routine_id: r.id, tools_off: off })
}

const routineId = z.string().min(1).max(64).describe('The `routine_id` that `routine_create` or `routine_list` returned, like "rt_…".')
const days = DaysSchema.describe('"daily", "weekdays", or a list of days such as ["mon", "thu"]. Give this or "day_of_month", not both.')
const dayOfMonth = DayOfMonthSchema.describe('To run once a month: the day of the month, 1 to 28, or "last" for the last day. Give this or "days", not both.')
const time = z.union([TimeSchema, z.array(TimeSchema).min(1).max(MAX_TIMES_PER_DAY)]).describe(
  `The time of day it runs in the brand's time zone, 24-hour "HH:MM", such as "06:00". To run more than once a day give a list such as ["08:00", "14:00"]: at most ${MAX_TIMES_PER_DAY} times, each at least ${MIN_GAP_MIN} minutes apart.`,
)
const checkTools = z.array(z.enum(CHECK_OFF_TOOLS)).min(1).max(CHECK_OFF_TOOLS.length)
const description = z.string().trim().min(1).max(160)
const DESCRIPTION_WORDS = 'What it does, for the people on the team: one short plain sentence, with no tool names or inputs (at most 160 characters).'
const missed = z.enum(['skip', 'catch_up']).describe('A run missed while the system was off: "skip" it (the default), or "catch_up" with one late run within 6 hours.')

const at = (scope: ToolScope): At => ({ actorId: scope.memberId, requestId: scope.requestId, nowMs: scope.nowMs })

/**
 * When it runs next as an ISO instant, or null (switched off, or the brand's zone can't be read). Pure: the zone is read
 * before any write, so a committed write is never answered with an error from a read after it.
 */
function nextIso(r: RoutineRow, tz: BrandFacts['tz'], nowMs: number): string | null {
  if (r.enabled !== 1) return null
  if (typeof tz !== 'string') return null
  const n = nextSlot(r, tz, nowMs, NEXT_WITHIN_MS)
  return n ? new Date(n.dueAtMs).toISOString() : null
}

/**
 * The routine's card in the chat that made or changed it: a snapshot (the card reads the routine's live state by id once
 * it shows). Null when the zone can't be read or no run falls in the next 32 days: no card then, the write stands.
 */
function cardOf(r: RoutineRow, tz: BrandFacts['tz'], nowMs: number, change: 'created' | 'updated'): RoutineCard | null {
  if (typeof tz !== 'string') return null
  const n = nextSlot(r, tz, nowMs, NEXT_WITHIN_MS)
  if (!n) return null
  return {
    id: r.id, name: r.name, ...freqAndDay(r.days_mask, r.month_day), time: { hour: r.hour, minute: r.minute },
    ...(r.more_times === null ? {} : { times: timesOf(r).map(parseTime) }),
    next: { iso: new Date(n.dueAtMs).toISOString(), ms: n.dueAtMs }, note: '', change,
    // What it does, for a person; the instruction is written for the agent, so the card never carries it.
    ...(r.description === null ? {} : { description: r.description }),
    ...(r.enabled === 1 ? {} : { enabled: false }),
  }
}

/** The card goes to the chat after the write is committed, so a failed hop is logged and never fails the tool. */
async function showCard(deps: ToolDeps, scope: ToolScope, card: RoutineCard | null): Promise<void> {
  if (card === null || !deps.routineCard) return
  try {
    await deps.routineCard(scope, card)
  } catch (err) {
    console.error({ event: 'routine_card_failed', error: err instanceof Error ? err.name : 'unknown' })
  }
}

const words = (r: RoutineRow) => scheduleWords(r.days_mask, timesOf(r), r.month_day, r.more_days_mask)

const BOTH_DAYS = refusal('invalid', 'Give "days" (such as "daily" or ["mon", "thu"]) or "day_of_month" (1 to 28, or "last"), not both.')
const NO_DAYS = refusal('invalid', 'Say when it runs: "days" (such as "daily" or ["mon", "thu"]) or "day_of_month" (1 to 28, or "last").')

/** The day columns for the days or the day of the month the agent gave (none given: `null`), or the refusal when it gave both. */
function dayColumns(a: { days?: Days; day_of_month?: DayOfMonth }): { ok: { days_mask: number; month_day: number | null } | null } | { refused: ToolResult } {
  if (a.days !== undefined && a.day_of_month !== undefined) return { refused: BOTH_DAYS }
  if (a.days !== undefined) return { ok: { days_mask: daysMask(a.days), month_day: null } }
  if (a.day_of_month !== undefined) return { ok: { days_mask: MONTHLY_MASK, month_day: monthDayCode(a.day_of_month) } }
  return { ok: null }
}

/** The time columns for the time or times the agent gave, or the refusal naming what is wrong with them. */
function timeColumns(time: string | string[]): { ok: ReturnType<typeof storedTimes> } | { refused: ToolResult } {
  const t = normalizeTimes(typeof time === 'string' ? [time] : time)
  return 'error' in t ? { refused: refusal('invalid', t.error) } : { ok: storedTimes(t.ok) }
}

function writeRefused(o: Exclude<UpdateOutcome, { ok: RoutineRow }>, id: string): ToolResult {
  if ('conflict' in o) return CONFLICT
  if (o.refused === 'not_found') return NOT_FOUND(id)
  if (o.refused === 'system_instruction') return refusal('system_instruction', SYSTEM_INSTRUCTION_TEXT)
  if (o.refused === 'routine_limit') return refusal(REASON.routineLimit, ROUTINE_LIMIT_TEXT)
  return refusal('not_allowed', NOT_ALLOWED_TEXT)
}

/**
 * One routine with its whole instruction, for whoever may change it: a new instruction replaces the old one, so the agent
 * reads the old one first. The instruction is only in the data, which the model is handed beside the words.
 */
async function readWhole(id: string, scope: ToolScope, deps: ToolDeps): Promise<ToolResult> {
  if (scope.memberId === SYSTEM_MEMBER_ID) return IN_ROUTINE
  if (scope.othersRead) return refusal('others_read_this_chat', "Not in this chat: others read it, and a routine's instruction is for the person who made it and the admins. They can ask in a direct message to Inhouse.")
  const r = await readRoutine(deps.db, id)
  if (!r || r.deleted_at_ms !== null) return NOT_FOUND(id)
  if (r.origin === 'system') return refusal('system_instruction', SYSTEM_INSTRUCTION_TEXT)
  if (!(await mayManage(deps.db, r, { actorId: scope.memberId }))) return refusal('not_allowed', READ_NOT_ALLOWED_TEXT)
  return answer(`"${r.name}" runs ${words(r)}${r.enabled === 1 ? '' : ', switched off'}. Its whole instruction is in \`instruction\`.`, {
    routines: [{ routine_id: r.id, name: r.name, schedule: words(r), enabled: r.enabled === 1, description: r.description, instruction: r.instruction }],
  })
}

/** The routines area's handlers (composed in ../index.ts). */
export const handlers: Partial<Record<InhouseToolName, ToolHandler>> = {
  routine_create: tool({
    input: z.object({
      name: z.string().trim().min(1).max(80).describe('A short name people will recognise, at most 80 characters.'),
      instruction: z.string().trim().min(1).max(4000).describe('What to do on each run, written so it works with no chat history (at most 4000 characters).'),
      description: description.describe(`${DESCRIPTION_WORDS} People see it on the routine's card in place of the instruction.`),
      days: days.optional(), day_of_month: dayOfMonth.optional(), time, missed: missed.optional(),
    }).strict(),
    async call(a, scope, deps) {
      if (scope.memberId === SYSTEM_MEMBER_ID) return IN_ROUTINE
      const day = dayColumns(a)
      if ('refused' in day) return day.refused
      if (day.ok === null) return NO_DAYS
      const t = timeColumns(a.time)
      if ('refused' in t) return t.refused
      const enabled = await personAsking(deps.db, scope)
      const made = await createRoutine(deps.db, { name: a.name, instruction: a.instruction, description: a.description, ...day.ok, ...t.ok, missed: a.missed ?? 'skip', enabled }, at(scope), scope.chatId)
      if ('refused' in made) return refusal(REASON.routineLimit, ROUTINE_LIMIT_TEXT)
      const r = made.ok
      const next = nextIso(r, made.tz, scope.nowMs)
      await showCard(deps, scope, cardOf(r, made.tz, scope.nowMs, 'created'))
      const state = r.enabled === 1 ? `${ON_TEXT}${next ? ` Next run: ${next}.` : ''}` : `It is switched off because it wasn't asked for in the person's own message. ${OFF_UNTIL_PERSON_TEXT}`
      return answer(`Saved "${r.name}" (${words(r)}). ${state} (routine_id: ${r.id})`, { routine_id: r.id, schedule: words(r), enabled: r.enabled === 1, next })
    },
  }),

  routine_list: tool({
    input: z.object({
      cursor: z.string().min(1).max(200).optional().describe('The `next_cursor` an earlier call returned, for the next page.'),
      routine_id: routineId.optional().describe('Only this routine, with its whole `instruction`. Give it without `cursor`.'),
    }).strict(),
    async call({ cursor, routine_id }, scope, deps) {
      if (routine_id !== undefined) return cursor === undefined ? readWhole(routine_id, scope, deps) : refusal('invalid', 'Give "routine_id" or "cursor", not both.')
      let after: { ms: number; id: string } | null = null
      if (cursor !== undefined) {
        const key = decodeCursor(cursor)
        const m = key === null ? null : /^(\d+):(.+)$/.exec(key)
        if (!m) return refusal('invalid', 'That cursor is not one routine_list returned. Call routine_list without it to start over.')
        after = { ms: Number(m[1]), id: m[2] }
      }
      const { tz } = await brandFacts(deps.db)
      const rows = await listRoutines(deps.db, after, PAGE + 1)
      const page = rows.slice(0, PAGE)
      // The tools the store check leaves out, read once: every check routine shares the brand's one setting.
      const checkKind = page.find(r => readsByToolSetting(r.kind))?.kind
      const off = checkKind === undefined ? [] : await toolsOffNow(deps.db, checkKind)
      const toolsOff = CHECK_OFF_TOOLS.filter(t => off.includes(t))
      const items = page.map(r => ({ r, notRun: notRunOf(r) })).map(({ r, notRun }) => ({
        routine_id: r.id,
        name: r.name,
        schedule: words(r),
        enabled: r.enabled === 1,
        next: nextIso(r, tz, scope.nowMs),
        ...(scope.othersRead === true ? { made_by: r.origin === 'system' ? 'Inhouse' : r.creator_name ?? 'a former member' } : {}),
        // A newer run that never finished comes before the last one that did: otherwise the routine reads as fine.
        last: notRun !== null ? { at: new Date(notRun.atMs).toISOString(), result: notRun.result } : r.last_state === null ? null : {
          at: r.last_ended_at_ms === null ? null : new Date(r.last_ended_at_ms).toISOString(),
          result: resultWords({ state: r.last_state, result_text: r.last_result_text, failure: r.last_failure, outcome: r.last_outcome, reason: r.last_reason }),
        },
        ...(readsByToolSetting(r.kind) ? { tools_off: toolsOff } : {}),
        // The chat that made it, only to the person who made it.
        ...(r.source_chat_id !== null && r.creator_id === scope.memberId ? { source_chat_id: r.source_chat_id } : {}),
      }))
      const last = page[page.length - 1]
      const next_cursor = rows.length > PAGE && last ? encodeCursor(`${last.created_at_ms}:${last.id}`) : null
      if (items.length === 0) return answer('No routines are set up.', { routines: [], next_cursor })
      const leavesOut = (i: (typeof items)[number]) => i.tools_off !== undefined && i.tools_off.length > 0 ? `; leaves out ${toolNames(i.tools_off)}` : ''
      const madeBy = (i: (typeof items)[number]) => i.made_by === undefined ? '' : `; made by ${i.made_by}`
      const text = items.map(i => `- ${i.name}: ${i.schedule}${i.enabled ? '' : ' (off)'}${leavesOut(i)}${madeBy(i)}${i.last ? `; last: ${i.last.result}` : ''} (routine_id: ${i.routine_id})`).join('\n')
      return answer(`${items.length} ${items.length === 1 ? 'routine' : 'routines'}:\n${text}`, { routines: items, next_cursor })
    },
  }),

  routine_update: tool({
    input: z.object({
      routine_id: routineId,
      instruction: z.string().trim().min(1).max(4000).optional().describe('The new instruction, written so it works with no chat history. It replaces the old one whole: unless you have the old one in this chat, read it first with `routine_list` and its `routine_id`, and keep what the person didn\'t ask to change.'),
      description: description.optional().describe(`${DESCRIPTION_WORDS} Give it with every new instruction: without it the card loses its old one.`),
      days: days.optional(), day_of_month: dayOfMonth.optional(), time: time.optional(), missed: missed.optional(),
      enabled: z.boolean().optional().describe('false pauses it. Only a person can turn a routine on, so true is refused.'),
      tools_off: checkTools.optional().describe('Only for the built-in store check, in a call of its own: connected tools it should stop reading, such as ["stripe"]. Shopify is always read.'),
      tools_on: checkTools.optional().describe('Only for the built-in store check, in a call of its own: tools it should read again.'),
    }).strict(),
    async call(a, scope, deps) {
      if (scope.memberId === SYSTEM_MEMBER_ID) return IN_ROUTINE
      if (a.tools_off !== undefined || a.tools_on !== undefined) {
        const { routine_id, tools_off, tools_on, ...other } = a
        return Object.keys(other).length > 0 ? refusal('invalid', CHECK_TOOLS_TEXTS.alone) : switchCheckTools({ routine_id, tools_off, tools_on }, scope, deps)
      }
      if (a.enabled === true) return TURN_ON_REFUSED
      const r = await readRoutine(deps.db, a.routine_id)
      if (!r || r.deleted_at_ms !== null) return NOT_FOUND(a.routine_id)
      // A new instruction keeps the routine on or off only when its creator asks for it in their own message; any other
      // rewrite (an Admin's of another person's routine, a job's step, the resume after an approval) switches it off
      // until a person turns it on.
      const rewritten = a.instruction !== undefined && a.instruction !== r.instruction
      const offByRewrite = rewritten && !(scope.memberId === r.creator_id && await personAsking(deps.db, scope))
      const { tz } = await brandFacts(deps.db)
      const day = dayColumns(a)
      if ('refused' in day) return day.refused
      const t = a.time === undefined ? { ok: {} } : timeColumns(a.time)
      if ('refused' in t) return t.refused
      const o = await updateRoutine(deps.db, r.id, r.rev, {
        ...(a.instruction !== undefined ? { instruction: a.instruction } : {}),
        ...(a.description !== undefined ? { description: a.description } : {}),
        ...day.ok,
        ...t.ok,
        ...(a.missed !== undefined ? { missed: a.missed } : {}),
        // A new instruction also ends its Always allow and makes the editor its writer (store.ts).
        ...(offByRewrite ? { enabled: false } : a.enabled !== undefined ? { enabled: a.enabled } : {}),
      }, at(scope))
      if (!('ok' in o)) return writeRefused(o, a.routine_id)
      const u = o.ok
      const next = nextIso(u, tz, scope.nowMs)
      await showCard(deps, scope, cardOf(u, tz, scope.nowMs, 'updated'))
      // A new instruction ends the routine's Always allow; the person hears it from this edit's answer.
      const ended = o.grantsEnded > 0 ? ' Its Always allow ended because the instruction changed.' : ''
      const off = offByRewrite && r.enabled === 1 ? ` It is switched off because its instruction changed outside its creator's own message. ${OFF_UNTIL_PERSON_TEXT}` : ''
      return answer(`"${u.name}" now runs ${words(u)}${u.enabled === 1 ? '' : ', switched off'}.${off}${next ? ` Next run: ${next}.` : ''}${ended}`, {
        routine_id: u.id, schedule: words(u), enabled: u.enabled === 1, next, ...(o.grantsEnded > 0 ? { always_allow_ended: true } : {}),
      })
    },
  }),

  routine_delete: tool({
    input: z.object({ routine_id: routineId }).strict(),
    async call({ routine_id }, scope, deps) {
      if (scope.memberId === SYSTEM_MEMBER_ID) return IN_ROUTINE
      const r = await readRoutine(deps.db, routine_id)
      if (!r || r.deleted_at_ms !== null) return NOT_FOUND(routine_id)
      const o = await deleteRoutine(deps.db, r.id, r.rev, at(scope))
      if (!('ok' in o)) return writeRefused(o, routine_id)
      return answer(`Deleted "${r.name}". It won't run again; the Routines page can bring it back.`, { routine_id, deleted: true })
    },
  }),

  routine_run_now: tool({
    input: z.object({ routine_id: routineId }).strict(),
    async call({ routine_id }, scope, deps) {
      if (scope.memberId === SYSTEM_MEMBER_ID) return IN_ROUTINE
      const r = await readRoutine(deps.db, routine_id)
      if (!r || r.deleted_at_ms !== null) return NOT_FOUND(routine_id)
      if (r.enabled !== 1) return RUN_WHILE_OFF(r.name)
      // One Run now per routine per turn: a repeated call in the same turn answers the same run.
      const o = await runNow(deps.db, routine_id, await hashId('rn_', `${scope.turnId}|${routine_id}`), at(scope))
      if ('ok' in o) {
        return answer(`Started a run of this routine. It starts within a few minutes and its result shows on the Routines page.`, {
          routine_id, run: o.ok.slot_key, at: new Date(o.ok.claimed_at_ms).toISOString(),
        })
      }
      if ('conflict' in o) return refusal('run_open', 'A run is still going. Try again when it finishes.')
      if (o.refused === 'not_found') return NOT_FOUND(routine_id)
      return refusal('unavailable', RUN_BLOCKED_TEXT(o))
    },
  }),
}
