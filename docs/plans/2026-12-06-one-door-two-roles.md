# Plan: one door, two roles (drop the Inhouse team actor)

Final plan after the second-planner pass, 2026-12-06. Checked against app `main` at 3d8621640, ops `main` (with #64) and the docs repo. House hosts are named only by their ops variables (`HOUSE_BRAND_ORIGIN`, `HOUSE_TEAM_ORIGIN`), never by value.

**Status, 2026-12-07:** PRs 1 to 8 and 10 merged to main together as #1038 (6b1bdd3), and PR 9 merged as ops #65 (7f43f96) in the same sitting. The house cut-over (5.4) followed:
- The eval round passed (`app/evals/results/2026-12-07-one-door-release1.md`).
- house-release 47895177057 went out at 19:07 UTC.
- Step 11 passed as the owner, except inviting, demoting and promoting a second Admin.
- Step 13 is done except two items: the old Slack redirect URL (owner) and the eval Access app's `-eval-team` destination. The team domain, DNS, the `inhouse-house-team` and `inhouse-sbx-team` Access apps and the team origin variables are gone. The rollback in 5.6 is now the after-teardown one (fix forward).
- Still open: step 11's second-Admin part and step 12 (they need a second signed-in person), and step 14's Slack reconnect (owner).

PR 11 (Release 2) waits for steps 12 and 14: it merges only after Release 1 is live on house and its QA passed. Pre-flight found no hub connection records on house, so no stored record carries `adminMaySignIn`.

## 1. Goal and decided rules

One app, one host, one sign-in per brand. Two roles: Member and Admin. The Inhouse team actor and everything built only for it is removed, front and back, with nothing parked.

Decided by Wasim on 2026-12-06. Not reopened here.

1. **One door, two roles.** The team actor, its host, its Access app, its member kind and every team-only path go. No leftover code, flags, contract values, copy, sample data, tests, config, ops locks or docs.
2. **Admin gets every power the team had.** Connect any tool (Slack too, from the brand app), all technical settings, trust, hand-registered clients, the permission ceiling, pause. `admin_read_only` and its exceptions go.
3. **Chats stay private to each person, Admins included.** No Admin path to another person's chat, run, trace, socket, chat input files or a routine's run chat. The grant paths are removed, not handed to Admins. Our staff reach chat contents only from the backend under the data agreement.
4. **The support grant goes.** Table, routes, UI, `GRANT_HOURS`, `support.*` and `grant.*` audit actions, grant-ended notes, "not read" list states.
5. **All Admins are equal.** Any Admin may invite, promote, demote and remove Admins. The last Admin can never be removed or demoted (the guard exists: `ANOTHER_ADMIN` in `app/server/db/members.ts`). Decision 19b and its guards go.
6. **Our people are ordinary Admins**, let in through the brand's own Access app. No second login.
7. **Team requests:** planned as removed (question 1 in section 9).
8. **Simple.** No new abstractions, no flags, no shims for the old actor.
9. **The master switch for writes in connected tools goes** (added 2026-12-06). Both halves: the setting `t:mcp_writes` and the hub variable `MCP_WRITES`. A connected tool's write is governed by the permission system alone (section 2.6).

## 2. End state

### 2.1 Access matrix

122 rows today, 115 after. Seven rows are deleted: 16, 17, 18 (grants) and 80, 81, 82, 83 (team requests). No row is added.

`RouteClass` shrinks to `baseline | personal | open | report | webhook`. The classes `brand_data` and `technical` go, with `ownerObject`, `adminWrite`, `adminStep` and the reasons `grant_required` and `admin_read_only`. Rows 22, 24, 32, 33, 34 and 40 become `personal` (owner only). Every other `brand_data` or `technical` row becomes `baseline`, where the row's role list decides.

| Rows | Route(s) | Class | Member | Admin | Notes |
|---|---|---|---|---|---|
| 1 | `GET /api/health` | `open` | No | No | Service: `monitor` |
| 46, 47, 48, 50, 51, 94 | `/api/ops/drain` (3), `/api/ops/warmup`, `/api/ops/tasks/revive`, `/api/ops/privacy-requests/:id/close` | `open` | No | No | Service: `release` |
| 67, 76 | `POST /api/ops/alarm`, `POST /api/ops/test-fakes` | `open` | No | No | Service: `release`; 404 outside the test build |
| 91, 92, 93 | Shopify privacy webhooks | `webhook` | No | No | HMAC, no sign-in |
| 170 | `GET /oauth/client.json` | `webhook` | No | No | Public client document, one redirect address |
| 7, 8 | personal settings | `personal` | Own | Own | |
| 13, 14 | own photo | `personal` | Own | Own | |
| 22 to 31, 49 | chats, turns, stop, session reset | `personal` | Own | Own | 22 and 24 were `brand_data` with the grant path |
| 32, 33, 34 | `GET /api/runs/active`, `GET /api/traces/:id`, `GET /api/socket` | `personal` | Own | Own | Were `brand_data` with the grant path |
| 39, 40 | chat attachments, chat files | `personal` | Own | Own | 40 was `brand_data` |
| 44 | forget own memory | `personal` | Own | Own | |
| 60, 61 | notifications | `personal` | Own | Own | |
| 100, 101 | a chat's long job | `personal` | Own | Own | |
| 173 | `POST /api/dictation` | `personal` | Own | Own | |
| 2, 3, 9, 11, 15, 35, 38, 42, 70, 73 | `GET` me, members, brand settings, technical settings, member photo, pause, models, usage, tools, notice channels | `baseline` | Yes | Yes | |
| 19, 20 | audit log, audit CSV | `baseline` | Yes | Yes | |
| 21 | `POST /api/client-error` | `report` | Yes | Yes | |
| 41 | `GET /api/files/:fileId` | `baseline` | Own inputs, brand outputs | Same | Handler keeps the owner check on inputs |
| 43 | `GET /api/memory` | `baseline` | Own + brand | Own + brand | Never another person's personal memory |
| 52, 54, 86 | routines list, run now, run list | `baseline` | Yes | Yes | A run's chat stays with its owner |
| 53, 55, 56 | routine on/off, delete, restore | `baseline` | Own | Any | |
| 57, 58, 59 | Today, set aside, activity | `baseline` | Yes | Yes | |
| 62, 63, 64, 172 | Library | `baseline` | Yes | Yes | |
| 65, 66 | Library delete, restore | `baseline` | Own | Any | |
| 79, 84 | skills | `baseline` | Ours + team + own | All | As today |
| 85, 87 | skill delete, sharing | `baseline` | Own | Any | |
| 110, 111 | Always allowed | `baseline` | Own | Any | |
| 120 to 126 | approval cards | `baseline` | Own cards, own approvable | All card facts, never the chat | 124 Admin only, as today |
| 140, 141 | questions | `baseline` | Own | Own + routine questions | |
| 4, 5, 6 | invite, change role, remove | `baseline` | No | Yes | All Admins equal; last-Admin guard kept |
| 10, 12 | write brand setting, write technical setting | `baseline` | No | Yes | 12: every key |
| 36, 37 | pause, resume | `baseline` | No | Yes | |
| 45, 77, 78 | brand memory | `baseline` | No | Yes | |
| 68, 69, 71, 72 | connect start, callback, tool pause, disconnect | `baseline` | No | Yes | Slack included |
| 74, 75 | Slack notice channels | `baseline` | No | Yes | |
| 95, 96 | data export | `baseline` | No | Yes | Brand data plus the calling Admin's own personal data |
| 150, 151 | ceiling read, ceiling write | `baseline` | No | Yes | |
| 160 to 169, 171 | connect a tool by address: detect, prepare, read, edit, trust, sign in, key, check, tools, delete | `baseline` | No | Yes | |

### 2.2 `me` and `me.can`

`RoleSchema` is `['member', 'admin']`. `MeSchema.grant` and `MeGrantSchema` go. `src/state/can.ts` goes (every signed-in user is a brand person).

| Key | Row | Member | Admin |
|---|---|---|---|
| `invite` | 4 | no | yes |
| `changeRole` | 5 | no | yes |
| `remove` | 6 | no | yes |
| `editBrandSettings` | 10 | no | yes |
| `editTechnical` | 12 | no | yes |
| `approveMemory` | 78 | no | yes |
| `exportData` | 95 | no | yes |

Five keys go: `grantSupport` (row deleted), `switchModel` (same as `editTechnical` now), and `viewMembers`, `viewAudit`, `exportAudit` (true for everyone once the team actor is gone, so they only existed to hide things from it; 7 UI reads in total).

### 2.3 Hub

- One return address: `CONNECT_REDIRECT_URI` = brand origin + `/api/connect/callback`. `CONNECT_REDIRECT_URI_BRAND` is deleted.
- `returnAddressFor`, the two-address client page (`clientIdPageOf`), `ConnectionActorKind`, `actorKind`, `actorRefusal`, `keyActorRefusal`, `adminOffConnection`, the `INHOUSE` and `ADMIN_OR_INHOUSE` sets and `adminMaySignIn` all go. Hub calls carry the member id only. Who may call is the product matrix's job (Admin).
- New client registrations and `/oauth/client.json` list one redirect address. Existing registrations already list both, so they keep working.
- `INHOUSE_ACCESS` becomes `{ teamDomain, origin, aud }`: one app, no `apps` array, no app names.

### 2.4 What an Admin sees

**Tools.** Connected, Being connected, Channels, Catalog. A **Connect a tool** button. Slack and Shopify pages: Connect or Reconnect, Pause or Resume, Disconnect. A tool connected by address: status, Check now, review and confirm each tool (read, write, off), trust, members can approve, edit, sign in again or new key or client credentials, pause, remove. No "Request a tool". No "Only your Inhouse team can" line. No "Your step" or "Waiting for an Admin" hand-off. No "Let an Admin give the login" box.

**Settings.**
- Inhouse agent: brand name, most steps in one answer, search the web, read web pages, websites it may read. If question 3 is yes: one row to choose "listed websites" or "any public website".
- Models: every switch, effort and the default, editable.
- What the agent can do: Admins only. Change on every row. The "Changes in connected tools" row is gone. The "Inhouse team sets these" note is gone.
- Spending: cap, job budget (code limit of $100 stays), alert, currency, pause. No "Ask to raise it".
- Members: invite as Member or Admin, change any role, remove anyone, except the last Admin.
- Data and access: retention pickers editable. "Who can get in" shows the team only. Export stays. The delete row and the too-large-export line name the support contact (question 4) in plain text.
- Audit log: read and CSV.

**Members** see what they see today, minus every "ask the Inhouse team" entry. Where a Member needs something only an Admin can do, the line says "Ask an admin".

**Demo** (`?demo`): the same screens with sample data. No "(Inhouse team)" actors, no team window, no read-only refusals, no write-switch row.

### 2.5 Privacy after the change

No route, socket or Durable Object path lets one person read another's chat, run, trace, live socket, chat input file or a routine run's chat. Admins are not an exception. PR 1 proves this with tests for an Admin against a Member's objects and against another Admin's.

What an Admin still sees of other people's things, unchanged from today: the facts on approval cards (never the chat), every skill including "Just me" ones, any "Always allow" permission, questions asked by routines, the audit log, brand memory waiting for approval, members, usage, and files the agent made (outputs are brand-wide, inputs are not).

### 2.6 Connected-tool writes after the switch is gone

What still guards a write in a connected tool:

1. **No ceiling row any more.** Locked item 10 (section 10) removed the `mcp.tool.call` row, its pack entry and its claim-guard ceiling check.
2. **Per-tool mode.** An Admin must have confirmed that tool as `write`, at the pinned hash of its description, on a live connection that isn't paused. The hub checks this itself. A tool whose description changes drops back to unreviewed. This is now the one switch for connected-tool writes (plus pause tool and pause agent).
3. **An OK for each exact call.** An Admin's, or the asking Member's where "members can approve" is on for that tool. "Always allow" never covers it.
4. **No leak.** One tool's data never goes to a tool that isn't trusted.
5. **No limits.** The per-day and per-call limits went with the ceiling row.

What is lost: the hub's own on/off (`MCP_WRITES`), which no product database row could flip, and the test build's override of it. Nothing in 2 to 4 reads the switch, so no guard depends on it. The pre-flight in section 5.4 makes sure the release itself turns nothing on.

## 3. Gate ledger (for Wasim's one approval with this plan)

Reviewers write `Gate check: on ledger` against this list (two comments per PR, REVIEW.md section 3).

- **Rows deleted:** 16, 17, 18, 80, 81, 82, 83.
- **Rows opened to Admin:** 12 (every technical key), 68, 71, 72, 151, 160, 161, 163, 164, 167, 169, 171. Rows 165 and 166 lose the step rule.
- **Rows narrowed:** every row loses the `inhouse` role. Every `brand_data` row loses the grant path. Class changes as in 2.1.
- **Routes added:** none. **Egress hosts added:** none.
- **Write operations:** none added. `mcp.tool.call` loses the master switch check (PR 4) and, by locked item 10, its ceiling row (with its ceiling defaults, Settings row and settings-page entry in `operations.golden.json`; the operation itself stays) and its claim-guard ceiling check. Build switches too (extras E1, approved).
- **Migration:** `0902_drop_inhouse_actor.sql`. Not additive, so its PR is Lane 4 as well.

Lane 4 items that come to Wasim with their PRs: every edit under `app/server/auth/`, `app/hub/signin/`, `app/wrangler*.jsonc`, `.github/`, `app/playwright.config.ts`, `VERIFY.md`, `docs/decisions/`, existing scripts under `app/scripts/`, `app/ops/backup/` and `app/ops/export/`, deleted tests (each named in `app/test-removals.txt`), the two paid eval runs, the migration, and the two house releases.

## 4. PR sequence

**Shape (locked, section 10 item 8):** one integration branch `fleet/one-door` from `main`. Slices 1 to 8, E1, E4 and the app half of 10 land as small PRs into it; each slice is reviewed on its own and self-merged into the branch once its reviews pass and its fast CI is green. Each merge into the branch runs the heavy suites (VERIFY.md fleet rules). The one PR `fleet/one-door` into `main` carries Release 1: full CI, the whole-branch review (Sonnet + Neon; Fable only on escalation), Lane 4, the Gate ledger lines and Wasim's one OK. Outside the branch: slice 9 (ops repo, merged in the same sitting as the fleet PR), slice 11 (Release 2, after Release 1 is verified on house) and the docs-repo half of slice 10. Lane labels below say what each slice touches, so the final PR's Lane 4 list is complete.

**Rules for every slice**
- **Build:** Opus 5.5 for server, hub, auth, ops and the migration. Sonnet 5.5 for UI, demo, tests and docs.
- **Review (Wasim, 2026-12-06, replaces earlier review lines):** Opus and Sonnet review, never the model that built the slice. Opus builds: Sonnet (high) reviews. Sonnet builds: Opus (high) reviews. On a hard slice (auth, privacy, hub sign-in, the migration) add Neon (xhigh) as a second reviewer. Fable is never a routine reviewer: only for escalation (a stuck finding, reviewers disagreeing, a third round). The whole-branch review before the merge to `main` is Sonnet (high) + Neon (xhigh), Fable only on escalation. This overrides REVIEW.md's Fable milestone review for this plan (chat instructions win over repo rules). Reviewers are read-only and hand ready fixes; the builder applies them; small fixes get a delta check.
- **Slice extras now locked:** E1 (three always-on build switches) as its own slice after slice 3 (Opus; Sonnet (+ Neon on hard slices)). E4 (unread settings keys `t:tone`, `t:signs`, `d:2fa`, `n:channel`, `n:slack`, `n:weekly`) folded into slice 5. The `mcp.tool.call` ceiling row goes in slice 4 with the switch. Slice 5 also carries the locked Settings wording (`settings-names.md`), the Actions and limits page (mockup A) and the Today cards (mockup C).
- **Sandbox proof after the fleet merge:** the open PR it runs on is slice 11 (Release 2), opened right after the fleet PR merges and before house release.
- **Laptop checks (light lock):** `cd app && npm run typecheck && npm run lint && npm run test:unit`. Hub PRs add `cd app/hub && npm run typecheck && npm run test:node`. Runner changes add `cd app/runner && npm test`.
- **CI only (heavy):** `ci`, `pr-gates`, `gate` green, with `e2e`, `unit`, `test-build`, `hub`, `runner`, `ignore-scripts`, `inventory` each a pass. Baselines through `baselines.yml` where a screen changed; the PR body lists each changed expectation.
- A deleted test gets a line in `app/test-removals.txt`. A user-facing change updates `FEATURE_MAP.md` and the demo in the same PR.
- A PR that removes a contract field also removes everything that reads it, UI included.

### PR 1: support grants and grant reads out
- **Removes:** rows 16 to 18; `server/api/grants.ts`, `server/db/grants.ts`, `shared/contract/grants.ts`; `GRANT_HOURS`; `'grants'` in `RESOURCE_KEYS`; `me.can.grantSupport`; `MeSchema.grant`; the grant branch in `checkAccess` (`server/auth/matrix.ts:198-202`, reason `grant_required`); the `support.access` writer (`server/api.ts:64-71`) and `support.attach` (`server/do/brand-agent/index.ts`); the grant reads in `server/api/{chats,runs,socket,attachments,routines}.ts`; the grant clause in `server/routines/store.ts` (`MAY_MANAGE`, `inhouseGrant`); grant UI (`GrantControl` in `Settings.tsx`, `settings/grant-status.ts`, the support row), the "not read" list state (`ui/list-state.tsx`, `state/derive.ts`, the `onLoad` half of `screens/list-gate.ts`, `chat/notes.ts` `grantEnded`), demo `supportGrant`; audit schema and text for `grant.*` and `support.*`.
- **Also removes, missed before:** the grant machinery inside the BrandAgent object: `grant` rows in its `authority` table, `grant-expiry` tasks, `onGrantEnded`, `onGrantCreated`, `closeGrant`, `CLOSE_GRANT_ENDED`, `grantId` and `grantEndsAtMs` on sockets, and the rule that lets the team actor attach to any run (`sockets.ts:244-247`). Stored state: section 5.3.
- **Keeps for now:** the `support_grants` table and its entries under `app/ops/` (tables, backup, delete rules, export policy, data map). They leave with the table in PR 11, as #863 and #864 did. From here the team actor is refused on every `brand_data` row; its lists read as empty until PR 7.
- **Lane and gate:** Lane 4 (`app/server/auth/`, deleted tests). Ledger: rows 16 to 18 deleted, `routes.ts`.
- **Build and review:** Opus; Sonnet (+ Neon on hard slices).
- **Tests:** delete `server/api/grants.test.ts`, `server/db/grants.test.ts`, `e2e/api/grants.spec.ts`, `e2e/support/test-build/expired-grant.ts`. Update `server/auth/matrix.test.ts`, `server/testing/auth-fixtures.ts`, `build-support/can-roles.test.ts`, `shared/contract/me.test.ts`, `server/do/brand-agent/sockets.test.ts`, `server/freeze/goldens/routes.golden.json`, `e2e/api/{routes,matrix,chats,runs,socket}.spec.ts`, `e2e/real/list-states.spec.ts`, `src/screens/settings/data-access.test.ts`. **Add** to the existing chat, run, socket, attachment and routine tests: an Admin gets the same refusal as a Member on another person's chat, run, trace, socket, chat input file and routine run chat, and on another Admin's.

### PR 2: Admin power, part 1: settings, ceiling, members
- **Removes:** `adminWrite`, `ADMIN_WRITE_KEY`, `ADMIN_WRITE_VALUES`, `ADMIN_WRITE_OBJECT`, `me.can.switchModel` and its reader (`src/screens/settings/allowance.ts`). Row 12 lets an Admin write every technical key; row 151 gains `admin`. Decision 19b: the guards in `server/api/members.ts:25,67` and `server/db/members.ts:321-345` (`admin_target`). If question 2 is yes: `s:cap_ceiling` (`server/usage/settings-sql.ts` `CAP_MICRO_SQL`, `shared/contract/settings-table.ts`, `overCeilingText`, `TypedField.tsx`, `src/state/derive.ts`, demo).
- **Keeps for now:** rows 165 and 166 keep the step rule, and `admin_read_only` stays for the rows not yet opened. Both go in PR 3. The team actor still passes these rows until PR 8, so tests that sign in as it stay green.
- **Lane and gate:** Lane 4 (`app/server/auth/`). Ledger: rows 12 and 151.
- **Build and review:** Opus; Sonnet (+ Neon on hard slices).
- **Tests:** update `server/auth/matrix.test.ts`, `server/testing/auth-fixtures.ts`, `server/api/members.test.ts`, `server/db/members.test.ts`, `server/api/settings.test.ts`, `server/api/ceiling.test.ts`, `server/usage/settings-sql.test.ts`, `e2e/api/{members,matrix,ceiling}.spec.ts`, `e2e/real/{settings-lock,product-settings}.spec.ts` (they assert the old read-only state). If question 2 is yes: delete `src/state/derive.cap-ceiling.test.ts` and drop the ceiling cases from `server/usage/{settings-sql,ledger}.test.ts`, `src/screens/settings/{web-and-spend,typed-field}.test.ts`, `e2e/states.ts` and `e2e/stage2-ui-demo.spec.ts`. **Add** cases: an Admin invites, promotes, demotes and removes another Admin; the last Admin is refused on demote and remove; each change writes its audit line; an Admin writes every technical key and a ceiling row; a Member is refused on all of it.

### PR 3: Admin power, part 2: tools and connections
- **Removes:** `admin_read_only`, `adminStep`, `adminStepAllowed`, `ConnectionStep`, `server/api/tool-connections/admin-step.ts`; the Inhouse-only checks in `server/api/{connect,tools}.ts` and `server/api/tool-connections/{kit,registry,trusted,tools,detect}.ts` (`inhouseActor`, `finisherOf`, `adminGaveLogin`); `adminMaySignIn` in every contract, the hub record and view, and its readers in the UI (`tools/page/YourStep.tsx`, `WaitingForAdmin`, the checkbox in `tools/connect/`); hub refusals of an Admin (`actorRefusal`, `keyActorRefusal`, `adminOffConnection`, `hub/signin/core-mcp.ts:107,239`, the `INHOUSE` set in `hub/connections/gateway.ts`, `trust.ts:34`, `key.ts`); the notices `connection_admin_step` and `connection_login_given` stop being sent. Rows 68, 71, 72, 160, 161, 163, 164, 167, 169, 171 gain `admin`.
- **Changes:** the Slack start (`hub/connectors/mcp/slack/route.ts:124`) uses the return address for who acts, like every other start. Without this an Admin who starts Slack on the brand host is sent back to the team host.
- **Keeps for now:** `ConnectionActorKind` and both return addresses (PR 8). `tool_connections.admin_may_sign_in`: inserts write `0` until PR 11 drops the column. The two notice templates stay so stored notices still render (`server/notices/render.ts` throws on an unknown template); PR 11 removes rows and templates. Stored hub records: section 5.3.
- **Lane and gate:** Lane 4 (`app/server/auth/`, `app/hub/signin/`, deleted tests). Ledger: the rows above.
- **Build and review:** Opus; Sonnet (+ Neon on hard slices).
- **Tests:** delete `hub/connections/admin-step.workers.test.ts` and `e2e/api/connections-admin.spec.ts` once their Admin cases live in `connections.workers.test.ts` and `e2e/api/connections.spec.ts`. Update `hub/oauth/{flow,flow.workers,connect.workers,routed}.test.ts`, `hub/connections/{connections,snapshot}.workers.test.ts`, `hub/index/{schemas,rpc-answer}.test.ts`, the tests beside each changed file in `server/api/tool-connections/`, `e2e/api/{connect,connections}.spec.ts`, `e2e/real/{connect-ui,connect-built-ui,tool-page-ui,tools-return,m4-flow}.spec.ts`. **Add:** an Admin runs the whole ladder (detect, prepare, sign in or key, check, confirm tools, trust, pause, remove) and connects Slack, returning to the brand host; a Member is refused on each step.

### PR 4: the write switch for connected tools out
- **Removes:** `server/permissions/mcp-writes.ts`; `hub/connections/mcp-writes.ts`; the switch checks in `server/permissions/claim-guard.ts:62`, `server/outbox/{store,claim}.ts`, `server/outbox/batch/answer.ts`, `server/egress/actions.ts:256`, `server/prompt/connected.ts` (`connectedWritesOn` keeps the hub-list check; the ceiling check went too, by locked item 10), `hub/outbox-entry/{entry,gateway}.ts` (refusal `mcp_writes_off`), `hub/oauth/entry.ts:89-94` (test-build override), `hub/connections/{read,gateway}.ts`; the key `t:mcp_writes`, `mcpWritesSwitchOn` and its label (`shared/contract/{settings-table,settings}.ts`); the Settings row (`src/screens/settings/content.ts:444-448`) and its demo twin; `MCP_WRITES` in `wrangler.hub.jsonc`, `wrangler.hub.test.jsonc`, `hub/worker-configuration.d.ts`, `scripts/check-hub-config.mjs` (and fixtures `pass-mcp-writes-on.jsonc`, `fail-mcp-writes-typo.jsonc`), `scripts/check-product-config.mjs`; the six mentions in `FEATURE_MAP.md` and the line in `connector-kit/example/CHECKLIST.md`.
- **Order:** before PR 5, so the row is deleted rather than made editable first. The ops half (`HOUSE_MCP_WRITES`, the `MCP_WRITES` lock) is in PR 9.
- **Lane and gate:** Lane 4 (`app/wrangler*.jsonc`, existing check scripts, deleted tests). Ledger: `mcp.tool.call` loses the switch check. Prompt folder edited, so the eval suite and morning-check set run and the results are committed (paid run 1, question 5).
- **Build and review:** Opus; Sonnet (+ Neon on hard slices).
- **Tests:** delete `server/outbox/mcp-writes-halves.property.test.ts` and `src/screens/settings/mcp-writes-row.test.ts`. In `server/egress/mcp-writes.test.ts`, `server/permissions/claim-guard.property.test.ts`, `server/outbox/{members-approve,write-safety.property}.test.ts`, `hub/outbox-entry/entry.workers.test.ts`, `hub/connections/write*.test.ts`, `src/screens/chat/connected-writes.property.test.ts`, `scripts/prop-fixed-runs.test.mjs`, `e2e/real/{ceiling-ui,connected-write-card-ui,connect-built-ui}.spec.ts` and `e2e/api/{connector-kit,connections-key}.spec.ts`: drop the switch set-up and keep every other case. **Add** to `claim-guard.property.test.ts`: the per-tool mode and approval rules decide every `mcp.tool.call` claim, and a `permission_ceiling` row for it (left over or forged) never changes the decision (locked item 10 removed the row).

### PR 5: Admin screens, copy and demo
- **Removes:** `adminLine` in `Tools.tsx`; the `who === 'inhouse'` branches in `tools/page/{view.ts,McpToolPage.tsx}` and `tools/connect/`; every "The Inhouse team sets this" line (`settings/content.ts`, `Ceiling.tsx`, `ceiling-words.ts`, `WebsiteList.tsx` `OPEN_NOTE`, `chat/unreviewed.ts`); `over_limit` copy that names the team (`shared/audit-text.ts:166`, `server/outbox/words.ts`) now says the limit is set in Settings; the demo's `ADMIN_READ_ONLY` refusals and every "(Inhouse team)" actor in `src/agent/mock-*.ts` and `src/agent/sample-data/*.json`.
- **Adds:** nothing new on screen except, if approved, the web reach row (question 3) and the support contact line (question 4). Both reuse existing row patterns, so no mockups are needed.
- **Lane and gate:** Lane 3 (changed specs), Lane 4 only if a test is deleted. No ledger item.
- **Build and review:** Sonnet; Opus.
- **Tests:** update `src/screens/tools/page/*.test.ts`, `src/screens/tools/connect/*.test.ts`, `src/screens/settings/{web-and-spend,product-settings,ceiling-words,allowance,members-page,typed-field}.test.ts`, `src/lib/format.golden.json`, the demo mock tests, `e2e/real/{ceiling-ui,connect-ui,tool-page-ui,product-settings}.spec.ts`. Baselines through `baselines.yml`.

### PR 6: team requests out, front and back (prompt v13)
One PR for the whole feature, so the contract leaves with its readers and it's one piece to drop if question 1 comes back "keep".
- **Removes (server):** rows 80 to 83; `server/api/team-requests.ts`, `server/team-requests/store.ts`, `shared/contract/team-requests.ts`, `TEAM_REQUEST_TEXT_MAX`, `'requests'` in `RESOURCE_KEYS`; the agent tools `team_request_create` and `team_request_list` (`server/mcp/tools/team/index.ts` handlers, category `inhouse_team` in `server/mcp/registry.ts`; `member-find.ts` stays); audit schema and text for `team_request.*`; the mentions in `server/prompt/{system,actions,connected}.ts` (the group list drops to seven) and the trust hint in `server/egress/hub.ts` ("an admin can mark it trusted in Tools", true since PR 3). `SYSTEM_PROMPT_VERSION` 12 to 13; goldens `server/freeze/goldens/{prompts.golden.txt,routes.golden.json,operations.golden.json}`.
- **Removes (UI and demo):** `src/overlays/TeamWindow.tsx`, `src/agent/http/team-requests.ts`, `openTeam` state, the "Your Inhouse team" entries in `Sidebar.tsx`, `Menus.tsx`, `CommandPalette.tsx`, the request buttons in `Tools.tsx`, `Skills.tsx`, `Today.tsx`, `settings/content.ts`, `TypedField.tsx`, the derive and mock code, and the sample rows in `sample-data/notifications.json`.
- **Removes (evals and probes):** team request cases and clean-up in `evals/{cases.ts,about-inhouse/cases.ts,capability/product.ts,fixtures/s5/,read-side/,targets/}`, `runner/image/probes/lib.ts`, `runner/test/guards/agents.test.ts`.
- **Keeps for now:** the `team_requests` table and its `app/ops/` entries (PR 11).
- **Lane and gate:** Lane 4 (deleted tests, goldens, paid run). Ledger: rows 80 to 83 deleted. Paid run 2 with committed results (question 5).
- **Build and review:** Opus; Sonnet (+ Neon on hard slices).
- **Tests:** delete `server/api/team-requests.wired.test.ts`, `server/team-requests/store.test.ts`, `e2e/api/team-requests.spec.ts`, `src/agent/http/team-requests.test.ts`, `src/state/derive.team-requests.test.ts`, `e2e/real/{team-request,tools-catalogue-request}.spec.ts`. Update `server/freeze/{routes,prompts}.test.ts`, `server/mcp/server/index.test.ts`, `e2e/api/{routes,matrix,data-access}.spec.ts`, `e2e/real/data-export-download.spec.ts`, `e2e/{page-actions,menus,help-account-menu}.spec.ts`, `src/lib/product-flow.test.ts`, `src/agent/contract/agent.contract.test.ts`.

### PR 7: nothing signs in on the team host
- **Removes:** the team view in the UI: `src/shell/InhouseAccount.tsx`, `'inhouse-account'` in `start-screen.ts` and `App.tsx`, every `role === 'inhouse'` branch (`TopBar.tsx`, `Sidebar.tsx`, `Menus.tsx`, `asks-count.ts`, `Routines.tsx`, `AskCard.tsx`, `Settings.tsx`, `settings/menu.ts`, `agent/http/client-reads.ts`), and `src/state/can.ts` with its 14 callers. Test kits: `e2e/api/kit.ts` and the specs under `e2e/api/` sign in as an Admin where they signed in as the team. Evals: the doors under `app/evals/` do their set-up as an Admin on the one origin and stop reading the team origin and audience.
- **Lane and gate:** Lane 4 (deleted tests). No ledger item.
- **Build and review:** Sonnet; Opus.
- **Tests:** delete `src/shell/inhouse-shell.test.ts` and `e2e/real/inhouse-no-chat.spec.ts`. Update `src/shell/{asks-count,not-on-team}.test.ts`, `e2e/real/start-errors.spec.ts`, the eval door tests. The proof here is that the whole `e2e` and `test-build` suites pass with no test using the team actor.

### PR 8: the actor, the second Access app and the team host go
- **Auth:** `InhousePrincipal`, `resolveInhouse`, `InhouseIdentity`, the `inhouse` branches in `server/auth/{authenticate,principal,stores,me-handler,matrix}.ts`, `service_on_inhouse`; `INHOUSE_ACCESS` in its one-app shape (`server/auth/config.ts`); `'inhouse'` out of `RoleSchema`, the matrix role lists, `MemberRow.kind`, the socket principal kinds; the classes `brand_data` and `technical`, `ownerObject`; `me.can` keys `viewMembers`, `viewAudit`, `exportAudit` and their readers.
- **Must delete:** the `wrong_kind` check in `resolvePerson` (`server/db/members.ts:181-182`). An old `kind='inhouse'` row must never block the same person from binding an Admin invite. Old rows are inert in Release 1: every person query filters on `kind = 'person'`.
- **Server:** `BRAND_WRITER` (`server/db/settings.ts:22`) becomes Admin only; `SEED_INHOUSE` and the `'inhouse'` writer column in `server/seed/brand.ts`; `server/notify-slack/routes.ts` `canEdit`; `server/do/brand-agent/core-shared.ts:172`; audit schema and text for `inhouse.first_sign_in`; notice copy in `server/notices/templates.ts` (privacy notices name the support contact; `connection_tool_changed` says "until an admin reviews it").
- **Restore confirm** (`app/ops/backup/reconcile/confirm.ts`): the actor and `approvedBy` must each be an active Admin in the restored database; they may be the same person. When that database has no active Admin at all, both are the service row `m_system`, and ops sends an Admin invite after. `not_inhouse` goes; `not_admin` stays.
- **Hub:** everything in 2.3. Test config hosts collapse to one.
- **Config and referee files:** `wrangler.{test,product,eval}.jsonc`, `wrangler.hub*.jsonc`, `scripts/check-product-config.mjs` (and `fail-apps-no-inhouse.jsonc`), `scripts/check-hub-config.mjs`, `scripts/sandbox/{names,deploy-config,deploy}.mjs` (no `-team` host), `.github/workflows/{ci,ship,targeted,sandbox-test-deploy}.yml` (`TEST_BUILD_INHOUSE_URL`), `app/playwright.config.ts:62-69`, `VERIFY.md` section 3, `e2e/support/test-build/{issuer,serve}.ts`, `e2e/ship/*.spec.ts`.
- **Lane and gate:** Lane 4 (auth, hub sign-in, wrangler, `.github/`, playwright config, `VERIFY.md`, sandbox scripts, `app/ops/backup/`). Ledger: role lists and classes in `access-matrix.ts`.
- **Build and review:** Opus; Sonnet (+ Neon on hard slices).
- **Tests:** update `server/auth/{authenticate,config,matrix,api-auth,p3-api-auth}.test.ts`, `server/testing/auth-fixtures.ts`, `server/db/members.test.ts`, `server/freeze/saved-names.test.ts`, `ops/backup/reconcile/{refusals,differential}.test.ts`, `hub/oauth/*.test.ts`, `scripts/check-{product,hub}-config.test.mjs`, `scripts/sandbox/{names,deploy-config,deploy}.test.mjs`, `e2e/support/test-build/issuer.test.ts`, `e2e/smoke/product.spec.ts`. **Add:** a request on any host but the one app's is refused; a person whose subject sits on an old `inhouse` row binds an Admin invite; the restore confirm cases above.
- **Proof it can't get before merge:** `sandbox-test-deploy.yml` runs `main`'s scripts against the PR's build, so it fails on this PR by design. Right after PR 8 and PR 9 merge, run `gh workflow run sandbox-test-deploy -f pr=<PR 10> -f sha=<sha> -f full=true` and the candidate deploy. Both must pass before anything else merges.

### PR 9 (ops repo): one host, one app, one address
Merges in the same sitting as PR 8.
- **Removes:** the team host everywhere: `scripts/lib/house.mjs` (`checkHouseWorker`: exactly one route; `INHOUSE_ACCESS` in the one-app shape; `checkHouseHub`: `CONNECT_REDIRECT_URI` on the brand origin, `CONNECT_REDIRECT_URI_BRAND` and `MCP_WRITES` no longer allowed), `scripts/house-config.mjs` (stops writing both), `scripts/house-deploy.mjs` (`planHosts`, `accessFailures`, `openPathApp`: brand host only), `scripts/{access-check,config,morning-check-door}.mjs`, `scripts/restore-drill.mjs` (`OPERATOR_SQL` lists active Admins; the `not_inhouse` hint goes), `scripts/lib/workflow-rules.mjs`, workflows `house-release.yml`, `house-restore-drill.yml`, `candidate-deploy.yml`, `test-deploy.yml`, `eval-deploy.yml`, `eval-run.yml`, and `AGENTS.md`. Variables no longer read: `HOUSE_TEAM_ORIGIN`, `SBX_TEAM_ORIGIN`, `HOUSE_MCP_WRITES`, the eval team origin and audience.
- **Lane and gate:** everything in ops is a sensitive path: Wasim's OK. The ops repo has had no CI since 2026-11-22.
- **Build and review:** Opus; Sonnet (+ Neon on hard slices) (ops `AGENTS.md` names Sonnet plus Opus; Neon takes Opus's seat because Opus builds).
- **Checks (laptop, light lock):** `actionlint`, then `INHOUSE_APP=<app main checkout>/app npm test`, both named in the commit's `Verified:` trailer. Tests: `scripts/{house,config,deploy,access-check,morning-check-door,restore-drill,workflows}.test.mjs`.

### PR 10: docs and the decision record
- **App repo:** new `docs/decisions/0032-one-door-two-roles.md` (replaces the team parts of 0004, 0025, 0027, 0030, which stay as history); `docs/data-map.md`, `docs/runbook-backend.md` (restore steps name an Admin), `docs/onboarding-checklist.md`, `app/README.md`, `app/DESIGN_APP.md`, `app/connector-kit/CHECKLIST.md`.
- **Docs repo (its own PR):** `docs/decisions.md` lines 34, 36, 37, 71, 88, 110, 123, 125, 144 plus the 2026-12-06 entries (one door, write switch, any approved extras); `docs/product/roles.md` rewritten; `docs/product/agent-tools.md`; `docs/demo/{scope,video-script}.md`; `docs/design/{claude-design-prompt.md,app-v4/README.md}`. `docs/design/homepage-copy-final.md` is read line by line: "in-house team" there may mean the brand's own staff.
- **Lane and gate:** Lane 4 (`docs/decisions/`). **Build and review:** Sonnet; Opus.
- **Also:** open this PR from `main` right after PR 8 is in, so its build is the final product. It is the open PR that PR 8's sandbox proof runs on. Record the ship reel on it while it's open (`gh workflow run ship -f pr=<n> -f spec=<file>`): an Admin connecting a tool, changing a technical setting and the ceiling, and promoting an Admin. It's the last app PR before Release 1.

**Release 1 to house: section 5.4.**

### PR 11: migration 0902 and the last clean-up (Release 2)
Merges only after Release 1 is live on house and its QA passed.
- **Adds:** `app/server/migrations/0902_drop_inhouse_actor.sql` and `0902.test.ts` (section 5.2).
- **Removes:** the literal `0` write to `admin_may_sign_in` (`server/db/tool-connections.ts`); the notice templates `connection_admin_step` and `connection_login_given`; the two clean-up lines from section 5.3; every `app/ops/` entry for `support_grants` and `team_requests` (`ops/tables/{core,index}.ts`, `ops/tables/team-requests.ts`, `ops/backup/tables.ts`, `ops/delete/rules.ts`, `ops/export/brand-for-caller.ts`, `ops/coverage/chat-watch-connectors/data-map.ts`); the `admin_may_sign_in` column in the export's `tool_connections` projection (`ops/export/brand-for-caller.ts`); their lines in `docs/data-map.md`.
- **Lane and gate:** Lane 4 (not additive; `app/ops/` backup, delete and export). Ledger: migration 0902.
- **Build and review:** Opus; Sonnet (+ Neon on hard slices).
- **Tests:** `0902.test.ts`; update `ops/tables/completeness.test.ts`, `ops/export/brand-for-caller.test.ts`, `server/db/migrations.test.ts`.

## 5. Data, stored state and house cut-over

### 5.1 Why two releases
Two reasons, both from the repo. `AGENTS.md` section 6: never drop or rename in the release that stops using a column (#863 then #864 is the pattern). And the house deploy applies migrations before it deploys the Worker, so a drop in Release 1 would break the old Worker while it still serves. There's no fixed waiting time: PR 11 merges once Release 1 is live and checked.

### 5.2 Migration `0902_drop_inhouse_actor.sql`

**Old team rows are retired, not converted and not deleted.** Converting would collide with the owner's own Admin row on the open-email and subject indexes. Deleting is impossible: 25 `REFERENCES members(id)` across 15 migration files, none with a delete action, and the audit log can't be rewritten. Each `kind = 'inhouse'` row becomes `kind = 'person', role = 'admin', status = 'removed', subject = NULL, email_norm = NULL, removed_at_ms = COALESCE(removed_at_ms, created_at_ms)`, name kept. The id is unchanged, so every audit line, `connector_accounts.connected_by` and `tool_connections` row it made still points at a real row with a readable name. It can't sign in and isn't on the Members page.

Statements, in this order:
1. `PRAGMA defer_foreign_keys = ON;` (D1 ignores `foreign_keys = OFF`).
2. Copy `members` to a plain holding table. `DROP TABLE members`. `CREATE TABLE members` **under its final name** with `kind IN ('person', 'service')` and the matching table CHECK. Insert the rows back, retiring team rows as above. Drop the holding table. Recreate `members_subject`, `members_open_email`, `members_service`. The usual "build `members_new`, then rename" order must not be used: rows put into a table with another name don't settle the deferred check, so the commit fails.
3. `ALTER TABLE tool_connections DROP COLUMN admin_may_sign_in;` Its CHECK names only that column, so no rebuild is needed (same as 0841).
4. `DROP TABLE support_grants;` `DROP TABLE team_requests;`
5. Delete `notice_reads` then `notices` rows for the templates `connection_admin_step` and `connection_login_given`.
6. `DELETE FROM settings WHERE key IN ('t:mcp_writes', 's:cap_ceiling');` (the second only if question 2 is yes). Release 1 already ignores these rows: the settings reader skips keys it doesn't know.

**Test `app/server/migrations/0902.test.ts`**, on real workerd D1, in the style of `0841.test.ts`:
- Differential: migrate to 0901, load data, apply 0902, compare with the same data in a database built straight to 0902. The schema differs from 0901 only by the two CHECKs, the dropped column and the two dropped tables (indexes and triggers compared too).
- Property (`fast-check`, run count from `runs(tier)`): random people in every status, team rows that share an email or subject with a person, service rows, and at least one child row for every one of the 25 references to `members`, pointing at a team row, including `audit_log` and `connector_accounts`.
- Asserts: the commit succeeds; `PRAGMA foreign_key_check` is empty; every non-team row is unchanged; every team row is retired as specified with its id kept; an insert with `kind = 'inhouse'` fails; the two tables and the column are gone; other notices and settings are untouched; `audit_log` is unchanged row for row.

### 5.3 State stored outside D1
- **BrandAgent object** (one per brand). PR 1 adds two idempotent lines to its start-up (`server/do/brand-agent/schema.ts`): delete tasks of kind `grant-expiry` (a task of an unknown kind is quarantined and turns the runs signal red) and delete `authority` rows of kind `grant`. New objects create `authority` with `kind IN ('member')`. House's object runs the lines on its first request after Release 1. PR 11 deletes the two lines.
- **Hub connection records** hold `adminMaySignIn` under a strict schema, checked on every write. PR 3 adds one line at the single load point (`#stored()` in `hub/signin/core-connections.ts`) that drops the old key on read. PR 11 deletes the line. By then no stored record may still carry the key: pre-flight step 3 counts house's connections (none expected), and if there are any, the owner removes and re-adds them from Tools after Release 1.
- **Old audit lines** for `support.*`, `grant.*`, `inhouse.first_sign_in` and `team_request.*` stay (the log is append-only). The reader is already fail-soft: they show as "made a change this version no longer describes" with the stored action name. This is visible on house and expected.

### 5.4 House cut-over (Release 1)

**Pre-flight** (reads on house; changes by the owner where marked)
1. The owner's person row is an active Admin, bound to the email he signs in with on the brand host. If not, the house release run with its first-admin option (`house-deploy.mjs --first-admin`) writes his invite.
2. Anyone else of ours who needs house gets an Admin invite, and their email is in the brand Access app's policy (owner, dashboard).
3. Read and note: count of `tool_connections`, and any connection tool in `write` mode; the `t:mcp_member_approve` marks; live support grants; `t:mcp_writes`, `HOUSE_MCP_WRITES`; `s:cap` and `s:cap_ceiling`; `t:webfetch_mode`.
4. **The release must not turn anything on by itself.** The write switch and the `mcp.tool.call` ceiling row both go, so per-tool mode is the only gate left: if any connection tool is in `write` mode while either half of the write switch is off, set it to `read` or `off` first, and clear any `t:mcp_member_approve` mark (expect none of either). If `s:cap_ceiling` is lower than `s:cap`, lower `s:cap` to it first. End any live support grant in the app.
5. Slack app (owner): add the brand callback (`HOUSE_BRAND_ORIGIN` + `/api/connect/callback`) to its redirect URLs. Keep the old one for now. Do the same at any provider where a client was registered by hand.
6. Diagram-frame Bypass Access app (owner, dashboard): remove its team-host destination. The new lock refuses any destination that isn't the brand host, and the house token can only read Access.
7. Note the current Worker and hub version ids and the current `HOUSE_INHOUSE_ACCESS` value (password manager, never git). Take a fresh backup.

**Release**
8. PR 8, then PR 9, merged back to back. Set `SBX_INHOUSE_ACCESS` and the eval access variables to the one-app shape. Sandbox and candidate proof green (PR 8's note). Then PR 10.
9. Set `HOUSE_INHOUSE_ACCESS` to the one-app shape.
10. Dispatch `house-release.yml` at the app `main` sha. It runs the locks, applies migrations (none from this plan), deploys the hub, then the Worker, then health and smoke. Between the two deploys the new hub's strict schemas refuse the old Worker's connect calls and any v3 pending sign-in (`invalid_args`); nothing is lost, and it ends when the Worker lands. After the Worker lands, any hibernated socket from an old Inhouse team sign-in closes once with `4401`. The Worker's deploy names one route, the brand host, with `override_scope: true`, so it removes the team Custom Domain from the house Worker as it deploys.

**Live QA on the brand host**
11. As the owner (Admin): Tools shows Connect a tool and full controls; change a model, most steps, a retention value and a ceiling row; invite a second Admin, demote and promote them; try to remove yourself as last Admin (refused); audit log opens and old team lines read as "no longer describes"; pause and resume.
12. As a Member: own chats only; no technical controls; "What the agent can do" hidden; a direct call to another person's chat, run or socket is refused. As the second Admin: the same refusals on the owner's chat.

**Teardown (owner, dashboard and repo variables)**
13. Check the team custom domain is gone from the house Worker (the Release 1 deploy removed it; detach it if it's still there), then delete the team Access app and any DNS record left for that host. Remove the old redirect URL from the Slack app. Delete the variables `HOUSE_TEAM_ORIGIN`, `SBX_TEAM_ORIGIN`, `HOUSE_MCP_WRITES` and the eval team origin and audience. One sweep of leftover `-team` hosts and Access apps in the sandbox zone.

**Last step**
14. **The owner reconnects Slack from the brand app as an Admin** (Tools, Slack, Connect). Check that it returns to the brand host, that `connector_accounts.connected_by` is now his Admin row, and that the notice channel picker works.

### 5.5 Release 2
Merge PR 11. Take a fresh backup and note the D1 Time Travel bookmark. Dispatch `house-release.yml` (it applies 0902 before the Worker). Check: `PRAGMA foreign_key_check` empty, member count unchanged, no `inhouse` kind, both tables gone. Take a new backup, then run `house-restore-drill.yml` with the owner's Admin id as operator and approver.

### 5.6 Rollback
- **Release 1, before teardown:** roll the Worker and hub back to the noted versions, then re-attach the team Custom Domain to the house Worker (the Release 1 deploy removed it, and a version rollback doesn't bring a route back), restore the two-app `HOUSE_INHOUSE_ACCESS`, put the Bypass app's team destination back, then land revert PRs through the queue. D1 is unchanged by this plan in Release 1, so the old code works at once. Two things don't come back by themselves: a connection made on Release 1 must be removed and re-added (its record lacks the old key), and ended grants stay ended.
- **Release 1, after teardown:** fix forward. Re-creating the team Access app and host is the fallback.
- **Release 2:** migrations are forward-only. Rolling back means restoring the house database from the bookmark or backup taken just before, then rolling the Worker back. Slack reconnect failing is a config fix (redirect URL list, `CONNECT_REDIRECT_URI`), not a rollback.

## 6. Removal checklist

Run after PR 11, in the app repo (`app/`, `.github/`, root guides, `docs/` current files, `FEATURE_MAP.md`), the ops repo and the docs repo's current docs. Each pattern must return nothing outside the allow list.

**Allow list**
- History: migrations `0001` to `0901`, `0902_*.sql` and `0902.test.ts` (they name what they drop), `app/evals/results/`, `app/test-removals.txt`, `docs/history/`, `docs/plans/`, decision records `0001` to `0031`, the docs repo's `plans/` and `research/`, and fixtures that hold old stored demo state on purpose (`e2e/support/fixtures/demo-storage-pre-seam.json`).
- The product's own name: the `inhouse` MCP server and `mcp__inhouse__*`, `RESERVED_CONNECTION_SLUGS`, `INHOUSE_ACCESS`, `INHOUSE_TEST_BUILD`, `INHOUSE_EVAL_*` without a team origin, `inhouse-hub`, `inhouse-sbx-*` without `-team`, `x-inhouse-principal`, "Inhouse agent", "Inhouse support", turn lines that begin "Inhouse:".

**Patterns** (regular expressions, case-sensitive unless noted)
1. Actor: `resolveInhouse|InhouseIdentity|InhousePrincipal|InhouseAccount|SEED_INHOUSE|ACTIVE_INHOUSE|not_inhouse|service_on_inhouse|asInhouse|signInhouse|[iI]nhouse(Fetch|Api|Put|Headers|Id|Grant|Member|Actor|WriteProblems|Origin|Aud)\b|(by|noGrant|without|no|raw|it)Inhouse|INHOUSE_BRAND_WRITES|inhouse-brand-writes|(principals|tokens|ids|members|who|api|RETURN)\.inhouse|m_inhouse|mem_test_inhouse|sub-inhouse|ADMIN_OR_INHOUSE|inhouse_team|inhouse-(no-chat|account|shell)|apps-no-inhouse|inhouse\.localhost`
2. Kind and role value: `['"]inhouse['"]`. Every hit must be an allow-listed product name.
3. Grants: `support_grants|supportGrant|grantSupport|GRANT_HOURS|MeGrantSchema|grant_required|grant_live|grantLive|grantRequired|grantEnded|grant-status|expired-grant|grant-expiry|GRANT_EXPIRY|onGrant(Ended|Created)|closeGrant|CLOSE_GRANT_ENDED|grantEndsAtMs|not-read\b|NotRead|support\.(access|attach)|grant\.(created|ended|expired)|/api/grants`
4. Admin limits and hand-off: `admin_read_only|ADMIN_READ_ONLY|adminWrite|ADMIN_WRITE|adminStep|ConnectionStep|adminMaySignIn|admin_may_sign_in|adminOffConnection|[aA]ctorRefusal|ConnectionActorKind|actorKind|adminGaveLogin|connection_admin_step|connection_login_given|YourStep|WaitingForAdmin|admin_target|wrong_kind|wrongKind|switchModel|viewMembers|viewAudit|BRAND_PERSON_ROLES|ownerObject|returnAddressFor`. Also `exportAudit` as a `can` key; the route handler of that name stays.
5. Team requests: `team_request|teamRequest|TEAM_REQUEST|team-requests|TeamWindow|openTeam|request_limit|requestLimit`
6. Write switch: `mcp_writes|MCP_WRITES|mcpWrites|McpWrites|mcp-writes`
7. Hosts and variables: `CONNECT_REDIRECT_URI_BRAND|HOUSE_TEAM_ORIGIN|SBX_TEAM_ORIGIN|TEST_BUILD_INHOUSE_URL|EVAL_INHOUSE_(ORIGIN|AUD)|CONTRACT_REAL_INHOUSE|--inhouse-(origin|aud)|inhouse-sbx-[a-z0-9-]*-team`. In `app/scripts/sandbox/` and the ops repo also `-team\b` and `\bteam:`. Plus a search for the old value of `HOUSE_TEAM_ORIGIN` in ops and docs.
8. Copy (case-insensitive): `inhouse team|team console|team host|support access|ask the team|ask to raise it|request a tool|request a skill`
9. If approved: `cap_ceiling|capCeiling|overCeiling` (question 2) and `CONNECTIONS_ON|connectionsOn|connections_off|CEILING_EDIT_ON|ceilingEditOn|writes_off|writesOff|WRITES_OFF|QUESTIONS_ON` (extras E1).

**Outside the repos** (checked by eye at teardown): the team Access app, the team custom domain and DNS record, the Bypass app's team destination, the old Slack redirect URL, the repo variables in step 13, leftover sandbox `-team` hosts.

## 7. Other extras to cut

Found while checking this refactor. Wasim decides each. Most valuable first.

**E1. Three build switches that are always on.** `CONNECTIONS_ON` (`app/server/api/tool-connections/switch.ts`; 16 files name it or `connectionsOn`, 25 name its refusal `connections_off`, the hub contract has the code), `CEILING_EDIT_ON` (`app/server/api/ceiling-store.ts:94`; 9 files; refusal `writes_off`; the UI carries a "writes off" state) and `QUESTIONS_ON` (`app/server/questions/switch.ts`; 5 files).
- Why extra: each is `export const X = true`. The off path can't happen in any build, yet it's kept alive with its own tests, error codes, UI states and demo code. In `switch.ts` the test-build half is dead code while the constant is true.
- Cost of cutting: you lose a one-line way to freeze connecting, ceiling edits or questions. A freeze would then be a small code change. Both need a PR and a deploy, so the speed is the same. Day to day, an Admin can still pause a tool, pause the agent or turn a ceiling row off.
- Recommendation: **cut now**, as one optional PR after PR 3 (Opus; Lane 4 for deleted tests; `routes.ts` and write paths are touched, so two gate lines). About 40 files, nearly all deletions.

**E2. The monthly spend ceiling `s:cap_ceiling`** (`app/server/usage/settings-sql.ts`, 20 files). A limit above the Admin's own cap that only the team could set. Once Admins write every technical key it caps nobody. Cost of cutting: none in behaviour, as long as the pre-flight lowers `s:cap` where the ceiling was lower. Recommendation: **cut now**, inside PR 2 (question 2).

**E3. Web reach `t:webfetch_mode` has no control.** It switches "listed websites only" to "any public website". Only the API and the evals can set it; `WebsiteList.tsx` just shows a note. After this refactor it's an Admin power nobody can reach. Recommendation: **add one row now** in PR 5 (question 3). The other honest choice is to remove the open mode and its eval set, which loses a working feature.

**E4. Settings keys no server code reads.** `t:tone`, `t:signs`, `d:2fa`, `n:channel`, `n:slack` appear in no file under `app/server` or `app/hub`; `n:weekly` is only seeded. They sit in the product's settings table (`app/shared/contract/settings-table.ts`), so the API accepts writes that do nothing, and after this refactor Admins can make those writes. Their rows show in the demo only. Cost of cutting: the demo loses rows, or keeps them as demo-only data outside the product contract. Recommendation: **cut later**, a small PR of its own after Release 2. It isn't on this refactor's path and touches demo screens.

**E5. Folded in already, no decision needed:** the three always-true `me.can` keys (2.2), the two dead route classes (2.1), the hub's two-address machinery (2.3), the `tool_connections` rebuild Neon planned (a plain column drop does it).

**Looked at, keep:**
- `me.can` as a whole. All seven keys now equal "is an Admin", but they're derived from matrix rows, which keeps the UI honest with the server. Cutting it means rewriting many screens for no gain.
- Two releases for the migration. Required by the repo rule and by the deploy order (5.1).
- The hub variable `SLACK_PRIVATE_SEARCH`. A real behaviour choice read by the Slack route, not part of this.
- The per-tool "members can approve" mark and the ceiling. They are the permission system.

## 8. Risks

1. **Privacy regression.** The grant paths are spread over routes, sockets and the BrandAgent object. Guard: PR 1's added Admin-versus-other-person tests on every such path, and the live checks in step 12.
2. **The `members` rebuild.** It leans on deferred foreign keys in D1. Guard: the statement order in 5.2 and `0902.test.ts` on real workerd D1 with a child row for every reference to `members`. If D1 still refuses the commit, stop: the fallback (retire the rows with an UPDATE and leave the old CHECK text in the schema) leaves one leftover and needs Wasim's OK.
3. **The release turning writes on or lifting a cap.** Guard: pre-flight step 4.
4. **PR 8 can't be proven in the sandbox before it merges.** Guard: PR 8 and PR 9 merge together, with the sandbox and candidate runs right after, before anything else lands.
5. **Ops has no CI.** Guard: the local checks in the `Verified:` trailer, three reviewers, and `house-release.yml` running its locks before it changes anything.
6. **Slack return address.** Guard: the brand callback is added before the release, and the reconnect is the last cut-over step.
7. **Wider Admin trust.** An Admin can now trust tools, register clients and raise the ceiling. That's the decision. The per-tool mode, per-call approval and audit lines stay, and every change is in the audit log.
8. **Prompt drift.** Two prompt-folder edits. Guard: the eval suite and morning-check set on PR 4 and PR 6, results committed, no drop below the committed baseline.

## 9. Questions for Wasim

1. **Team requests: keep or remove?** Options: remove the feature (window, routes, agent tools, table); or keep it and build a way for someone to answer. **Recommendation: remove.** The only caller of the answer route (82) was the team actor, so after this refactor nobody could answer a request. Planned as PR 6.
2. **The monthly spend ceiling above the Admin's cap (`s:cap_ceiling`): keep or remove?** **Recommendation: remove** (E2). It can't limit an Admin who can edit it. The $100 job-budget limit in code stays.
3. **Web reach ("listed websites" or "any public website").** Options: (a) add one row in Settings, Inhouse agent, with the demo twin; (b) remove the open mode and its eval set; (c) leave it API-only. **Recommendation: (a).** You decided Admins hold every technical setting; without a control this one can't be reached. (c) leaves a hidden power.
4. **Support contact.** Three places used to open a team request or name the team: the "Delete Inhouse agent and its data" row, the too-large-export line and the Shopify privacy notices. The app has no support address anywhere today. **Recommendation:** the words "Inhouse support" plus one email address you give, shown as plain text. I need the address.
5. **Paid eval runs.** Two prompt-folder PRs (4 and 6) each run the eval suite and the morning-check set. The last full round cost $5.63. **Recommendation: approve a cap of $30 for both runs together.**
6. **Extras E1 and E4** in section 7: cut now, later or keep. My picks: E1 now, E4 later.

**Technical questions closed in this pass** (say so if you disagree):
- `INHOUSE_ACCESS` shape: flat `{ teamDomain, origin, aud }`.
- Restore confirm: operator and approver are each an active Admin and may be the same person; `m_system` stands in only when the restored database has no Admin. Brand consent is the written approval in the runbook, which code can't check.
- The Admin hand-off (`adminMaySignIn`, "Your step", its two notices): removed. It follows from decision 2.

## 10. Locked by Wasim, 2026-12-06 (Part 1)

1. Team requests: removed (PR 6 as planned).
2. `s:cap_ceiling`: removed (E2, in PR 2).
3. Web reach: (a) one Settings row in Settings, Inhouse agent, with its demo twin (PR 5).
4. Support contact: "Inhouse support" plus wasim@usefulbuild.com as plain text, in the three places.
5. Paid evals: approved, cap $30 for both prompt-folder runs together.
6. Extras: E1 cut now (one PR after PR 3). E4 cut now too (not later): fold into this refactor.
7. Review rule (updated by Wasim later on 12-06, see section 4 rules): Opus and Sonnet review (never the builder's model); Neon may join on hard slices; Fable only for escalation.
8. PR shape (Option A, locked): one integration branch `fleet/one-door` from main. Slices (PRs 1-8, E1, E4, PR 10's app-repo docs) land as small PRs into it, each reviewed on its own by Opus or Sonnet (not the builder's model); PRs into the branch run the fast CI jobs, each merge runs the heavy suites (VERIFY.md fleet rules). One final PR `fleet/one-door` into main: full CI, whole-branch review (Sonnet + Neon), Lane 4, Wasim's one OK. Outside the branch: the ops PR (PR 9, merged with the fleet PR), Release 2 (PR 11, after Release 1 is verified on house) and the inhouse-docs decision-log PR. Order: slices, evals on the fleet head (cap $30), Wasim OK, fleet + ops merge, house release, Wasim connects Slack from the brand app as an Admin, morning-check, Release 2.
9. Part 2 (end state) locked, with two additions: (a) the "Use a write tool / A connected tool" row on What the agent can do is pending Wasim's answer (recommendation: remove it too; per-tool read/write/off is the only switch; it has no limits today, perDay false in `shared/packs/installed.ts:24`); (b) Settings wording: Neon drafts names for every group, page, section and row (You and team settings) into `settings-names.md`; Wasim approves; the approved wording then joins PR 5.
10. Locked: the "Use a write tool / A connected tool" row on What the agent can do is removed too. Per-tool read/write/off is the only switch for connected-tool writes (plus pause tool, pause agent, per-call OK). The `mcp.tool.call` ceiling row, its pack entry and its claim-guard ceiling check go; the Shopify and Slack rows stay.
11. What the agent can do page: redesign (layout, naming, less text). 2-3 mockups first (design bar), Wasim picks, then it joins PR 5 with the approved Settings wording.
12. Today 'Needs you' cards: size check requested (Wasim 12-06 23:00). Measured ~460px wide each, 20px title, 24px figure, row 936px vs 720px composer. 3 mockups (current, tighter two-column, alternative) in today-cards/; Wasim picks; joins PR 5.
13. Settings wording locked (Wasim 12-06): every name in settings-names.md as proposed (with the mcp.tool.call row removed). Approval cards keep the button 'Always allow'; the Settings page is 'Auto-approvals'. Mockups and builders use these names (the ceiling designer's 'Actions' page name is superseded by 'Actions and limits').
14. Designs locked (Wasim 12-06): Actions and limits page = mockup A (ceiling-mockups/a.html: grouped list per tool, one limits line, switch, inline Edit; locked names apply). Today cards = mockup C (today-cards/c.html: one column at 720px, 155px cards, amount on the right; exact class changes in today-cards/notes.md). Both join PR 5. Note from the designer: admins saving limits needs the server change (server/api/ceiling.ts:30), already in PR 2.
