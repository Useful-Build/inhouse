# 0032. One door, two roles: the Inhouse team actor is removed

> **Superseded in part by [0033](0033-connected-tools-switch-is-the-approval.md), 2026-12-07.** Item 6's exact OK for each connected write is replaced by the Tools page switch (Off, Ask each time, On). The other guards stay.

- Status: accepted, 2026-12-06 (Wasim, Parts 1 and 2 of the plan, locked the same day)
- Amends: [0025](0025-slack-is-a-connected-tool.md), [0027](0027-learn-from-executor-dont-run-it.md) and [0030](0030-m6-lab-then-house-and-drop-proactive-mode.md) (their Inhouse team parts). Those records stay as history.
- Plan: [One door, two roles](../history/2026-12-06-one-door-two-roles.md) (sections 1, 2, 5 and 10)

## Context

The product had three kinds of sign-in: a brand's Member, a brand's Admin and the Inhouse team. The team had its own
host, its own Cloudflare Access app, its own member kind and a second return address for connected tools. It held the
technical settings, the permission ceiling and connecting tools (Slack too), while an Admin saw those read-only. To
read a brand's chats it needed a time-limited grant from the brand. Each of these paths needed its own code, tests,
copy, sample data and ops locks, and a few could not work without the others (team requests could only be answered by
the team).

## Decision

1. **One door.** One app, one host, one Access application and one return address per brand. The team actor, its host,
   its Access app, its member kind and every path built only for it are removed, with nothing parked behind a flag.
2. **Two roles: Member and Admin.** All Admins are equal. Any Admin may invite, promote, demote and remove Admins. The
   last Admin can never be removed or demoted. Our own people are ordinary Admins, let in through the brand's own
   Access app.
3. **Admins hold every technical setting.** All settings, the permission ceiling, trust, hand-registered clients, pause,
   and connecting any tool, Slack included, from the brand app. `admin_read_only` and its exceptions are gone. The
   `me.can` keys that only hid things from the team went with it.
4. **Chat privacy has no exception.** No one reads another person's chat, run, trace, live socket, chat input file or
   a routine's run chat. Admins are not an exception, and the grant paths are removed, not handed to Admins. The
   support grant (table, routes, UI, audit actions) is removed. A system routine's run (its chat holds no person's words) is readable by Admins; a person's routine run only by its creator (`mayReadRoutineTrace`). Our staff reach
   chat contents only from the backend, under the data agreement. What an Admin still sees of other people's things is
   unchanged: the facts on approval cards (never the chat), skills, "Always allow" permissions, questions asked by
   routines, the audit log, brand memory waiting for approval, members, usage and files the agent made.
5. **Team requests are removed**, front and back: the window, the routes, the agent tools and the prompt text.
6. **The write switch for connected tools is removed**: the setting `t:mcp_writes`, the hub variable `MCP_WRITES` and
   the `mcp.tool.call` row on the Actions and limits page (with its pack entry and its ceiling check). A connected
   tool's write has no ceiling row. What guards it: each tool's mode (`read`, `write` or `off`, confirmed by an Admin
   at the tool's pinned hash, on a live connection that isn't paused), an exact OK for each call (an Admin's, or the
   asking Member's where "members can approve" is on for that tool), pausing the tool or the agent, and the rule that
   one tool's data never goes to a tool that isn't trusted. "Always allow" never covers it. The "Changes in connected
   tools" row is removed too.
7. **Extras cut with it.** E1: the three always-on build switches (`CONNECTIONS_ON`, `CEILING_EDIT_ON`,
   `QUESTIONS_ON`). E2: the monthly spend ceiling above the Admin's cap (`s:cap_ceiling`), which only the team could set, so once Admins hold every technical key it caps nobody.
   E4: the settings keys no code reads (`t:tone`, `t:signs`, `d:2fa`, `n:channel`, `n:slack`, `n:weekly`). Web reach
   (`t:webfetch_mode`) gets one Settings row so an Admin can reach it.
8. **Support contact.** Where the app used to open a team request or name the team (deleting the Inhouse agent and its
   data, an export that is too large, the Shopify privacy notices), it names "Inhouse support" and one email address as
   plain text. The same line is on the crash screen, in Help and in the account menu. The address is in
   `app/shared/support-contact.ts`, not in this repo's docs.
9. **Hub.** One return address, `CONNECT_REDIRECT_URI`, on the brand origin. Hub calls carry the member id only; who may
   call is the product access matrix's job. New client registrations list one redirect address, and existing ones that
   list both keep working. `INHOUSE_ACCESS` is `{ teamDomain, origin, aud }`.
10. **Two releases.** Release 1 is code only: it needs no migration, so the old Worker still works if it is rolled back.
    Old team rows stay in the database, inert (every person query filters on `kind = 'person'`). Release 2 follows once
    Release 1 is live and checked. It carries migration `0902_drop_inhouse_actor.sql`: it retires each team member row
    (kept, with its id, as a removed Admin with no sign-in, so the audit log and connection records still point at a
    real row), tightens the member kind, drops `tool_connections.admin_may_sign_in` and the `support_grants` and
    `team_requests` tables, and deletes the two retired notice templates' rows and the two retired settings rows. Stored rows for the E4 keys stay, inert (the reader skips unknown keys).
    Two releases are needed because migrations are forward-only (never drop in the release that stops using a column)
    and because the house deploy applies migrations before the Worker.

## Consequences

- The access matrix goes from 122 rows to 115 (rows 16 to 18 and 80 to 83 deleted). Its classes shrink to `baseline`,
  `personal`, `open`, `report` and `webhook`.
- Wider Admin trust is the decision: an Admin can trust tools, register clients and raise the ceiling. Per-tool mode
  and the OK for each call stay, and every change is in the audit log.
- Old audit lines for `support.*`, `grant.*`, `inhouse.first_sign_in` and `team_request.*` stay (the log is append-only)
  and show as "made a change this version no longer describes".
- Restore: the confirm's actor and `approvedBy` are each an active Admin in the restored database, and may be the same
  person. Only when the restored database has no active Admin are both the service row `m_system`, and an Admin invite
  follows. Brand consent is the written approval in the runbook.
- `docs/data-map.md` keeps the `support_grants` and `team_requests` rows until Release 2 drops the tables.
- Records 0025, 0027 and 0030 carry a note that this record amends their team parts. Where they say "the
  Inhouse team", read "an Admin".
- Removal is checked by the plan's section 6 patterns after Release 2.
