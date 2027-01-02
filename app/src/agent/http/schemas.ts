// Every shared schema the HTTP client parses an answer with or builds a request body from, in one module the client loads
// with `import()` (transport.ts). The entry's first load has a size budget zod's runtime would break (see
// build-support/entry-without-zod.test.ts), so the client holds none at its top level: the chunk this file becomes loads
// beside the first reads, and the client waits for it only where it parses.
export { ErrorBodySchema } from '../../../shared/contract/common'
import { UploadResultSchema } from '../../../shared/contract/attachments'
import { ActivityPageSchema } from '../../../shared/contract/activity'
import { LibraryFilesSchema, LibraryPageSchema, LibraryWriteSchema } from '../../../shared/contract/files'
import { LibraryFileSchema } from '../../../shared/contract/library'
import { AuditPageSchema } from '../../../shared/contract/audit'
import { MeSchema } from '../../../shared/contract/me'
import { InviteInputSchema, MemberRecordSchema, MemberRoleSchema, PhotoResultSchema, RoleChangeInputSchema } from '../../../shared/contract/members'
import { MemoryDataSchema, MemoryForgetInputSchema, MemoryLineSchema } from '../../../shared/contract/memory'
import { MemoryApproveInputSchema, ProposalStandingSchema, WaitingMemoryListSchema } from '../../../shared/contract/memory-approvals'
import { NotificationsListSchema, NotificationsReadInputSchema } from '../../../shared/contract/notifications'
import { pageOf } from '../../../shared/contract/paging'
import { BrandLogoSchema, SettingRecordSchema, SettingWriteInputSchema, SettingsListSchema } from '../../../shared/contract/settings'
import { ResultsAnswerSchema } from '../../../shared/contract/results'
import { UsageDataSchema } from '../../../shared/contract/usage'
import { BrandSkillDeleteInputSchema, BrandSkillSharingInputSchema, SkillDefSchema, SkillPageSchema, SkillReferenceSchema } from '../../../shared/contract/skill'
import { RoutineEnabledInputSchema, RoutineHistoryRunSchema, RoutineRevInputSchema, RoutineRunChatSchema, RoutineRunInputSchema, RoutineStateSchema, RoutinesListSchema } from '../../../shared/contract/routines'
import { RoutineDefSchema, RoutineRunSchema } from '../../../shared/contract/routine'
import { ROUTINE_RUNS_MAX } from '../../../shared/contract/keys'
import { FixResultSchema, KIND_KEYS, SetAsideBodySchema, StartFixBodySchema, StartFixResultSchema, TodayAnswerSchema, TodayAsideSchema, TodayCanSchema, TodayFixedSchema, TodayFixSchema, TodayProgressSchema, TodayProgressSourceSchema, TodayReceiptRowSchema, TodaySceneSchema, TodaySkippedToolSchema, TodaySummaryReadSchema } from '../../../shared/contract/today'
import { PicksReadSchema } from '../../../shared/contract/picks'
import { ProblemSchema } from '../../../shared/contract/problem'
import type { Problem } from '../../../shared/contract/problem'
import { ReorderLineSchema, ReorderSchema } from '../../../shared/contract/reorder'
import type { TodayAnswer, TodayAside, TodayCan, TodayFix, TodayReceiptRow } from '../../../shared/contract/today'
import { z } from 'zod'
import { ChatIdsInputSchema, ChatListSchema, ChatPageSchema, ChatPinInputSchema, ChatRenameInputSchema, ChatSummarySchema, StoredMessageSchema } from '../../../shared/contract/chats'
import { MessagePartSchema } from '../../../shared/contract/chat'
import type { UnknownPart } from '../read-parts'
import { ModelModeSchema } from '../../../shared/contract/model'
import { CreateChatInputSchema } from '../../../shared/contract/requests'
import { ActiveRunsSchema, ChatEventSchema, PartEventSchema, PauseStateSchema, SendTurnInputSchema, SendTurnResultSchema, SocketServerMsgSchema, acceptsChatVersion } from '../../../shared/contract/runs'
import { TraceSchema } from '../../../shared/contract/trace'
import { DataExportCheckSchema } from '../../../shared/contract/data-access-check'
import { ToolDisconnectResultSchema, ToolPausedInputSchema, ToolListSchema, ToolPausedResultSchema, ToolsDataSchema } from '../../../shared/contract/tools'
import { PutSlackTeammateSchema, SlackLinkStartSchema, SlackTeammateSchema, TeammateChannelChoicesSchema } from '../../../shared/contract/slack'
import { AvailableChannelsSchema, NotifyChannelListSchema, PutNotifyChannelsSchema } from '../../../shared/contract/notify-slack'
import { ActionCardSchema, ActionItemsPageSchema, ActionsListSchema, AnswerActionInputSchema, ResolveActionInputSchema, StopActionInputSchema, WithdrawActionInputSchema } from '../../../shared/contract/actions'
import { PermissionSchema, PermissionsListSchema, RemovePermissionInputSchema } from '../../../shared/contract/permissions'
import { AnswerQuestionInputSchema, QuestionSchema, QuestionsListSchema } from '../../../shared/contract/questions'
import { ChatJobSchema } from '../../../shared/contract/jobs'
import { CeilingListSchema, CeilingRowSchema, UpdateCeilingInputSchema } from '../../../shared/contract/ceiling'
import { AddCheckRuleSchema, CheckRuleSchema, LeftOutSchema } from '../../../shared/contract/check-rules'
import { SEVERITIES } from '../../../shared/contract/today-kinds'
import type { LeftOutCount } from '../../../shared/contract/today-reasons'
import {
  ConfirmToolsInputSchema, ConfirmToolsResultSchema, ConnectionAboutDraftSchema, ConnectionCheckResultSchema, ConnectionCredentialInputSchema, ConnectionDetailSchema, ConnectionSignInStartSchema, ConnectionToolsAnswerSchema,
  ConnectionTrustedInputSchema, ConnectionTrustedResultSchema, DetectAnswerSchema, DetectInputSchema, PrepareConnectionInputSchema, RemoveConnectionResultSchema, UpdateConnectionInputSchema,
} from '../../../shared/contract/connections'

