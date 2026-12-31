# Decision records

One short record per decision that shaped this repo: its context, the decision and what follows from it. Each links
the plan section it came from. Ids are unique and never reused. A changed decision gets a new record that says which
one it replaces.

The plans and the UI tracker gave decisions their own ids, and those collided (the UI tracker's D1 to D9 and the setup
plan's D1 to D6). This table is the one place an old id resolves. A bare `D<n>` in code or app docs is the UI
tracker's.

| Record | Decision | Was |
|---|---|---|
| [0001](0001-base-variants-upstream-or-wrapper.md) | Base variants: upstream what any app needs, wrap the rest | UI plan 2 D1 |
| [0002](0002-one-card-per-answer.md) | One card per answer | UI plan 2 D2 |
| [0003](0003-phone-answer-actions.md) | Phone answer actions: Copy, steps and a menu (frozen by 0031) | UI plan 2 D3 |
| [0004](0004-phone-team-settings-read-only.md) | Team settings are read-only on a phone (frozen by 0031) | UI plan 2 D4 |
| [0005](0005-us-formats-one-demo-clock.md) | US formats and one demo clock | UI plan 2 D5 |
| [0006](0006-slack-is-a-connected-channel.md) | Slack is connected in the demo, as a channel (superseded by 0025) | UI plan 2 D6 |
| [0007](0007-phase-1-memory-in-local-storage.md) | Phase 1 memory in local storage | UI plan 2 D7 |
| [0008](0008-off-script-answer.md) | What the agent says to an off-script question | UI plan 2 D8 |
| [0009](0009-leaving-a-chat-finishes-the-answer.md) | Leaving a chat mid-answer finishes it in the background | UI plan 2 D9 |
| [0010](0010-integration-branch-per-project.md) | One integration branch per big project | Setup D1 |
| [0011](0011-workers-previews-from-trusted-workflow.md) | Per-PR Workers Previews, deployed by a trusted workflow_run | Setup D2 |
| [0012](0012-public-preview-urls.md) | Public preview URLs | Setup D3 |
| [0013](0013-rulesets-as-committed-json.md) | Branch rulesets as committed JSON, with no bypass | Setup D4 |
| [0014](0014-global-skills-follow-the-repo.md) | Global skills follow once the flow has shipped | Setup D5 |
| [0015](0015-one-cloudflare-token-in-environments.md) | One Cloudflare token, held in GitHub environments | Setup D6, PD5 |
| [0016](0016-ship-recording-and-exact-sha-approval.md) | Ship recording, and approval of the exact SHA (phone half frozen by 0031) | Setup landing flow |
| [0017](0017-hardening-before-the-backend.md) | Harden the demo first, plan the backend separately | PD1 |
| [0018](0018-custom-domain-indexable-demo.md) | A custom domain, and the demo is indexable | PD2, PD3 |
| [0019](0019-deploy-on-merge-with-rollback.md) | Deploy on merge, with rollback by version id | PD4 |
| [0020](0020-client-errors-into-workers-logs.md) | Client errors go to Workers Logs | PD6 |
| [0021](0021-monitoring-and-runbook.md) | Monitoring: a scheduled check, a runbook and (not built yet) Web Analytics | PD7 |
| [0022](0022-icon-font-subset.md) | Subset the icon font | PD8 |
| [0023](0023-repo-security-settings.md) | Repo security settings | PD9 |
| [0024](0024-issues-only-contributions.md) | Issues welcome, outside PRs not accepted | PD10 |
| [0025](0025-slack-is-a-connected-tool.md) | Slack is a connected tool the agent reads, and a channel from Act (supersedes 0006) (team parts amended by 0032; read-only rule superseded by 0033) | P5 |
| [0026](0026-one-agent-replaces-watch-act-run.md) | One agent with a proactive switch replaces Watch, Act and Run (the switch was dropped by 0030) | Master plan 2026-11-24 |
| [0027](0027-learn-from-executor-dont-run-it.md) | Learn from Executor's sign-in code, don't run it (team parts amended by 0032) | Connect any tool 2026-11-26 |
| [0028](0028-merge-lanes-and-merge-queue.md) | Merge lanes, a merge queue, and narrow re-runs | Merge policy walk-through 2026-11-27 |
| [0029](0029-reviewers-by-builder-model.md) | Reviewers by the builder's model, Fable for escalation and milestones (item 3 amended by 0038, items 1 to 3 replaced by 0040) | Stage 1 build 2026-11-30 and 2026-12-01 |
| [0030](0030-m6-lab-then-house-and-drop-proactive-mode.md) | M6 "lab, then house", and proactive mode (M5) dropped (team parts amended by 0032) | Stage 1 build 2026-12-01 and 2026-12-02 |
| [0031](0031-desktop-first-phone-frozen.md) | Desktop web first, phone frozen | Wasim, 2026-12-05 |
| [0032](0032-one-door-two-roles.md) | One door, two roles: the Inhouse team actor is removed (amends the team parts of 0025, 0027 and 0030) (item 6 superseded by 0033) | Wasim, 2026-12-06 |
| [0033](0033-connected-tools-switch-is-the-approval.md) | Connected tools: the Tools page switch is the approval (supersedes in part D3, 0025 and 0032 item 6) | Wasim, 2026-12-07 |
| [0034](0034-staff-traces-carry-content.md) | Staff traces carry full content; credentials never (clarifies 0032 item 4) | Wasim, 2026-12-08 |
| [0035](0035-session-kept-between-messages.md) | A chat's session process is kept between its messages (the SDK's budget on a kept query covers 5 turns; the ledger holds each turn) | Speed P11, Wasim's Y5, 2026-12-10 |
| [0036](0036-session-started-ahead.md) | A new chat's session process is started ahead of its first message (a spare with no token; the chat id held 60 s for its person) | Speed P12, standing yes of 2026-12-10 |
| [0038](0038-fleet-and-milestone-reviewers.md) | Fable reviews the fleet diff, Opus the milestone, both at once (amends 0029 item 3; models no longer fixed, 0040) | UI polish 2, Wasim 2026-12-13 |
| [0040](0040-agents-pick-their-models.md) | The agent picks its workers and reviewers, model and effort, within limits (replaces 0029 items 1 to 3, amends 0038) | Wasim 2026-12-21 |
| [0041](0041-build-loop-then-ship-loop.md) | A build loop opens separate PRs into `main` and stops; Wasim picks, then one house release and one live QA. One reviewer for a normal PR, two for a sensitive one (replaces 0010 and 0038, and 0040's reviewer rules) | Wasim 2026-12-27 |
| [0042](0042-semver-releases-after-house-qa.md) | SemVer from v1.0.0: one tag and GitHub Release per ship loop whose house QA passed, none per merge (amends 0019) | Wasim 2026-12-31 |

`PD` ids are the [production plan](../history/2026-11-19-production.md#decisions)'s. The
[backend plan](../history/2026-11-19-backend.md#decisions)'s `BD1` to `BD13` don't collide. That plan was retired (0026)
before it turned them into records, so they stay in it as history: read them for why, not as current decisions.

## Backend spike and phase records

The backend's spike and phase results are records too, named by the phase that made them rather than numbered, because
the phase plans link them by name. Each states what was tested, the numbers, the verdict and what it changed in the
[backend plan](../history/2026-11-19-backend.md).

| Record | What it settled |
|---|---|
| [p0-s1-runner](p0-s1-runner.md) | The runner on `ctx.container`, session store, deferred calls and sizing (standard-4 pool) |
| [p0-s2-container-guards](p0-s2-container-guards.md) | Container guards, the locked built-in tools and skills, PDF and spreadsheet |
| [p0-s3-previews](p0-s3-previews.md) | Worker Previews: alarms and per-PR D1 work, containers didn't start |
| [p2-previews-retest](p2-previews-retest.md) | Wave 0 retest: containers do run in Previews, and Access with a service token works |
| [p0-s4-connector-hub](p0-s4-connector-hub.md) | The connector hub is our own gateway Worker; Shopify reads and Slack's MCP server |
| [p0-s5-memory-tool-choice](p0-s5-memory-tool-choice.md) | Memory recall and tool choice eval, and the softer memory rule |
| [p3-local-containers](p3-local-containers.md) | S6: the SDK sandbox can't start under `wrangler dev` (Mac or GitHub runner); decision Q2 applies |
