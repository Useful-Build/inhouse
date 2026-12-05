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
import { GrantCreateInputSchema, GrantEndInputSchema, GrantsListSchema, SupportGrantSchema } from '../../../shared/contract/grants'
import { MeSchema } from '../../../shared/contract/me'
import { InviteInputSchema, MemberRecordSchema, MemberRoleSchema, PhotoResultSchema, RoleChangeInputSchema } from '../../../shared/contract/members'
import { MemoryDataSchema, MemoryForgetInputSchema, MemoryLineSchema } from '../../../shared/contract/memory'
import { MemoryApproveInputSchema, WaitingMemoryListSchema } from '../../../shared/contract/memory-approvals'
import { NotificationsListSchema, NotificationsReadInputSchema } from '../../../shared/contract/notifications'
import { pageOf } from '../../../shared/contract/paging'
import { SettingRecordSchema, SettingWriteInputSchema, SettingsListSchema } from '../../../shared/contract/settings'
import { UsageDataSchema } from '../../../shared/contract/usage'
import { BrandSkillDeleteInputSchema, BrandSkillSharingInputSchema, SkillDefSchema, SkillPageSchema } from '../../../shared/contract/skill'
import { TeamRequestCreateInputSchema, TeamRequestRecordSchema, TeamRequestWithdrawInputSchema, TeamRequestsListSchema } from '../../../shared/contract/team-requests'
import { RoutineEnabledInputSchema, RoutineRevInputSchema, RoutineRunAnswerSchema, RoutineRunHistorySchema, RoutineRunInputSchema, RoutineStateSchema, RoutinesListSchema } from '../../../shared/contract/routines'
import { SetAsideBodySchema, TodayAnswerSchema, TodayAsideSchema, TodaySummarySchema } from '../../../shared/contract/today'
import type { TodayAnswer, TodayAside, TodaySummary } from '../../../shared/contract/today'
import { z } from 'zod'
import { ChatIdsInputSchema, ChatListSchema, ChatPageSchema, ChatPinInputSchema, ChatRenameInputSchema, ChatSummarySchema } from '../../../shared/contract/chats'
import { ModelModeSchema } from '../../../shared/contract/model'
import { CreateChatInputSchema } from '../../../shared/contract/requests'
import { ActiveRunsSchema, ChatEventSchema, PauseStateSchema, SendTurnInputSchema, SendTurnResultSchema, SocketServerMsgSchema, acceptsChatVersion } from '../../../shared/contract/runs'
import { TraceSchema } from '../../../shared/contract/trace'
import { DataExportCheckSchema } from '../../../shared/contract/data-access-check'
import { ToolConnectResultSchema, ToolDisconnectResultSchema, ToolPausedInputSchema, ToolPausedResultSchema, ToolsDataSchema } from '../../../shared/contract/tools'
import { AvailableChannelsSchema, NotifyChannelListSchema, PutNotifyChannelsSchema } from '../../../shared/contract/notify-slack'
import { ActionCardSchema, ActionItemsPageSchema, ActionsListSchema, AnswerActionInputSchema, ResolveActionInputSchema, UndoActionInputSchema, WithdrawActionInputSchema } from '../../../shared/contract/actions'
import { PermissionSchema, PermissionsListSchema, RemovePermissionInputSchema } from '../../../shared/contract/permissions'
import { AnswerQuestionInputSchema, QuestionSchema, QuestionsListSchema } from '../../../shared/contract/questions'
import { ChatJobSchema } from '../../../shared/contract/jobs'
import { CeilingListSchema, CeilingRowSchema, UpdateCeilingInputSchema } from '../../../shared/contract/ceiling'
import {
  ConfirmToolsInputSchema, ConfirmToolsResultSchema, ConnectionCredentialInputSchema, ConnectionDetailSchema, ConnectionSignInStartSchema, ConnectionToolsAnswerSchema,
  DetectAnswerSchema, DetectInputSchema, PrepareConnectionInputSchema,
} from '../../../shared/contract/connections'