/** Route 58's answer (and a conflict's record) as the client reads it: `TodayAsideSchema` with unknown keys dropped, as in `TodayAnswerReadSchema`. */
export const TodayAsideReadSchema: z.ZodType<TodayAside> = z.object(TodayAsideSchema.shape)

const isKindKey = (k: string) => (KIND_KEYS as readonly string[]).includes(k)

/** A card as Today's read takes it: unknown keys dropped on it and in its reorder sum, and `reorderShort` read as `reorder`. Stock days that don't read cost the card its chart, never the page. */
const LINE = ReorderLineSchema.shape
const ReorderRead = z.object({ ...ReorderSchema.shape, lines: z.array(z.object({ ...LINE, overdue: z.object(LINE.overdue.unwrap().shape).optional() })).min(1) })
const ProblemRead = z.object({ ...ProblemSchema.shape, reorder: ReorderRead.optional(), reorderShort: ReorderRead.optional(), stockDays: ProblemSchema.shape.stockDays.catch(undefined) })
  .transform(({ reorderShort, ...p }): Problem => (reorderShort === undefined ? p : { ...p, reorder: reorderShort }))

const SCENE = TodaySceneSchema.shape
/**
 * The scenes' fields as the client reads them, unknown keys dropped at every level (as above), each defaulting to
 * nothing to show when it is missing: a tab on this build reading a server from before them (a rollback) still opens Today.
 * A receipt row of a kind this build doesn't know is left out, and the picks read as `PicksReadSchema` says.
 */
