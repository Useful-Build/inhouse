# Cleanup audit fix plan (Phase 3), base `main` @ fa59cccd

Findings with full evidence: `verify/cleanup-audit/findings-{a,b,c,d}.md`. Orchestrator verdicts: `verdicts.md`.
**Status: done.** Approved by Wasim (decisions below), built as #394, #395 and #396. Moved here from the gitignored `verify/cleanup-audit/fix-plan.md`; the findings and verdicts files it names stay local.

## Wasim's decisions (2026-11-24, final)
- D1 Roles: Admin or Member only, no note. Remove the "Approver" label everywhere. The Inhouse team stays a support badge, never pickable.
- D2 Hide "Who approves what" and "Run limits" in the **product** Settings (`demo === null`). The demo keeps them. Keep the stored `a:<n>` / `l:*` settings and their server checks.
- Q1 Brand name: add an admin brand-scope "Brand name" setting. The client fills `meta.brand.name` from it (sidebar subtitle, Data and access delete-request text, Library previews). The seed sets it.
- Q2 Usage: count routine runs (turns in chats owned by `SYSTEM_MEMBER_ID`) as `jobsRun`. Fill the Job breakdown by routine. Stop counting them as questions and in the person breakdown. Hide the Tool tab in the product.
- Q3 Hide Language, Text size and Two-step sign-in in the product.
- Q4 Hide Tone and "Signs emails as" in the product (no prompt change).
- Q5 Hide Weekly report, Send alerts to, Approvals waiting and the chat-app switch in the product.
- Q6 Hide "Help and guides" in the product account menu.
- Q7 Hide per-message Delete and Good/Bad answer feedback in the product.
- Q8 Move the "Pause Inhouse agent" row onto the page that keeps Spending cap. It must stay reachable in the product at Act/Run.

"Hide in the product" means a `demo === null` guard (or the existing product-flow helpers in `src/lib/product-flow.ts`). The demo, its specs and its baselines stay unchanged.

## PR-1 Low: comments, copy, docs (no e2e, no product behavior)
- Comments: `server/mcp/tools/stubs/index.ts:1-3,20`, `server/mcp/registry.ts:1-4`, `server/db/members.ts:193`, `server/model/catalog.ts:3,29,52`, `shared/contract/audit.ts:13`, `server/usage/api.ts:44,47` (comment only here; PR-3 changes the code), `shared/contract/settings-table.ts:125`, `src/agent/http/library.ts:7`, `src/agent/http/client.ts:1-2` header. Remove the dead `ACTIVE_RUNS_WIRED` flag (`client.ts:62-66`, `:1411`) and its test pin, if a unit test pins it.
- Copy: `src/screens/settings/read-text.ts:10` "Any public website" -> "No websites" (+ `hosts-field.test.ts:36`). `settings/content.ts:360` "Alex and the team can sign in..." -> "Your Inhouse team can sign in...". "1 members" / "1 people" plurals (findings-b b-13). `src/agent/http/client.ts:1805` "Ask an admin to move to Act." -> "Ask your Inhouse team about moving to Act." (+ `routines.test.ts`).
- Docs: `FEATURE_MAP.md:370,377` (startup entries match the specs: e2e/product/no-demo.spec.ts, e2e/real/skeleton.spec.ts, e2e/real/start-errors.spec.ts), `FEATURE_MAP.md:384` (Covered: e2e/real/sign-out.spec.ts), `docs/architecture.md:36` (demo uses MockAgent, product HttpAgent, contract suite runs both), `docs/architecture.md:49` (Reset demo is demo-only).
- If any copy change breaks an `e2e/` spec, drop that change and report it. Don't edit `e2e/`.

## PR-2 Normal: product UI outside Settings (no e2e, no server)
- `src/shell/TopBar.tsx:66` pass `onExport` only when `demo !== null`.
- `src/components/Composer.tsx:334` From Google Drive, `:343` Screenshot of this page, `:400` Dictate: demo only.
- Tools read time: `src/state/derive.ts:214-226` shows no "Read <time>" / "Today, <time>" when `lastRead.ms === 0` (unrecorded). Also the Today line (`Today.tsx:124-131`). Use plain copy for the unrecorded case, e.g. `Connected` with no time.
- Usage: `src/screens/Usage.tsx` respects `resources.usage` loading/error (no `$NaN`, `-Infinity`). `derive.ts:292-305 usageSummary` uses the real month length, not 30.
- `src/screens/Approvals.tsx:81` guard the amount with `hasAmount(p.cost)`, as `Today.tsx:199` does.
- Loading screen: `src/shell/NotConnected.tsx` / `start-screen.ts:14`. The `loading` state shows a neutral loading state (no "Not connected yet" / "Check back soon"). Keep the selector specs rely on. `e2e/real/start-errors.spec.ts` asserts the heading count is 0, so a neutral state keeps it green.
- Q6: `src/overlays/Menus.tsx:98` Help and guides demo only.
- Q7: `src/screens/Chats.tsx` per-message Delete and Good/Bad answer, demo only.
- Unit tests for the new product-flow decisions where a helper exists (`src/lib/product-flow.ts` + its test).
- `FEATURE_MAP.md`: update each touched entry's Expected / Gaps for the product build.
- Before each change, grep the product-run specs (`e2e/real/`, `e2e/product/`, `e2e/api/`, `e2e/ship/`) for it. If a change would need an `e2e/` edit, don't make it. List it in the PR body under "Moved to PR-3".

