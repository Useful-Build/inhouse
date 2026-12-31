// The route table (p2-design section 3). Orchestrator only: a worker's module exports its handlers and its PR body
// lists the routes; the orchestrator adds them here. Every route also has a row in access-matrix.ts.
import { accessMatrix, canRows } from './access-matrix.ts'
import type { LiveList } from '../shared/contract/keys.ts'
import type { AuthStores, Principal } from './auth/index.ts'
import type { RequireObject } from './auth/matrix.ts'
import { meHandler } from './auth/me-handler.ts'
import { changeMemberRole, inviteMember, listMembers, removeMember } from './api/members.ts'
import { exportAudit, readAudit } from './api/audit.ts'
import { deletePhoto, getMemberPhoto, putPhoto } from './api/photo.ts'
import { deleteBrandLogo, getBrandLogo, putBrandLogo } from './api/brand-logo.ts'
import { health } from './ops/health.ts'
import { getBrandSettings, getPersonalSettings, getTechnicalSettings, putBrandSetting, putPersonalSetting, putTechnicalSetting } from './api/settings.ts'
import { SECURITY_HEADERS, apiError } from './http.ts'
import { clientError } from '../worker/client-error.ts'
// P3's routes (p3-design section 3): each in its owner's file.
import { createChat, deleteChats, getChat, listChats, openedChat, pinChat, renameChat, resetSession, restoreChats } from './api/chats.ts'
import { activeRuns, getTrace, interruptTurn, sendTurn, stopTurn } from './api/runs.ts'
import { cancelJob, getChatJob } from './api/jobs.ts'
import { openSocket } from './api/socket.ts'
import { getPause, pauseAgent, resumeAgent } from './api/pause.ts'
import { listModels } from './api/models.ts'
import { getFile, getFilePreview, listChatFiles, uploadAttachment } from './api/attachments.ts'
import { getDictationModelFile } from './api/dictation-model.ts'
import { getUsage } from './usage/api.ts'
import { forgetBrandMemory, forgetPersonalMemory, listMemory } from './api/memory.ts'
import { approveBrandMemory, listWaitingMemory, readProposal } from './api/memory-approvals.ts'
import { drainState, startDrain, undrain } from './ops/drain.ts'
// P4 W2 (p4-w2.md section 9): the Routines page's routes.
import { deleteBrandSkill, listSkills, readSkill, setBrandSkillSharing } from './api/skills.ts'
import { deleteRoutine, listRoutineRuns, listRoutines, purgeRoutine, readRoutineRunChat, restoreRoutine, runRoutineNow, setRoutineEnabled } from './api/routines.ts'
import { alarmNow } from './ops/alarm-now.ts'
import { testFakes } from './ops/fakes-hook.ts'
import { warmup } from './ops/warmup.ts'
import { reviveTask } from './ops/revive.ts'
// P4 W4: Activity and the bell (rows 59 to 61).
import { listActivity } from './api/activity.ts'
import { listNotifications, markNotificationsRead } from './api/bell.ts'
// P4 W3: Today (rows 57 and 58).
import { getResults } from './api/results.ts'
import { getToday, putAside, startFix } from './api/today.ts'
import { addCheckRule, listCheckRules, removeCheckRule } from './api/check-rules.ts'
// P4 W5: the Library (rows 62 to 66).
import { deleteLibraryFiles, downloadLibraryFile, listLibrary, previewLibraryFile, restoreLibraryFiles, uploadLibraryFile } from './api/library.ts'
// P8a F2: Shopify's privacy webhooks (rows 91 to 93, `webhookRoutes`) and the runbook's close (row 94).
import { customersDataRequest, customersRedact, shopRedact, closePrivacyRequest } from './packs/webhooks.ts'
import type { WebhookHandler } from './webhooks/serve.ts'
// P8a D: Data and access's Export everything (row 95).
import { checkExport, exportEverything } from './api/data-access.ts'
// Stage 1 M2-A: the permissions a person can see and remove.
import { listPermissions, removePermission } from './api/permissions.ts'
// Stage 1 M2-B: the outbox's cards and a person's answers to them.
import { answerAction, getAction, listActionItems, listActions, resolveAction, stopAction, withdrawAction } from './api/actions.ts'
// Stage 1 M2-Q: the questions asked of a person, and answering one.
import { answerQuestionRoute, listQuestions } from './api/questions.ts'
// Stage 1 M3-C: the Inhouse ceiling ("What the agent can do").
import { getCeiling, putCeiling } from './api/ceiling.ts'
import { getShopifyTools } from './api/tool-list.ts'
// Stage 1 M4 (section 6 of the M4 plan): connecting a tool by address. M4-R2 lands every row; each owner fills its file.
import { getConnection, prepareConnection, removeConnection, removeLeftConnections, updateConnection } from './api/tool-connections/registry.ts'
import { checkConnection, detectConnection } from './api/tool-connections/detect.ts'
import { setConnectionTrusted } from './api/tool-connections/trusted.ts'
import { startConnectionSignIn } from './api/tool-connections/signin.ts'
import { setConnectionCredential } from './api/tool-connections/credential.ts'
import { getClientId } from './api/tool-connections/client-id.ts'
import type { PublicContext } from './api/tool-connections/client-id.ts'
import { confirmConnectionTools, listConnectionTools } from './api/tool-connections/tools.ts'
import { draftConnectionAbout } from './api/tool-connections/draft-about.ts'
import { getConnectionIcon } from './api/tool-connections/icon.ts'
// P5 (p5-w1 section 9): an Admin connects an OAuth tool through the hub's ConnectGateway.
import { connectCallback } from './api/connect.ts'
import { toolsConnectionsOf, toolsDepsOf, toolsHandlers } from './api/tools.ts'
import { toolsAccounts } from './api/tools-accounts.ts'
import { storesOf } from './db/handler-kit.ts'
// P5 (p5-w4 section 10): the notice channel list.
import { availableNotifyChannels, listNotifyChannels, putNotifyChannels } from './notify-slack/routes.ts'
// Inhouse in Slack (rows 182 to 187), and Slack's own signed requests (rows 180 and 181, `webhookRoutes`).
import { finishSlackLink, getSlack, listSlackChannels, putSlack, removeSlackLink, startSlackLink } from './slack/routes.ts'
import { slackActions, slackEvents } from './slack/webhooks.ts'

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'