const OffToolsRead = z.array(z.object(SCENE.offTools.unwrap().element.shape)).optional()
const TodaySceneRead = {
  handled: z.array(z.object({ item: ProblemRead, aside: TodayAsideReadSchema })).default([]),
  previous: z.array(ProblemRead).default([]),
  progress: z.object({ ...TodayProgressSchema.shape, sources: z.array(z.object(TodayProgressSourceSchema.shape)), offTools: OffToolsRead }).nullable().default(null),
  receipt: z.array(z.object({ ...TodayReceiptRowSchema.shape, key: z.string() }))
    .transform(rows => rows.filter((r): r is TodayReceiptRow => isKindKey(r.key))).nullable().default(null),
  skippedTool: SCENE.skippedTool.default(null),
  // A reason a newer server adds reads as the plain one: the tool wasn't read.
  skippedTools: z.array(z.object({ ...TodaySkippedToolSchema.shape, reason: TodaySkippedToolSchema.shape.reason.catch(TodaySkippedToolSchema.shape.reason.enum.not_read) })).optional(),
  offTools: OffToolsRead,
  // A severity this build doesn't know reads as the urgent one: what a rule left out is never said to matter less than it does.
  leftOut: z.array(z.object({ ...LeftOutSchema.shape, kind: z.string(), sev: LeftOutSchema.shape.sev.catch(SEVERITIES[1]) }))
    .transform(all => all.filter((l): l is LeftOutCount => isKindKey(l.kind))).optional(),
  stoppedMeta: z.object({ ...SCENE.stoppedMeta.unwrap().unwrap().shape, offTools: OffToolsRead }).nullable().optional(),
  picks: PicksReadSchema.nullable().default(null),
}

/**
 * An open fix, a closed one and what a button can do, as the client reads them. Unknown keys are dropped, and an entry
 * whose state, result or step this build doesn't know is left out: its card then offers what it did before fixes.
 */
const FixResultRead = z.object(FixResultSchema.shape)
const TodayFixReadSchema: z.ZodType<TodayFix> = z.object({ ...TodayFixSchema.shape, result: FixResultRead.optional() })
const TodayFixedRead = z.object({ ...TodayFixedSchema.shape, result: FixResultRead })
const [CanAgent, CanSetup, CanGuide] = TodayCanSchema.options
const TodayCanRead: z.ZodType<TodayCan> = z.discriminatedUnion('mode', [
  z.object(CanAgent.shape), z.object({ ...CanSetup.shape, step: z.object(CanSetup.shape.step.shape) }), z.object(CanGuide.shape),
])
const known = <T,>(entry: z.ZodType<T>) => (v: unknown): T[] => { const r = entry.safeParse(v); return r.success ? [r.data] : [] }
const knownById = <T,>(entry: z.ZodType<T>) => z.record(z.string(), z.unknown())
  .transform(all => Object.fromEntries(Object.entries(all).flatMap(([id, v]) => known(entry)(v).map(x => [id, x] as const))))

const CheckRuleRead = z.object(CheckRuleSchema.shape)

/**
 * Route 57 as the client reads it: the server's strict `TodayAnswerSchema` with unknown keys dropped, not refused, at
 * every object level. The app reloads only when a chunk fails to load, so a tab open across a deploy that adds a key
 * (such as `newAt` and `check`) would otherwise fail every Today read until a reload. The server stays strict. A value
 * a newer build adds (a receipt row's kind, the figures' tool, a pick's kind or icon) degrades as its read schema says.
 */
export const TodayAnswerReadSchema: z.ZodType<TodayAnswer> = z.object({
  ...TodayAnswerSchema.shape,
  items: z.array(ProblemRead),
  aside: z.record(z.string(), TodayAsideReadSchema),
  check: z.object(TodayAnswerSchema.shape.check.shape),
  fixes: knownById(TodayFixReadSchema).optional(),
  fixed: z.array(z.unknown()).transform(all => all.flatMap(known(TodayFixedRead))).optional(),
  can: knownById(TodayCanRead).optional(),
  summary: TodaySummaryReadSchema.nullable(),
  ...TodaySceneRead,
})

