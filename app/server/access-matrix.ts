// The access matrix (p2-design section 3): one row per route in routes.ts, read by `checkAccess`, and the `CanRows`
// map `me().can` reads from the same rows. Orchestrator only. The test fixture keeps its own copy of the design's rows
// (server/testing/auth-fixtures.ts, `DESIGN_ROWS`), and matrix.test.ts checks the two are equal.

import type { AccessRow, CanRows } from './auth/matrix.ts'

export type { AccessRow }

export const accessMatrix: readonly AccessRow[] = [
  /* 1 */ { method: 'GET', pattern: '/api/health', class: 'open', allow: [], services: ['monitor'] },
  /* 2 */ { method: 'GET', pattern: '/api/me', class: 'baseline', allow: ['member', 'admin'], services: ['smoke'] },
  /* 3 */ { method: 'GET', pattern: '/api/members', class: 'baseline', allow: ['member', 'admin'] },
  /* 4 */ { method: 'POST', pattern: '/api/members/invites', class: 'baseline', allow: ['admin'] },
  /* 5 */ { method: 'PUT', pattern: '/api/members/:id/role', class: 'baseline', allow: ['admin'] },
  /* 6 */ { method: 'DELETE', pattern: '/api/members/:id', class: 'baseline', allow: ['admin'] },
  /* 7 */ { method: 'GET', pattern: '/api/settings/personal', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  /* 8 */ { method: 'PUT', pattern: '/api/settings/personal/:key', class: 'personal', allow: ['member', 'admin'] },
  /* 9 */ { method: 'GET', pattern: '/api/settings/brand', class: 'baseline', allow: ['member', 'admin'], services: ['smoke'] },
  /* 10 */ { method: 'PUT', pattern: '/api/settings/brand/:key', class: 'baseline', allow: ['admin'] },
  /* 11 */ { method: 'GET', pattern: '/api/settings/technical', class: 'baseline', allow: ['member', 'admin'] },
  /* 12 */ { method: 'PUT', pattern: '/api/settings/technical/:key', class: 'baseline', allow: ['admin'] },
  /* 13 */ { method: 'PUT', pattern: '/api/photo', class: 'personal', allow: ['member', 'admin'] },
  /* 14 */ { method: 'DELETE', pattern: '/api/photo', class: 'personal', allow: ['member', 'admin'] },
  /* 15 */ { method: 'GET', pattern: '/api/members/:id/photo', class: 'baseline', allow: ['member', 'admin'] },
  // Rows 196 to 198: the brand's logo. An Admin changes it, the whole team sees it.
  /* 196 */ { method: 'PUT', pattern: '/api/brand/logo', class: 'baseline', allow: ['admin'] },
  /* 197 */ { method: 'DELETE', pattern: '/api/brand/logo', class: 'baseline', allow: ['admin'] },
  /* 198 */ { method: 'GET', pattern: '/api/brand/logo', class: 'baseline', allow: ['member', 'admin'] },
  /* 19 */ { method: 'GET', pattern: '/api/audit', class: 'baseline', allow: ['member', 'admin'] },
  /* 20 */ { method: 'GET', pattern: '/api/audit/export.csv', class: 'baseline', allow: ['member', 'admin'] },
  /* 21 */ { method: 'POST', pattern: '/api/client-error', class: 'report', allow: ['member', 'admin'] },
  // P3 (p3-design section 3). A chat is its starter's (BD11), so its reads are `personal`; `smoke` reaches only its own chat.
  /* 22 */ { method: 'GET', pattern: '/api/chats', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  /* 23 */ { method: 'POST', pattern: '/api/chats', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  /* 24 */ { method: 'GET', pattern: '/api/chats/:id', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  /* 25 */ { method: 'PUT', pattern: '/api/chats/:id/title', class: 'personal', allow: ['member', 'admin'] },
  /* 26 */ { method: 'PUT', pattern: '/api/chats/:id/pin', class: 'personal', allow: ['member', 'admin'] },
  /* 27 */ { method: 'POST', pattern: '/api/chats/delete', class: 'personal', allow: ['member', 'admin'] },
  /* 28 */ { method: 'POST', pattern: '/api/chats/restore', class: 'personal', allow: ['member', 'admin'] },
  // Row 177: a chat's owner marks it opened (the not-read dot); `personal`, so only their own chat (decision 0032).
  /* 177 */ { method: 'POST', pattern: '/api/chats/:id/opened', class: 'personal', allow: ['member', 'admin'] },
  /* 29 */ { method: 'POST', pattern: '/api/chats/:id/turns', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  /* 30 */ { method: 'POST', pattern: '/api/turns/:turnId/interrupt', class: 'personal', allow: ['member', 'admin'] },
  /* 31 */ { method: 'POST', pattern: '/api/turns/:turnId/stop', class: 'personal', allow: ['member', 'admin'] },
  /* 32 */ { method: 'GET', pattern: '/api/runs/active', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  /* 33 */ { method: 'GET', pattern: '/api/traces/:id', class: 'personal', allow: ['member', 'admin'] },
  /* 34 */ { method: 'GET', pattern: '/api/socket', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  /* 35 */ { method: 'GET', pattern: '/api/pause', class: 'baseline', allow: ['member', 'admin'] },
  /* 36 */ { method: 'POST', pattern: '/api/pause', class: 'baseline', allow: ['admin'] },
  /* 37 */ { method: 'POST', pattern: '/api/resume', class: 'baseline', allow: ['admin'] },
  /* 38 */ { method: 'GET', pattern: '/api/models', class: 'baseline', allow: ['member', 'admin'], services: ['smoke'] },
  /* 39 */ { method: 'POST', pattern: '/api/chats/:id/attachments', class: 'personal', allow: ['member', 'admin'] },
  /* 40 */ { method: 'GET', pattern: '/api/chats/:id/files', class: 'personal', allow: ['member', 'admin'] },
  /* 41 */ { method: 'GET', pattern: '/api/files/:fileId', class: 'baseline', allow: ['member', 'admin'] },
  /* 42 */ { method: 'GET', pattern: '/api/usage', class: 'baseline', allow: ['member', 'admin'] },
  /* 43 */ { method: 'GET', pattern: '/api/memory', class: 'baseline', allow: ['member', 'admin'] },
  /* 44 */ { method: 'PUT', pattern: '/api/memory/personal/:id/forgotten', class: 'personal', allow: ['member', 'admin'] },
  /* 45 */ { method: 'PUT', pattern: '/api/memory/brand/:id/forgotten', class: 'baseline', allow: ['admin'] },
  /* 46 */ { method: 'POST', pattern: '/api/ops/drain', class: 'open', allow: [], services: ['release'] },
  /* 47 */ { method: 'GET', pattern: '/api/ops/drain', class: 'open', allow: [], services: ['release'] },
  /* 50 */ { method: 'DELETE', pattern: '/api/ops/drain', class: 'open', allow: [], services: ['release'] },
  /* 48 */ { method: 'POST', pattern: '/api/ops/warmup', class: 'open', allow: [], services: ['release'] },
  /* 49 */ { method: 'POST', pattern: '/api/chats/:id/session/reset', class: 'personal', allow: ['member', 'admin'] },
  // W1 PR 6 (A7): revive one quarantined due task, a runbook action for the release token like drain.
  /* 51 */ { method: 'POST', pattern: '/api/ops/tasks/revive', class: 'open', allow: [], services: ['release'] },
  // P4 wave 4 (p4-w6.md OC 2): the test build's alarm-now control, release only like the undrain (its handler answers
  // 404 outside the test build).
  /* 67 */ { method: 'POST', pattern: '/api/ops/alarm', class: 'open', allow: [], services: ['release'] },
  // P4 W4 (p4-w4.md section 3, OC 3 and 4): Activity is everyone's (as the audit log); the bell is personal.
  /* 59 */ { method: 'GET', pattern: '/api/activity', class: 'baseline', allow: ['member', 'admin'] },
  /* 60 */ { method: 'GET', pattern: '/api/notifications', class: 'personal', allow: ['member', 'admin'] },
  /* 61 */ { method: 'POST', pattern: '/api/notifications/read', class: 'personal', allow: ['member', 'admin'] },
  // P4 W3 (p4-w3.md section 5): Today is everyone's; setting an item aside is a person's write.
  /* 57 */ { method: 'GET', pattern: '/api/today', class: 'baseline', allow: ['member', 'admin'] },
  /* 58 */ { method: 'PUT', pattern: '/api/today/:id/aside', class: 'baseline', allow: ['member', 'admin'] },
  // Row 179: starting a fix opens a task of the caller's own, so it's `personal`: the fix they get is always theirs.
  /* 179 */ { method: 'POST', pattern: '/api/today/:id/fix', class: 'personal', allow: ['member', 'admin'] },
  // Row 190: Results. The counts are the team's; the handler leaves out what the reader may not open.
  /* 190 */ { method: 'GET', pattern: '/api/results', class: 'baseline', allow: ['member', 'admin'] },
  // Rows 191 to 193: the store check's rules are the team's, as Today is; whoever may set a card aside may say why for good.
  /* 191 */ { method: 'GET', pattern: '/api/today/rules', class: 'baseline', allow: ['member', 'admin'] },
  /* 192 */ { method: 'POST', pattern: '/api/today/rules', class: 'baseline', allow: ['member', 'admin'] },
  /* 193 */ { method: 'DELETE', pattern: '/api/today/rules/:id', class: 'baseline', allow: ['member', 'admin'] },
  // P4 W5 (p4-w5.md section 3, OC 4): the Library is everyone's; the upload is people only.
  /* 62 */ { method: 'GET', pattern: '/api/library', class: 'baseline', allow: ['member', 'admin'] },
  /* 63 */ { method: 'POST', pattern: '/api/library/uploads', class: 'baseline', allow: ['member', 'admin'] },
  /* 64 */ { method: 'GET', pattern: '/api/library/:id/download', class: 'baseline', allow: ['member', 'admin'] },
  /* 65 */ { method: 'POST', pattern: '/api/library/delete', class: 'baseline', allow: ['member', 'admin'] },
  /* 66 */ { method: 'POST', pattern: '/api/library/restore', class: 'baseline', allow: ['member', 'admin'] },
  // S-20: an HTML or SVG file's preview, the same people as the download (row 64).
  /* 172 */ { method: 'GET', pattern: '/api/library/:id/preview', class: 'baseline', allow: ['member', 'admin'] },
  // Dictation's speech model: an app file, the same for everyone, for signed-in people only.
  /* 195 */ { method: 'GET', pattern: '/api/dictation/model/:file', class: 'baseline', allow: ['member', 'admin'] },
  // A saved deck's PDF preview: the same people as the deck's download (row 41).
  /* 174 */ { method: 'GET', pattern: '/api/files/:fileId/preview', class: 'baseline', allow: ['member', 'admin'] },
  // P4 W2 (p4-w2.md section 9, OC 5): the Routines page is everyone's. Who may switch, delete, restore or remove for good is the handler's.
  /* 52 */ { method: 'GET', pattern: '/api/routines', class: 'baseline', allow: ['member', 'admin'] },
  /* 53 */ { method: 'PUT', pattern: '/api/routines/:id/enabled', class: 'baseline', allow: ['member', 'admin'] },
  /* 54 */ { method: 'POST', pattern: '/api/routines/:id/run', class: 'baseline', allow: ['member', 'admin'] },
  /* 55 */ { method: 'POST', pattern: '/api/routines/:id/delete', class: 'baseline', allow: ['member', 'admin'] },
  /* 56 */ { method: 'POST', pattern: '/api/routines/:id/restore', class: 'baseline', allow: ['member', 'admin'] },
  /* 194 */ { method: 'POST', pattern: '/api/routines/:id/purge', class: 'baseline', allow: ['member', 'admin'] },
  // P5 W1 (p5-w1.md section 9): Admins only. Route B is a GET the AS redirects the browser to, on the app's host (the
  // hub's one return address): it needs the Access session like any route (401 before routing without one; a top-level
  // redirect carries it), so no open row. Its CSRF guard is the state's member binding at the hub.
  /* 69 */ { method: 'GET', pattern: '/api/connect/callback', class: 'baseline', allow: ['admin'] },
  // P5 W3 (p5-w3.md): the Tools page. Everyone reads; an Admin pauses, resumes and disconnects.
  /* 70 */ { method: 'GET', pattern: '/api/tools', class: 'baseline', allow: ['member', 'admin'] },
  /* 71 */ { method: 'PUT', pattern: '/api/tools/:accountId/paused', class: 'baseline', allow: ['admin'] },
  /* 72 */ { method: 'POST', pattern: '/api/tools/:accountId/disconnect', class: 'baseline', allow: ['admin'] },
  // P5 W4 (p5-w4.md section 10): the Slack channels listed for notices. Everyone reads; an Admin picks and saves.
  /* 73 */ { method: 'GET', pattern: '/api/notify/channels', class: 'baseline', allow: ['member', 'admin'] },
  /* 74 */ { method: 'GET', pattern: '/api/notify/channels/available', class: 'baseline', allow: ['admin'] },
  /* 75 */ { method: 'PUT', pattern: '/api/notify/channels', class: 'baseline', allow: ['admin'] },
  // Inhouse in Slack. Everyone reads whether it's on; an Admin turns it on and picks its channels. A person's link to their own
  // Slack account is theirs alone: no Admin makes, reads or removes another's.
  /* 182 */ { method: 'GET', pattern: '/api/slack', class: 'baseline', allow: ['member', 'admin'] },
  /* 183 */ { method: 'PUT', pattern: '/api/slack', class: 'baseline', allow: ['admin'] },
  /* 184 */ { method: 'GET', pattern: '/api/slack/channels', class: 'baseline', allow: ['admin'] },
  /* 185 */ { method: 'POST', pattern: '/api/slack/link', class: 'personal', allow: ['member', 'admin'] },
  /* 186 */ { method: 'GET', pattern: '/api/slack/link/callback', class: 'personal', allow: ['member', 'admin'] },
  /* 187 */ { method: 'DELETE', pattern: '/api/slack/link', class: 'personal', allow: ['member', 'admin'] },
  // P5 W5: the test build's test-fakes hook, release only like route 67 (its handler answers 404 outside the test build).
  // Close to auth: its ops call notification_send as a named member and the hub's ReadGateway as a run.
  /* 76 */ { method: 'POST', pattern: '/api/ops/test-fakes', class: 'open', allow: [], services: ['release'] },
  // Rows 77 to 85 and 87 to 89 are memory and skills (docs/history/2026-11-22-p6a-memory-skills.md); 68 to 76 are the
  // connectors' and 86 is routine runs'.
  // Team memory approval (W2): admins only. Members are refused here.
  /* 77 */ { method: 'GET', pattern: '/api/memory/waiting', class: 'baseline', allow: ['admin'] },
  /* 78 */ { method: 'PUT', pattern: '/api/memory/brand/:id/approved', class: 'baseline', allow: ['admin'] },
  // How one proposal stands: a Member reads the state only (its handler gives the words that wait to an Admin alone).
  /* 188 */ { method: 'GET', pattern: '/api/memory/brand/:id/proposals/:rev', class: 'baseline', allow: ['member', 'admin'] },
  // Skills (W3): everyone reads (names and short summaries aren't sensitive), a skill's full text (84) included; people
  // delete a brand skill (85), and who may (its maker or an admin, or admins only after the maker's data is deleted) is
  // the store's, in its statement.
  /* 79 */ { method: 'GET', pattern: '/api/skills', class: 'baseline', allow: ['member', 'admin'] },
  // Rows 80 to 83 are gone (team requests were removed), and their numbers aren't reused.
  /* 84 */ { method: 'GET', pattern: '/api/skills/:name', class: 'baseline', allow: ['member', 'admin'] },
  /* 85 */ { method: 'POST', pattern: '/api/skills/brand/:id/delete', class: 'baseline', allow: ['member', 'admin'] },
  // Stage 2 A1 (skill sharing): people share a brand skill with the team or take it back, at the rev they saw; who may
  // (its maker or an admin) is the store's, in its statement. No token reaches it, and no agent tool calls it: a skill
  // reaches other people only by a person's click.
  /* 87 */ { method: 'POST', pattern: '/api/skills/brand/:id/sharing', class: 'baseline', allow: ['member', 'admin'] },
  // Rows 88 and 89 stay P6a's spare numbers (86 is main's, below); line A holds 90 to 99.
  // Master plan decision 8: a routine's recent runs, read like route 52.
  /* 86 */ { method: 'GET', pattern: '/api/routines/:id/runs', class: 'baseline', allow: ['member', 'admin'] },
  // A routine run's chat, read-only: the team's, like the routine and its last runs (Wasim's decision of 2026-12-10).
  /* 175 */ { method: 'GET', pattern: '/api/routines/:id/runs/:chatId', class: 'baseline', allow: ['member', 'admin'] },
  // P8a F2: Shopify's privacy webhooks, the closed exception outside sign-in (routes.ts `webhookRoutes`): no principal
  // passes these rows; server/index.ts serves them before sign-in, authenticated by Shopify's HMAC.
  /* 91 */ { method: 'POST', pattern: '/api/webhooks/shopify/customers-data-request', class: 'webhook', allow: [] },
  /* 92 */ { method: 'POST', pattern: '/api/webhooks/shopify/customers-redact', class: 'webhook', allow: [] },
  /* 93 */ { method: 'POST', pattern: '/api/webhooks/shopify/shop-redact', class: 'webhook', allow: [] },
  // Slack's events and clicks, the same closed exception: authenticated by Slack's signature and its age.
  /* 180 */ { method: 'POST', pattern: '/api/webhooks/slack/events', class: 'webhook', allow: [] },
  /* 181 */ { method: 'POST', pattern: '/api/webhooks/slack/actions', class: 'webhook', allow: [] },
  // P8a F2: the runbook closes a privacy request, release only like revive.
  /* 94 */ { method: 'POST', pattern: '/api/ops/privacy-requests/:id/close', class: 'open', allow: [], services: ['release'] },
  // P8a D: Data and access's "Export everything", the brand's whole export (ops/export, brand scope) as one download.
  // Admins only. Members never.
  /* 95 */ { method: 'GET', pattern: '/api/data-access/export', class: 'baseline', allow: ['admin'] },
  // P8a D: the check the page makes before route 95 (its plan only: the size or the `too_large` refusal). Row 95's access.
  /* 96 */ { method: 'GET', pattern: '/api/data-access/export/check', class: 'baseline', allow: ['admin'] },
  // Stage 1 M2-A (N15): a person's own "Always allow" permissions; an admin sees and removes any (the store's statement
  // decides the object). People only, no token.
  /* 110 */ { method: 'GET', pattern: '/api/permissions', class: 'baseline', allow: ['member', 'admin'] },
  /* 111 */ { method: 'POST', pattern: '/api/permissions/:id/remove', class: 'baseline', allow: ['member', 'admin'] },
  // Stage 1 M1-B (N3): a chat's long job is its owner's (BD11), read and cancelled by people only.
  /* 100 */ { method: 'GET', pattern: '/api/chats/:id/job', class: 'personal', allow: ['member', 'admin'] },
  /* 101 */ { method: 'POST', pattern: '/api/jobs/:id/cancel', class: 'personal', allow: ['member', 'admin'] },
  // Stage 1 M2-B (N15): the outbox's cards. Brand people only: the asker sees their own; an admin sees every card's facts
  // (never another person's chat) and may resolve a "Needs a check"; only the approver answers (the outbox's
  // statements decide the object). People only, no token.
  /* 120 */ { method: 'GET', pattern: '/api/actions', class: 'baseline', allow: ['member', 'admin'] },
  /* 121 */ { method: 'GET', pattern: '/api/actions/:id', class: 'baseline', allow: ['member', 'admin'] },
  /* 122 */ { method: 'POST', pattern: '/api/actions/:id/answer', class: 'baseline', allow: ['member', 'admin'] },
  /* 124 */ { method: 'POST', pattern: '/api/actions/:id/resolve', class: 'baseline', allow: ['member', 'admin'] },
  // Stage 1 M3-B (N22, N33): a batch's full list, to a person who may see its card (the outbox's read decides).
  /* 125 */ { method: 'GET', pattern: '/api/actions/:id/items', class: 'baseline', allow: ['member', 'admin'] },
  // Stage 1 M3-X (N25): the asker takes back a waiting card (an admins card they can't answer); the outbox's statement
  // decides the object (only the card's asker, only while it waits).
  /* 126 */ { method: 'POST', pattern: '/api/actions/:id/withdraw', class: 'baseline', allow: ['member', 'admin'] },
  // Stop the rest of a bulk change going out; the outbox's statement decides the object (only the person who asked for it
  // and the person who approved it, an admin's role alone doesn't, and only while something of it hasn't gone out).
  /* 127 */ { method: 'POST', pattern: '/api/actions/:id/stop', class: 'baseline', allow: ['member', 'admin'] },
  // Stage 1 M2-Q (N16): the questions asked of this person (a member's own; a routine's to its creator or every admin;
  // the question's `asked_of` decides, in its statement). People only: a question is the brand's to answer.
  /* 140 */ { method: 'GET', pattern: '/api/questions', class: 'baseline', allow: ['member', 'admin'] },
  /* 141 */ { method: 'POST', pattern: '/api/questions/:id/answer', class: 'baseline', allow: ['member', 'admin'] },
  // Stage 1 M3-C (N26): the ceiling, "What the agent can do". Admins read and change it (members never).
  /* 150 */ { method: 'GET', pattern: '/api/ceiling', class: 'baseline', allow: ['admin'] },
  /* 151 */ { method: 'PUT', pattern: '/api/ceiling/:operation', class: 'baseline', allow: ['admin'] },
  // Row 152: the Shopify page's list of what the agent does there. Read only and without secrets, so a Member reads it too.
  /* 152 */ { method: 'GET', pattern: '/api/tools/shopify/tools', class: 'baseline', allow: ['member', 'admin'] },
  // Stage 1 M4 (N35 to N51; section 6 of the M4 plan): a tool connected by address. An Admin detects, prepares, reads,
  // edits, trusts, signs in or gives a key, checks, confirms and removes. A Member reads only a connection's tools (row
  // 168: names, descriptions and each tool's permission, no secrets), so the tool's Permissions tab shows them where each
  // tool stands; everything else is an Admin's. Row 170 (the public client ID page, outside sign-in) is below.
  /* 160 */ { method: 'POST', pattern: '/api/tools/connections/detect', class: 'baseline', allow: ['admin'] },
  /* 161 */ { method: 'POST', pattern: '/api/tools/connections', class: 'baseline', allow: ['admin'] },
  /* 162 */ { method: 'GET', pattern: '/api/tools/connections/:id', class: 'baseline', allow: ['admin'] },
  /* 163 */ { method: 'PUT', pattern: '/api/tools/connections/:id', class: 'baseline', allow: ['admin'] },
  /* 164 */ { method: 'PUT', pattern: '/api/tools/connections/:id/trusted', class: 'baseline', allow: ['admin'] },
  /* 165 */ { method: 'POST', pattern: '/api/tools/connections/:id/signin/start', class: 'baseline', allow: ['admin'] },
  /* 166 */ { method: 'PUT', pattern: '/api/tools/connections/:id/credential', class: 'baseline', allow: ['admin'] },
  /* 167 */ { method: 'POST', pattern: '/api/tools/connections/:id/check', class: 'baseline', allow: ['admin'] },
  /* 168 */ { method: 'GET', pattern: '/api/tools/connections/:id/tools', class: 'baseline', allow: ['member', 'admin'] },
  /* 169 */ { method: 'PUT', pattern: '/api/tools/connections/:id/tools', class: 'baseline', allow: ['admin'] },
  /* 171 */ { method: 'DELETE', pattern: '/api/tools/connections/:id', class: 'baseline', allow: ['admin'] },
  // Row 178: drafting the about line, for whoever may edit it (row 163).
  /* 178 */ { method: 'POST', pattern: '/api/tools/connections/:id/about/draft', class: 'baseline', allow: ['admin'] },
  // Row 176: a connected tool's own icon, read only, to whoever may read its tools (row 168): a Member and an Admin; the
  // hub answers a personal connection's to its owner only, and the address is never in it.
  /* 176 */ { method: 'GET', pattern: '/api/tools/connections/:id/icon/:hash', class: 'baseline', allow: ['member', 'admin'] },
  // Stage 1 M4-O1b (N40): Inhouse's public Client ID Metadata Document, outside sign-in like the webhook rows (routes.ts
  // `publicRoutes`, served by server/public/serve.ts before api.ts). A `webhook`-class row: refused to every principal,
  // so it can never reach a handler through sign-in; the page needs no caller, and is static config only.
  /* 170 */ { method: 'GET', pattern: '/oauth/client.json', class: 'webhook', allow: [] },
]

/** Each `CanKey`'s row (section 3). */
export const canRows: CanRows = {
  invite: { method: 'POST', pattern: '/api/members/invites' },
  changeRole: { method: 'PUT', pattern: '/api/members/:id/role' },
  remove: { method: 'DELETE', pattern: '/api/members/:id' },
  editBrandSettings: { method: 'PUT', pattern: '/api/settings/brand/:key' },
  editTechnical: { method: 'PUT', pattern: '/api/settings/technical/:key' },
  approveMemory: { method: 'PUT', pattern: '/api/memory/brand/:id/approved' },
  exportData: { method: 'GET', pattern: '/api/data-access/export' },
}