## PR-3 High: Settings, server, specs (after PR-2 merges, or rebased on it)
D1, D2, Q1, Q2, Q3, Q4, Q5, Q8, the Role row " · Admin" fix (content.ts:363), the "Approvals and limits" section label in the product (only Spending cap and Pause remain, so name it to fit), deep links `#/settings/team-approvals` / `team-limits` in the product (`App.tsx:168`), and every `e2e/` and unit pin these touch (site lists in findings-a a-9, findings-b b-9/b-10). Plus anything PR-2 moved here. Detailed brief when it starts.

## Every PR
- Branch from `origin/main` in a worktree: `cleanup/low`, `cleanup/product-ui`, `cleanup/settings-server`.
- Light checks only, through the lock: `~/.agents/tools/light-lock.sh npm run typecheck`, `... npm run lint`, `... npm run test:unit` in `app/`. No builds, Playwright or dev servers on this laptop.
- Conventional commits. Each commit ends with a trailer-only paragraph: `Verified: <what you ran>` then `Co-Authored-By: <your model> <noreply@...>`, no blank line between them.
- Never touch `server/prompt/`, `app/src/components/ui/*` (except icon.tsx), migrations, eval results or sample data.
- Push and open the PR against `main` with `gh pr create`. The body lists what changed, the finding ids, the tier, what was verified, and ends with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. Don't merge. Report back with: PR <full URL>, head <SHA>.

## PR-3 detailed brief (High tier)
Branch `cleanup/settings-server` from origin/main. Running in parallel with PR-1 (`cleanup/low`) and PR-2 (`cleanup/product-ui`). Keep `Usage.tsx` edits minimal (only the Tool tab hide) and expect to rebase on PR-2 before merge.
1. D1 Approver removal, everywhere (demo too): `src/screens/settings/content.ts:339`, its `demoted` toast `:343-347`, `:401-402`, `:406`, the `display` prop, `Settings.tsx:312-317` toast, sample-data entries **only if** a label string there says "Approver" (keep sample people/rules otherwise), pinned specs and tests: `e2e/page-details.spec.ts:219-235`, `e2e/edge-cases.spec.ts:101`, `members-page.test.ts:27-38`, `settings-registry.test.ts:74-77`, `FEATURE_MAP.md:287-290`. Show nothing about rules on a member.
2. D2 product hide of "Who approves what" and "Run limits": the Settings menu, and the deep links `#/settings/team-approvals` and `team-limits` (`App.tsx:168` reads the full page list, so a product deep link must land on a valid page). The demo keeps both pages, including at its Act stage.
3. Q8 Pause row ("Pause Inhouse agent", content.ts ~410, need 1) moves onto the page that keeps Spending cap, in both builds, so Act/Run can still pause in the product. Rename the "Approvals and limits" section in the product to fit what's left (e.g. "Spending"). Update `e2e/real/settings-lock.spec.ts:7`, `e2e/ui-round-3.spec.ts` and the demo specs that pin "Pause Inhouse agent" (`settings-agent-data`, `settings-team-pages`, `ship/setup-gaps:120`, `memory-need.test.ts`) only as needed.
4. Q3/Q4/Q5 product hides in Settings: Language, Text size (`content.ts:364`), Two-step sign-in (`:420`), Tone and Signs emails as (`~379`), Weekly report, Send alerts to, Approvals waiting, chat-app switch (`:368`). Demo unchanged.
5. Role row (`content.ts:363`): no leading " · " when the title is null.
6. Q1 Brand name: new brand-scope, admin-editable setting in `shared/contract/settings-table.ts` (pick a key that fits the table's prefixes, e.g. `b:name` if no clash). It's shown on the Brand settings page in both builds (the demo keeps its sample name as the default), seeded in `server/seed/brand.ts`, and filled into `meta.brand.name` by `HttpAgent.build()` from the loaded brand settings (no change to `server/auth/**`). Check the delete-request copy (`content.ts:421`) reads well. No migration is needed if settings are key-value rows. If one is needed, stop and report.
7. Q2 Usage: in `server/usage/store.ts` and `api.ts`, turns in chats owned by `SYSTEM_MEMBER_ID` count as `jobsRun` and fill `breakdown.job` by routine (routine name from the chat or routine row), and are excluded from questions and the person breakdown. Hide the Tool tab in the product (`Usage.tsx`). Update `e2e/api/usage.spec.ts:52,62-63` and add a fixture case with a routine turn. Totals must still agree across breakdowns (`FEATURE_MAP.md:258-259`). Add a unit or property test for the split.
8. Anything PR-2 lists under "Moved to PR-3" gets appended here later.
9. `FEATURE_MAP.md` for every change. The PR body explains every edited or removed e2e assertion (REVIEW.md §5.4).
- PR-1 deferred b-12 ('Alex and the team' -> 'Your Inhouse team') because it shows in committed visual baselines. Do it in PR-3 with baselines.yml.
- From the #395 Opus review (add to #396): e2e/real/start-errors.spec.ts:13,51,64 assert a 'Not connected yet' heading is absent, which no longer exists, so they always pass. Point them at getByRole('status').filter({ hasText: 'Loading…' }) plus the 'Loading Inhouse' sr-only h1 and the Inhouse title, then drop the loading-screen Gaps line #395 adds.