/**
 * The routine routes as the client reads them: the server's strict schemas with unknown keys dropped, not refused, at
 * each level that can grow (a routine, a run), as Today's read does: a tab open across a deploy that adds a key keeps
 * its Routines page.
 */
const RoutineDefRead = z.object(RoutineDefSchema.shape)
const RoutinesListReadSchema = z.object({ ...RoutinesListSchema.shape, routines: z.array(RoutineDefRead), deleted: z.array(RoutineDefRead) })
const RoutineStateReadSchema = z.object({ ...RoutineStateSchema.shape, routine: RoutineDefRead })
const RoutineRunHistoryReadSchema = z.object({ runs: z.array(z.object(RoutineHistoryRunSchema.shape)).max(ROUTINE_RUNS_MAX) })

/**
 * A stored message as the client reads it: a part of a type this build doesn't know is an `unknown` part, so one card a
 * newer server added doesn't fail the whole task. A known type is held to its own schema as strictly as on the server.
 */
const PART_TYPES: ReadonlySet<string> = new Set(MessagePartSchema.options.map(o => o.shape.type.value))
const UnknownPartRead = z.object({ type: z.string().refine(t => !PART_TYPES.has(t)) }).transform((): UnknownPart => ({ type: 'unknown' }))
const [storedUser, storedAgent, storedEvent] = StoredMessageSchema.options
const messagesRead = z.array(z.discriminatedUnion('role', [storedUser, storedAgent.extend({ part: z.union([MessagePartSchema, UnknownPartRead]) }), storedEvent]))
const RoutineRunChatReadSchema = z.object({ ...RoutineRunChatSchema.shape, messages: messagesRead })

// As on Today, a tab across a release can ignore new record fields. Only known permissions reach the UI.
const MeRead = z.object({ ...MeSchema.shape, can: z.object(MeSchema.shape.can.shape) })
const ReferencesRead = z.array(z.object(SkillReferenceSchema.shape))
const SkillRead = SkillDefSchema.extend({ references: ReferencesRead.optional() })
const SkillPageRead = z.object({ ...SkillPageSchema.shape, references: ReferencesRead.default([]) })

/**
 * `schema` as the client reads it: every object that refused a key it didn't know now drops it, however deep it sits.
 * Enums, unions, required fields and checks stay as they are. Only what the client reads goes through here: the shared
 * schemas stay strict for the server, which holds its own answers and its inputs to them.
 */
function lenient<T extends z.core.$ZodType>(schema: T): T {
  const def = (schema as unknown as z.core.$ZodTypes)._zod.def
  const to = (next: object): T => z.core.util.clone(schema, { ...def, ...next } as T['_zod']['def'])
  switch (def.type) {
    case 'object': {
      const refuses = def.catchall?._zod.def.type === 'never'
      const before = Object.entries(def.shape)
      const after = before.map(([k, v]) => [k, lenient(v)] as const)
      if (!refuses && after.every(([, v], i) => v === before[i][1])) return schema
      return to({ shape: Object.fromEntries(after), ...(refuses ? { catchall: undefined } : {}) })
    }
    case 'array': { const element = lenient(def.element); return element === def.element ? schema : to({ element }) }
    case 'union': { const options = def.options.map(o => lenient(o)); return options.every((o, i) => o === def.options[i]) ? schema : to({ options }) }
    case 'record': { const valueType = lenient(def.valueType); return valueType === def.valueType ? schema : to({ valueType }) }
    case 'lazy': return to({ getter: () => lenient(def.getter()) })
    case 'pipe': { const into = lenient(def.in); const out = lenient(def.out); return into === def.in && out === def.out ? schema : to({ in: into, out }) }
    default: {
      if (!('innerType' in def)) return schema
      const innerType = lenient(def.innerType)
      return innerType === def.innerType ? schema : to({ innerType })
    }
  }
}
const lenientAll = <T extends Record<string, z.core.$ZodType>>(all: T): T => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, lenient(v)])) as T