/**
 * Route 57 as the client reads it: the server's strict `TodayAnswerSchema` with unknown keys dropped, not refused, at
 * every object level. The app reloads only when a chunk fails to load, so a tab open across a deploy that adds a key
 * (as build 2 added `newAt` and `check`) would otherwise fail every Today read until a reload. The server stays strict.
 */
/** Route 58's answer (and a conflict's record) as the client reads it: `TodayAsideSchema` with unknown keys dropped, as above. */
export const TodayAsideReadSchema: z.ZodType<TodayAside> = z.object(TodayAsideSchema.shape)

const S = TodaySummarySchema.shape
/** Today build 2, PR 3: the summary as the client reads it, unknown keys dropped at every level (as above). */
export const TodaySummaryReadSchema: z.ZodType<TodaySummary> = z.object({
  ...S,
  sales: z.object(S.sales.unwrap().shape).nullable(),
  waiting: z.object(S.waiting.unwrap().shape).nullable(),
  refunds: z.object(S.refunds.unwrap().shape).nullable(),
})

export const TodayAnswerReadSchema: z.ZodType<TodayAnswer> = z.object({
  ...TodayAnswerSchema.shape,
  aside: z.record(z.string(), TodayAsideReadSchema),
  check: z.object(TodayAnswerSchema.shape.check.shape),
  summary: TodaySummaryReadSchema.nullable(),
})

/** What each route answers with. */
export const ANSWERS = {
  me: MeSchema, settings: SettingsListSchema, setting: SettingRecordSchema, members: pageOf(MemberRecordSchema), member: MemberRecordSchema,
  audit: AuditPageSchema, grants: GrantsListSchema, grant: SupportGrantSchema, photo: PhotoResultSchema, usage: UsageDataSchema,
  // P3 (W6): routes 43 to 45.
  memory: MemoryDataSchema, memoryLine: MemoryLineSchema,
  // P6a (W2): the waiting team facts (route 77; route 78 answers `memoryLine`).
  waitingMemory: WaitingMemoryListSchema,
  // P3 (W5): chats (routes 22 to 28 and 49), turns (29 to 33), pause (35 to 37) and the model list (38).
  chatList: ChatListSchema, chatPage: ChatPageSchema, chat: ChatSummarySchema, chatItems: z.object({ items: z.array(ChatSummarySchema) }),
  dictation: z.object({ text: z.string() }),
  chatFile: UploadResultSchema, sendTurn: SendTurnResultSchema, ack: z.looseObject({}), activeRuns: ActiveRunsSchema, trace: TraceSchema, pause: PauseStateSchema,
  models: z.object({ default: z.string().nullable(), modes: z.array(ModelModeSchema) }),
  // P5 (W3): the Tools page, routes C to E and W1's connect start.
  tools: ToolsDataSchema, toolPaused: ToolPausedResultSchema, toolDisconnect: ToolDisconnectResultSchema, toolConnect: ToolConnectResultSchema,
  // P4 (W4): Activity (route 59) and the bell (route 60; route 61 answers `ack`).
  activityPage: ActivityPageSchema, notifications: NotificationsListSchema,
  // P4 (W5): the Library (rows 62, 63, 65 and 66).
  libraryPage: LibraryPageSchema, libraryFile: LibraryFileSchema, libraryFiles: LibraryFilesSchema,
  // P4 (W2): the Routines page (routes 52 to 56), and route 86.
  routines: RoutinesListSchema, routineState: RoutineStateSchema, routineRun: RoutineRunAnswerSchema, routineRuns: RoutineRunHistorySchema,
  // P4 (W3): Today (routes 57 and 58).
  today: TodayAnswerReadSchema, todayAside: TodayAsideReadSchema,
  // P5 (W4): the Slack notice channels, routes 73 to 75.
  notifyChannels: NotifyChannelListSchema, availableChannels: AvailableChannelsSchema,
  // P6a (W3): the skills list (route 79); a skill's instructions (route 84) and a deleted brand skill (route 85).
  skills: z.array(SkillDefSchema), skillPage: SkillPageSchema, skill: SkillDefSchema,
  // P6a (W3): requests to the Inhouse team (routes 80, 81 and 83).
  teamRequests: TeamRequestsListSchema, teamRequest: TeamRequestRecordSchema,
  // P8a D: Export everything's check (route 96).
  dataExportCheck: DataExportCheckSchema,
  // Stage 1 M2 (N18): the actions (routes 120 to 124), the permissions (110 and 111) and the questions (140 and 141).
  actions: ActionsListSchema, actionCard: ActionCardSchema, permissions: PermissionsListSchema, permission: PermissionSchema, questions: QuestionsListSchema, question: QuestionSchema,
  // Stage 1 M3-U (N33): a batch's full list (route 125).
  actionItems: ActionItemsPageSchema,
  // Stage 1 M1-D (N3): a chat's newest job (route 100) and a cancelled one (101).
  chatJob: ChatJobSchema,
  // Stage 1 M3-C (N26): the Inhouse ceiling (route 150) and one operation's row after a change (151).
  ceiling: CeilingListSchema, ceilingRow: CeilingRowSchema,
  // Stage 1 M4-U1: a tool connected by address (routes 160 to 169). The key's route answers 204: no body.
  connectionDetect: DetectAnswerSchema, connection: ConnectionDetailSchema, connectionSignIn: ConnectionSignInStartSchema, connectionTools: ConnectionToolsAnswerSchema,
  connectionConfirmed: ConfirmToolsResultSchema, connectionKeySaved: z.undefined(),
}