/** The Worker env's D1 and R2 bindings, whatever they're named. */
type StorageBinding = { [K in keyof Env]: Env[K] extends D1Database | R2Bucket ? K : never }[keyof Env]

/**
 * The bindings a store wraps, kept out of every handler's `env` (api.ts drops them at runtime too): `DB` (D1, every
 * store) and `FILES` (R2, W2's photo and file stores). A handler reaches D1 and R2 only through its stores. A new D1
 * or R2 binding fails the type check below until it's listed here.
 */
export const STORE_BINDINGS = ['DB', 'FILES'] as const satisfies readonly StorageBinding[]
type Unlisted = Exclude<StorageBinding, (typeof STORE_BINDINGS)[number]>
const everyStorageBindingListed: [Unlisted] extends [never] ? true : Unlisted = true
void everyStorageBindingListed

/** The env a handler gets: the Worker env without the store bindings. */
export type HandlerEnv = Omit<Env, (typeof STORE_BINDINGS)[number]>

export interface HandlerContext {
  request: Request
  /** The Worker env without `DB` and `FILES` (`STORE_BINDINGS`): D1 and R2 only through `stores`. */
  env: HandlerEnv
  ctx: ExecutionContext
  principal: Principal
  /** The `:name` segments of the route's pattern. */
  params: Record<string, string>
  requestId: string
  /** The request's one clock (api.ts reads it once): a handler never calls `Date.now()`. */
  nowMs: number
  /**
   * The request's stores. Every call throws once an object check has refused (a swallowed `AccessRefused` can't
   * write). Absent on a `report` row: its handler can only log.
   *
   * The store contract (W2): a store method takes data and returns data. No method hands out a writer: no transaction
   * or batch callback, no statement or batch builder, no sub-store or handle returned from a call. The closing is
   * checked only when a method is called, so a writer handed out before a refusal would still write after it.
   */
  stores?: AuthStores
  /**
   * On a row whose rule needs the object (`personal`): call `requireObject` with it
   * before acting. It throws on refusal (403); a 2xx without a passing call becomes 500.
   */
  access: { requireObject: RequireObject }
}