// A record over a fixed set of keys refuses any other, so its keys are read as an object's fields.
const Breakdown = UsageDataSchema.shape.breakdown
const UsageRead = z.object({ ...UsageDataSchema.shape, breakdown: z.object({ person: Breakdown.valueType, job: Breakdown.valueType, model: Breakdown.valueType, tool: Breakdown.valueType }) })

/** What each route answers with. */
export const ANSWERS = lenientAll({
  me: MeRead, settings: SettingsListSchema, setting: SettingRecordSchema, members: pageOf(MemberRecordSchema), member: MemberRecordSchema,
  audit: AuditPageSchema, photo: PhotoResultSchema, brandLogo: BrandLogoSchema, usage: UsageRead, results: ResultsAnswerSchema,
  // Routes 43 to 45.
  memory: MemoryDataSchema, memoryLine: MemoryLineSchema,
  // The waiting team facts (route 77; route 78 answers `memoryLine`).
  waitingMemory: WaitingMemoryListSchema,
  proposalStanding: ProposalStandingSchema,
  // Chats (routes 22 to 28 and 49), turns (29 to 33), pause (35 to 37) and the model list (38).
  // `files` defaults to none on the read only: a tab still running this build after a rollback reads the older server's
  // pages, which have no `files`, and must still open its chats.
  chatList: ChatListSchema, chatPage: ChatPageSchema.extend({ messages: messagesRead, files: ChatPageSchema.shape.files.default([]) }), chat: ChatSummarySchema, chatItems: z.object({ items: z.array(ChatSummarySchema) }),
  chatFile: UploadResultSchema, sendTurn: SendTurnResultSchema, ack: z.looseObject({}), activeRuns: ActiveRunsSchema, trace: TraceSchema, pause: PauseStateSchema,
  models: z.object({ default: z.string().nullable(), modes: z.array(ModelModeSchema) }),
  // The Tools page, routes C to E and the connect start.
  tools: ToolsDataSchema, toolPaused: ToolPausedResultSchema, toolDisconnect: ToolDisconnectResultSchema,
  // Activity (route 59) and the bell (route 60; route 61 answers `ack`).
  activityPage: ActivityPageSchema, notifications: NotificationsListSchema,
  // The Library (rows 62, 63, 65 and 66).
  libraryPage: LibraryPageSchema, libraryFile: LibraryFileSchema, libraryFiles: LibraryFilesSchema,
  // The Routines page (routes 52 to 56), and routes 86 and 175.
  routines: RoutinesListReadSchema, routineState: RoutineStateReadSchema, routineRun: RoutineRunSchema, routineRuns: RoutineRunHistoryReadSchema, routineRunChat: RoutineRunChatReadSchema,
  // Today (routes 57, 58 and 179; `todayFix` is a conflict's record).
  today: TodayAnswerReadSchema, todayAside: TodayAsideReadSchema, startFix: z.object(StartFixResultSchema.shape), todayFix: TodayFixReadSchema,
  // The store check's rules (routes 191 to 193): one this build can't read is left out. A removal answers 204: no body.
  checkRules: z.object({ rules: z.array(z.unknown()).transform(all => all.flatMap(known(CheckRuleRead))) }), checkRuleAdded: z.object({ rule: CheckRuleRead, added: z.boolean() }), checkRuleRemoved: z.undefined(),
  // The Slack notice channels, routes 73 to 75.
  notifyChannels: NotifyChannelListSchema, availableChannels: AvailableChannelsSchema,
  // Inhouse in Slack, routes 182 to 187.
  slackTeammate: SlackTeammateSchema, slackChannels: TeammateChannelChoicesSchema, slackLinkStart: SlackLinkStartSchema,
  // The skills list (route 79); a skill's instructions (route 84) and a deleted brand skill (route 85).
  skills: z.array(SkillRead), skillPage: SkillPageRead, skill: SkillRead,
  // Export everything's check (route 96).
  dataExportCheck: z.object(DataExportCheckSchema.shape),
  // The actions (routes 120 to 124), the permissions (110 and 111) and the questions (140 and 141).
  actions: ActionsListSchema, actionCard: ActionCardSchema, permissions: PermissionsListSchema, permission: PermissionSchema, questions: QuestionsListSchema, question: QuestionSchema,
  // A batch's full list (route 125).
  actionItems: ActionItemsPageSchema,
  // A chat's newest job (route 100) and a cancelled one (101).
  chatJob: ChatJobSchema,
  // The Inhouse ceiling (route 150) and one operation's row after a change (151).
  ceiling: CeilingListSchema, ceilingRow: CeilingRowSchema,
  // The Shopify page's list of what the agent does there (route 152).
  toolList: ToolListSchema,
  // A tool connected by address (routes 160 to 171). The key's route answers 204: no body.
  connectionDetect: DetectAnswerSchema, connection: ConnectionDetailSchema, connectionSignIn: ConnectionSignInStartSchema, connectionTools: ConnectionToolsAnswerSchema,
  connectionConfirmed: ConfirmToolsResultSchema, connectionKeySaved: z.undefined(), connectionTrusted: ConnectionTrustedResultSchema, connectionRemoved: RemoveConnectionResultSchema,
  connectionChecked: ConnectionCheckResultSchema,
  // A drafted about line (route 178).
  connectionAboutDraft: ConnectionAboutDraftSchema,
})