/** What each write sends. */
export const BODIES = {
  invite: InviteInputSchema, role: MemberRoleSchema, roleChange: RoleChangeInputSchema, grantCreate: GrantCreateInputSchema,
  grantEnd: GrantEndInputSchema, settingWrite: SettingWriteInputSchema,
  memoryForget: MemoryForgetInputSchema,
  memoryApprove: MemoryApproveInputSchema,
  notificationsRead: NotificationsReadInputSchema,
  libraryWrite: LibraryWriteSchema,
  todayAside: SetAsideBodySchema,
  teamRequestCreate: TeamRequestCreateInputSchema, teamRequestWithdraw: TeamRequestWithdrawInputSchema,
  routineEnabled: RoutineEnabledInputSchema, routineRun: RoutineRunInputSchema, routineRev: RoutineRevInputSchema,
  skillDelete: BrandSkillDeleteInputSchema, skillSharing: BrandSkillSharingInputSchema,
  createChat: CreateChatInputSchema, chatRename: ChatRenameInputSchema, chatPin: ChatPinInputSchema, chatIds: ChatIdsInputSchema, sendTurn: SendTurnInputSchema,
  toolPaused: ToolPausedInputSchema,
  notifyChannels: PutNotifyChannelsSchema,
  // Stage 1 M2 (N18).
  answerAction: AnswerActionInputSchema, undoAction: UndoActionInputSchema, resolveAction: ResolveActionInputSchema,
  // Stage 1 M3-U (N25): the asker's withdraw (route 126).
  withdrawAction: WithdrawActionInputSchema,
  removePermission: RemovePermissionInputSchema, answerQuestion: AnswerQuestionInputSchema,
  // Stage 1 M3-C (N26).
  updateCeiling: UpdateCeilingInputSchema,
  // Stage 1 M4-U1.
  connectionDetect: DetectInputSchema, connectionPrepare: PrepareConnectionInputSchema, connectionCredential: ConnectionCredentialInputSchema, connectionConfirm: ConfirmToolsInputSchema,
}

/** What the socket sends the browser and the events inside its frames; `accepts` is whether this build reads a frame's version. */
export const SOCKET = { message: SocketServerMsgSchema, event: ChatEventSchema, accepts: acceptsChatVersion }