export type Handler = (c: HandlerContext) => Promise<Response>

/**
 * `pattern` is a path such as `/api/members/:id/role`; a `:name` segment matches one non-empty path segment. A write
 * row says which live lists its 2xx changes (`changes`, maybe none), and the request path tells the open tabs
 * (api.ts): a write row without the field is a type error, so no write is missed by accident. A read names lists only
 * when it writes (the sign-in's return, which answers with a redirect).
 */
export type Route =
  | { readonly method: 'GET'; readonly pattern: string; readonly handler: Handler; readonly changes?: readonly LiveList[] }
  | { readonly method: Exclude<Method, 'GET'>; readonly pattern: string; readonly handler: Handler; readonly changes: readonly LiveList[] }

/**
 * Hardening's reporter (worker/client-error.ts, shared with the demo Worker and left as is) with section 4's error
 * bodies: its bare 400, 403, 413 and 429 become `invalid`, `forbidden`, `invalid` with reason `too_large` and
 * `rate_limited` (keeping `Retry-After`); any other status passes through.
 */
export async function reportClientError(request: Request): Promise<Response> {
  const res = await clientError(request, SECURITY_HEADERS)
  switch (res.status) {
    case 400: return apiError('invalid')
    case 403: return apiError('forbidden')
    case 413: return apiError('invalid', { reason: 'too_large' })
    case 429: {
      const retry = res.headers.get('Retry-After')
      return apiError('rate_limited', retry === null ? {} : { headers: { 'Retry-After': retry } })
    }
    default: return res
  }
}

/** P5 W3's Tools handlers: the hub's `HUB_CONNECT` binding (route C's read carrying the test shop in test and eval builds, #337) and W1's connector store. */
const tools = toolsHandlers(c => ({
  ...toolsDepsOf(c.env), accounts: toolsAccounts(storesOf(c).connectors, storesOf(c).permissions),
  connections: { ...toolsConnectionsOf(c.env, storesOf(c).toolConnections), removeLeft: removeLeftConnections },
}))