/** What each write sends. */
export const BODIES = {
  invite: InviteInputSchema, role: MemberRoleSchema, roleChange: RoleChangeInputSchema, settingWrite: SettingWriteInputSchema,
  memoryForget: MemoryForgetInputSchema,
  memoryApprove: MemoryApproveInputSchema,
  notificationsRead: NotificationsReadInputSchema,
  libraryWrite: LibraryWriteSchema,
  todayAside: SetAsideBodySchema, startFix: StartFixBodySchema, addCheckRule: AddCheckRuleSchema,
  routineEnabled: RoutineEnabledInputSchema, routineRun: RoutineRunInputSchema, routineRev: RoutineRevInputSchema,
  skillDelete: BrandSkillDeleteInputSchema, skillSharing: BrandSkillSharingInputSchema,
  createChat: CreateChatInputSchema, chatRename: ChatRenameInputSchema, chatPin: ChatPinInputSchema, chatIds: ChatIdsInputSchema, sendTurn: SendTurnInputSchema,
  toolPaused: ToolPausedInputSchema,
  notifyChannels: PutNotifyChannelsSchema,
  slackTeammate: PutSlackTeammateSchema,
  answerAction: AnswerActionInputSchema, resolveAction: ResolveActionInputSchema,
  // The asker's withdraw (route 126).
  withdrawAction: WithdrawActionInputSchema,
  stopAction: StopActionInputSchema,
  removePermission: RemovePermissionInputSchema, answerQuestion: AnswerQuestionInputSchema,
  updateCeiling: UpdateCeilingInputSchema,
  connectionDetect: DetectInputSchema, connectionPrepare: PrepareConnectionInputSchema, connectionCredential: ConnectionCredentialInputSchema, connectionConfirm: ConfirmToolsInputSchema,
  connectionTrusted: ConnectionTrustedInputSchema, connectionUpdate: UpdateConnectionInputSchema,
}

/**
 * What the socket sends the browser and the events inside its frames; `accepts` is whether this build reads a frame's version.
 * A live part of a type this build doesn't know is an `unknown` part, as in a stored message, so the turn has no silent hole.
 */
export const SOCKET = { message: lenient(SocketServerMsgSchema), event: lenient(z.union([ChatEventSchema, PartEventSchema.extend({ part: UnknownPartRead })])), accepts: acceptsChatVersion }