/** One route per access-matrix row, in the table's order (the row numbers of p2-design section 3). */
export const routes: readonly Route[] = [
  /* 1 */ { method: 'GET', pattern: '/api/health', handler: health },
  /* 2 */ { method: 'GET', pattern: '/api/me', handler: meHandler({ rows: accessMatrix, canRows }) },
  /* 3 */ { method: 'GET', pattern: '/api/members', handler: listMembers },
  /* 4 */ { method: 'POST', pattern: '/api/members/invites', handler: inviteMember, changes: ['members'] },
  /* 5 */ { method: 'PUT', pattern: '/api/members/:id/role', handler: changeMemberRole, changes: ['members', 'meta'] },
  /* 6 */ { method: 'DELETE', pattern: '/api/members/:id', handler: removeMember, changes: ['members'] },
  /* 7 */ { method: 'GET', pattern: '/api/settings/personal', handler: getPersonalSettings },
  /* 8 */ { method: 'PUT', pattern: '/api/settings/personal/:key', handler: putPersonalSetting, changes: ['personal'] },
  /* 9 */ { method: 'GET', pattern: '/api/settings/brand', handler: getBrandSettings },
  /* 10 */ { method: 'PUT', pattern: '/api/settings/brand/:key', handler: putBrandSetting, changes: ['meta', 'usage'] },
  /* 11 */ { method: 'GET', pattern: '/api/settings/technical', handler: getTechnicalSettings },
  /* 12 */ { method: 'PUT', pattern: '/api/settings/technical/:key', handler: putTechnicalSetting, changes: ['meta'] },
  /* 13 */ { method: 'PUT', pattern: '/api/photo', handler: putPhoto, changes: ['members'] },
  /* 14 */ { method: 'DELETE', pattern: '/api/photo', handler: deletePhoto, changes: ['members'] },
  /* 15 */ { method: 'GET', pattern: '/api/members/:id/photo', handler: getMemberPhoto },
  /* 196 */ { method: 'PUT', pattern: '/api/brand/logo', handler: putBrandLogo, changes: ['meta'] },
  /* 197 */ { method: 'DELETE', pattern: '/api/brand/logo', handler: deleteBrandLogo, changes: ['meta'] },
  /* 198 */ { method: 'GET', pattern: '/api/brand/logo', handler: getBrandLogo },
  /* 19 */ { method: 'GET', pattern: '/api/audit', handler: readAudit },
  /* 20 */ { method: 'GET', pattern: '/api/audit/export.csv', handler: exportAudit },
  // A report row, so no stores.
  /* 21 */ { method: 'POST', pattern: '/api/client-error', handler: async ({ request }) => reportClientError(request), changes: [] },
  /* 22 */ { method: 'GET', pattern: '/api/chats', handler: listChats },
  /* 23 */ { method: 'POST', pattern: '/api/chats', handler: createChat, changes: ['chat'] },
  /* 24 */ { method: 'GET', pattern: '/api/chats/:id', handler: getChat },
  /* 25 */ { method: 'PUT', pattern: '/api/chats/:id/title', handler: renameChat, changes: ['chat'] },
  /* 26 */ { method: 'PUT', pattern: '/api/chats/:id/pin', handler: pinChat, changes: ['chat'] },
  /* 27 */ { method: 'POST', pattern: '/api/chats/delete', handler: deleteChats, changes: ['chat'] },
  /* 28 */ { method: 'POST', pattern: '/api/chats/restore', handler: restoreChats, changes: ['chat'] },
  // Row 177: the person opened their chat, for the not-read dot on their other tabs and devices.
  /* 177 */ { method: 'POST', pattern: '/api/chats/:id/opened', handler: openedChat, changes: ['chat'] },
  /* 29 */ { method: 'POST', pattern: '/api/chats/:id/turns', handler: sendTurn, changes: [] },
  /* 30 */ { method: 'POST', pattern: '/api/turns/:turnId/interrupt', handler: interruptTurn, changes: [] },
  /* 31 */ { method: 'POST', pattern: '/api/turns/:turnId/stop', handler: stopTurn, changes: [] },
  /* 32 */ { method: 'GET', pattern: '/api/runs/active', handler: activeRuns },
  /* 33 */ { method: 'GET', pattern: '/api/traces/:id', handler: getTrace },
  /* 34 */ { method: 'GET', pattern: '/api/socket', handler: openSocket },
  /* 35 */ { method: 'GET', pattern: '/api/pause', handler: getPause },
  /* 36 */ { method: 'POST', pattern: '/api/pause', handler: pauseAgent, changes: ['meta'] },
  /* 37 */ { method: 'POST', pattern: '/api/resume', handler: resumeAgent, changes: ['meta'] },
  /* 38 */ { method: 'GET', pattern: '/api/models', handler: listModels },
  /* 39 */ { method: 'POST', pattern: '/api/chats/:id/attachments', handler: uploadAttachment, changes: [] },
  /* 40 */ { method: 'GET', pattern: '/api/chats/:id/files', handler: listChatFiles },
  /* 41 */ { method: 'GET', pattern: '/api/files/:fileId', handler: getFile },
  /* 42 */ { method: 'GET', pattern: '/api/usage', handler: getUsage },
  /* 43 */ { method: 'GET', pattern: '/api/memory', handler: listMemory },
  /* 44 */ { method: 'PUT', pattern: '/api/memory/personal/:id/forgotten', handler: forgetPersonalMemory, changes: ['memory'] },
  /* 45 */ { method: 'PUT', pattern: '/api/memory/brand/:id/forgotten', handler: forgetBrandMemory, changes: ['memory', 'notifications'] },
  /* 46 */ { method: 'POST', pattern: '/api/ops/drain', handler: startDrain, changes: [] },
  /* 47 */ { method: 'GET', pattern: '/api/ops/drain', handler: drainState },
  /* 50 */ { method: 'DELETE', pattern: '/api/ops/drain', handler: undrain, changes: [] }, // the test build's undrain (404 elsewhere), after 47 so the sweep's DELETE follows its POST
  /* 48 */ { method: 'POST', pattern: '/api/ops/warmup', handler: warmup, changes: [] },
  /* 49 */ { method: 'POST', pattern: '/api/chats/:id/session/reset', handler: resetSession, changes: [] },
  /* 51 */ { method: 'POST', pattern: '/api/ops/tasks/revive', handler: reviveTask, changes: [] },
  // P4 wave 4 (p4-w6.md OC 2): the test build's alarm-now control (404 elsewhere). P4's product routes are rows 52 to 66.
  /* 67 */ { method: 'POST', pattern: '/api/ops/alarm', handler: alarmNow, changes: [] },
  // P4 W4 (p4-w4.md section 3): Activity and the bell.
  /* 59 */ { method: 'GET', pattern: '/api/activity', handler: listActivity },
  /* 60 */ { method: 'GET', pattern: '/api/notifications', handler: listNotifications },
  /* 61 */ { method: 'POST', pattern: '/api/notifications/read', handler: markNotificationsRead, changes: ['notifications'] },
  // P4 W3 (p4-w3.md section 5): Today.
  /* 57 */ { method: 'GET', pattern: '/api/today', handler: getToday },
  /* 58 */ { method: 'PUT', pattern: '/api/today/:id/aside', handler: putAside, changes: ['problems'] },
  // Row 179: a fix of a card's problem, in a task of the caller's own.
  /* 179 */ { method: 'POST', pattern: '/api/today/:id/fix', handler: startFix, changes: ['problems', 'chat'] },
  // Row 190: what was found, approved, done and held, counted from the records.
  /* 190 */ { method: 'GET', pattern: '/api/results', handler: getResults },
  // Rows 191 to 193: the team's rules for the store check.
  /* 191 */ { method: 'GET', pattern: '/api/today/rules', handler: listCheckRules },
  /* 192 */ { method: 'POST', pattern: '/api/today/rules', handler: addCheckRule, changes: ['activity'] },
  /* 193 */ { method: 'DELETE', pattern: '/api/today/rules/:id', handler: removeCheckRule, changes: ['activity'] },
  // P4 W5 (p4-w5.md section 3): the Library.
  /* 62 */ { method: 'GET', pattern: '/api/library', handler: listLibrary },
  /* 63 */ { method: 'POST', pattern: '/api/library/uploads', handler: uploadLibraryFile, changes: ['library', 'activity'] },
  /* 64 */ { method: 'GET', pattern: '/api/library/:id/download', handler: downloadLibraryFile },
  /* 65 */ { method: 'POST', pattern: '/api/library/delete', handler: deleteLibraryFiles, changes: ['library'] },
  /* 66 */ { method: 'POST', pattern: '/api/library/restore', handler: restoreLibraryFiles, changes: ['library'] },
  // S-20: an HTML or SVG file's preview (a sandboxed page, a picture).
  /* 172 */ { method: 'GET', pattern: '/api/library/:id/preview', handler: previewLibraryFile },
  // The speech model dictation runs in the browser, one file at a time.
  /* 195 */ { method: 'GET', pattern: '/api/dictation/model/:file', handler: getDictationModelFile },
  /* 174 */ { method: 'GET', pattern: '/api/files/:fileId/preview', handler: getFilePreview },
  // P4 W2 (p4-w2.md section 9): the Routines page.
  /* 52 */ { method: 'GET', pattern: '/api/routines', handler: listRoutines },
  /* 53 */ { method: 'PUT', pattern: '/api/routines/:id/enabled', handler: setRoutineEnabled, changes: ['routines'] },
  /* 54 */ { method: 'POST', pattern: '/api/routines/:id/run', handler: runRoutineNow, changes: ['routines'] },
  /* 55 */ { method: 'POST', pattern: '/api/routines/:id/delete', handler: deleteRoutine, changes: ['routines'] },
  /* 56 */ { method: 'POST', pattern: '/api/routines/:id/restore', handler: restoreRoutine, changes: ['routines'] },
  // "Remove now": a deleted routine leaves the deleted list for good.
  /* 194 */ { method: 'POST', pattern: '/api/routines/:id/purge', handler: purgeRoutine, changes: ['routines'] },
  // P5 W1 (p5-w1.md section 9): the sign-in's return. P5's rows start at 68; 68, the static Slack account's connect start,
  // is gone since open-tools T3b (a connection's sign-in starts at 165).
  // The one read that writes: the return connects the account, so its redirect tells the open Tools pages.
  /* 69 */ { method: 'GET', pattern: '/api/connect/callback', handler: connectCallback, changes: ['tools'] },
  // P5 W3: the Tools page (route C reads, D pauses or resumes, E disconnects), over W1's ConnectGateway and connector store.
  /* 70 */ { method: 'GET', pattern: '/api/tools', handler: tools.listTools },
  /* 71 */ { method: 'PUT', pattern: '/api/tools/:accountId/paused', handler: tools.setToolPaused, changes: ['tools'] },
  /* 72 */ { method: 'POST', pattern: '/api/tools/:accountId/disconnect', handler: tools.disconnectTool, changes: ['tools'] },
  // P5 W4 (p5-w4.md section 10): the Slack channels listed for notices (F reads, G picks through HUB_DELIVERY, H saves).
  /* 73 */ { method: 'GET', pattern: '/api/notify/channels', handler: listNotifyChannels },
  /* 74 */ { method: 'GET', pattern: '/api/notify/channels/available', handler: availableNotifyChannels },
  /* 75 */ { method: 'PUT', pattern: '/api/notify/channels', handler: putNotifyChannels, changes: ['channels', 'permissions'] },
  // Inhouse in Slack: its state, an Admin's choice, the channels to pick from, and a person linking their own Slack account.
  /* 182 */ { method: 'GET', pattern: '/api/slack', handler: getSlack },
  /* 183 */ { method: 'PUT', pattern: '/api/slack', handler: putSlack, changes: ['tools'] },
  /* 184 */ { method: 'GET', pattern: '/api/slack/channels', handler: listSlackChannels },
  /* 185 */ { method: 'POST', pattern: '/api/slack/link', handler: startSlackLink, changes: [] },
  /* 186 */ { method: 'GET', pattern: '/api/slack/link/callback', handler: finishSlackLink },
  /* 187 */ { method: 'DELETE', pattern: '/api/slack/link', handler: removeSlackLink, changes: [] },
  // P5 W5: the test build's test-fakes hook (404 elsewhere), for the connector API specs.
  /* 76 */ { method: 'POST', pattern: '/api/ops/test-fakes', handler: testFakes, changes: [] },
  // P6a: rows 77 to 85 (rows 68 to 76 are P5's; P6a holds 77 to 85 and 87 to 89; 86 is main's routine runs). W2's 77 and 78 (wired): the waiting team facts and
  // their approve or reject.
  /* 77 */ { method: 'GET', pattern: '/api/memory/waiting', handler: listWaitingMemory },
  /* 78 */ { method: 'PUT', pattern: '/api/memory/brand/:id/approved', handler: approveBrandMemory, changes: ['memory', 'notifications'] },
  // How one proposal stands, for its card in the chat that made it.
  /* 188 */ { method: 'GET', pattern: '/api/memory/brand/:id/proposals/:rev', handler: readProposal },
  // W3: the skills list.
  /* 79 */ { method: 'GET', pattern: '/api/skills', handler: listSkills },
  // Brand skills (master plan standing decision 6): a skill's instructions, and deleting a brand skill.
  /* 84 */ { method: 'GET', pattern: '/api/skills/:name', handler: readSkill },
  /* 85 */ { method: 'POST', pattern: '/api/skills/brand/:id/delete', handler: deleteBrandSkill, changes: ['skills'] },
  // Stage 2 A1: a person shares a brand skill with the team or takes it back (never an agent tool).
  /* 87 */ { method: 'POST', pattern: '/api/skills/brand/:id/sharing', handler: setBrandSkillSharing, changes: ['skills'] },
  // Master plan decision 8: a routine's own recent runs.
  /* 86 */ { method: 'GET', pattern: '/api/routines/:id/runs', handler: listRoutineRuns },
  /* 175 */ { method: 'GET', pattern: '/api/routines/:id/runs/:chatId', handler: readRoutineRunChat },
  // P8a F2: the runbook closes a Shopify privacy request once Inhouse support has acted on it (release only).
  /* 94 */ { method: 'POST', pattern: '/api/ops/privacy-requests/:id/close', handler: closePrivacyRequest, changes: [] },
  // P8a D: Data and access's Export everything, the brand's whole export as one streamed download.
  /* 95 */ { method: 'GET', pattern: '/api/data-access/export', handler: exportEverything },
  // P8a D: the page's check before it starts that download (the same plan, its size or refusal, nothing written).
  /* 96 */ { method: 'GET', pattern: '/api/data-access/export/check', handler: checkExport },
  // Stage 1 M2-A (rows 110 to 119): a person's "Always allow" permissions, and removing one.
  /* 110 */ { method: 'GET', pattern: '/api/permissions', handler: listPermissions },
  /* 111 */ { method: 'POST', pattern: '/api/permissions/:id/remove', handler: removePermission, changes: ['permissions'] },
  // Stage 1 M1-B (N3): a chat's long job, and its owner's Cancel.
  /* 100 */ { method: 'GET', pattern: '/api/chats/:id/job', handler: getChatJob },
  /* 101 */ { method: 'POST', pattern: '/api/jobs/:id/cancel', handler: cancelJob, changes: [] },
  // The outbox's cards (rows 120 to 129): answering and resolving one.
  /* 120 */ { method: 'GET', pattern: '/api/actions', handler: listActions },
  /* 121 */ { method: 'GET', pattern: '/api/actions/:id', handler: getAction },
  /* 122 */ { method: 'POST', pattern: '/api/actions/:id/answer', handler: answerAction, changes: [] },
  /* 124 */ { method: 'POST', pattern: '/api/actions/:id/resolve', handler: resolveAction, changes: [] },
  /* 125 */ { method: 'GET', pattern: '/api/actions/:id/items', handler: listActionItems },
  /* 126 */ { method: 'POST', pattern: '/api/actions/:id/withdraw', handler: withdrawAction, changes: [] },
  /* 127 */ { method: 'POST', pattern: '/api/actions/:id/stop', handler: stopAction, changes: [] },
  // Stage 1 M2-Q (rows 140 to 149): the open questions asked of a person, and answering one.
  /* 140 */ { method: 'GET', pattern: '/api/questions', handler: listQuestions },
  // The answer's notice, refused resume or not; the resume it starts sends only the chat's event (core.ts resumeDeferred).
  /* 141 */ { method: 'POST', pattern: '/api/questions/:id/answer', handler: answerQuestionRoute, changes: ['approvals', 'notifications'] },
  // Stage 1 M3-C (rows 150 to 159): the Inhouse ceiling, read and set one operation at a time.
  /* 150 */ { method: 'GET', pattern: '/api/ceiling', handler: getCeiling },
  /* 151 */ { method: 'PUT', pattern: '/api/ceiling/:operation', handler: putCeiling, changes: ['permissions'] },
  // Row 152: what the agent does in Shopify (its reads and its writes with their state), read by a Member too.
  /* 152 */ { method: 'GET', pattern: '/api/tools/shopify/tools', handler: getShopifyTools },
  // Stage 1 M4 (rows 160 to 171; 170, outside sign-in, is M4-O1b's): a tool connected by address. M4-R2's are 161 to 163
  // and 171; each other answers `not_built` until its package fills it (api/tool-connections/kit.ts).
  /* 160 */ { method: 'POST', pattern: '/api/tools/connections/detect', handler: detectConnection, changes: [] },
  /* 161 */ { method: 'POST', pattern: '/api/tools/connections', handler: prepareConnection, changes: ['tools'] },
  /* 162 */ { method: 'GET', pattern: '/api/tools/connections/:id', handler: getConnection },
  /* 163 */ { method: 'PUT', pattern: '/api/tools/connections/:id', handler: updateConnection, changes: ['tools'] },
  /* 164 */ { method: 'PUT', pattern: '/api/tools/connections/:id/trusted', handler: setConnectionTrusted, changes: ['tools'] },
  /* 165 */ { method: 'POST', pattern: '/api/tools/connections/:id/signin/start', handler: startConnectionSignIn, changes: [] },
  /* 166 */ { method: 'PUT', pattern: '/api/tools/connections/:id/credential', handler: setConnectionCredential, changes: ['tools'] },
  /* 167 */ { method: 'POST', pattern: '/api/tools/connections/:id/check', handler: checkConnection, changes: ['tools'] },
  /* 168 */ { method: 'GET', pattern: '/api/tools/connections/:id/tools', handler: listConnectionTools },
  /* 169 */ { method: 'PUT', pattern: '/api/tools/connections/:id/tools', handler: confirmConnectionTools, changes: ['tools'] },
  // A remove withdraws the tool's waiting cards in the same batch (outbox/connection-removed.ts).
  /* 171 */ { method: 'DELETE', pattern: '/api/tools/connections/:id', handler: removeConnection, changes: ['tools', 'approvals'] },
  // Row 178: a model drafts the about line from the connection's tools. It writes nothing (route 163 saves what the Admin confirms).
  /* 178 */ { method: 'POST', pattern: '/api/tools/connections/:id/about/draft', handler: draftConnectionAbout, changes: [] },
  // Row 176: a connected tool's own icon, served from our origin by its hash (api/tool-connections/icon.ts).
  /* 176 */ { method: 'GET', pattern: '/api/tools/connections/:id/icon/:hash', handler: getConnectionIcon },
]

/** A webhook route: served by server/index.ts before sign-in, its handler authenticating the request itself. */
export interface WebhookRoute { readonly method: 'POST'; readonly pattern: string; readonly handler: WebhookHandler }

/**
 * The closed list of routes outside sign-in: Shopify's privacy webhooks, authenticated by Shopify's HMAC, and Slack's
 * events and clicks, authenticated by Slack's signature and its age (slack/signature.ts). Each has a `webhook` row in access-matrix.ts, which `checkAccess` refuses to every principal, so
 * api.ts never serves one.
 */
export const webhookRoutes: readonly WebhookRoute[] = [
  /* 91 */ { method: 'POST', pattern: '/api/webhooks/shopify/customers-data-request', handler: customersDataRequest },
  /* 92 */ { method: 'POST', pattern: '/api/webhooks/shopify/customers-redact', handler: customersRedact },
  /* 93 */ { method: 'POST', pattern: '/api/webhooks/shopify/shop-redact', handler: shopRedact },
  /* 180 */ { method: 'POST', pattern: '/api/webhooks/slack/events', handler: slackEvents },
  /* 181 */ { method: 'POST', pattern: '/api/webhooks/slack/actions', handler: slackActions },
]

/** A route outside sign-in that isn't a webhook (route 170): served by server/index.ts before sign-in, from static config only. */
export interface PublicRoute { readonly method: 'GET'; readonly pattern: string; readonly handler: (c: PublicContext) => Promise<Response> }

/**
 * Stage 1 M4-O1b: the public Client ID Metadata Document (N40), the one route outside sign-in besides the webhooks.
 * Its row is a `webhook`-class row (access-matrix.ts: refused to every principal, so api.ts never serves it); it isn't
 * under /api/*, and reaches the Worker as a path no static file has.
 */
export const publicRoutes: readonly PublicRoute[] = [
  /* 170 */ { method: 'GET', pattern: '/oauth/client.json', handler: getClientId },
]

/** The route for this method and path, with its params, or null (404 `not_found`). */
export function matchRoute(table: readonly Route[], method: string, pathname: string): { route: Route; params: Record<string, string> } | null {
  const parts = pathname.split('/')
  for (const route of table) {
    if (route.method !== method) continue
    const want = route.pattern.split('/')
    if (want.length !== parts.length) continue
    const params: Record<string, string> = {}
    let ok = true
    for (let i = 0; i < want.length && ok; i++) {
      if (want[i].startsWith(':')) {
        if (parts[i] === '') ok = false
        else {
          try { params[want[i].slice(1)] = decodeURIComponent(parts[i]) } catch { ok = false }
        }
      } else if (want[i] !== parts[i]) ok = false
    }
    if (ok) return { route, params }
  }
  return null
}
