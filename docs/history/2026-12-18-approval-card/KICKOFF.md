# Kickoff: the approval card fleet

Paste this whole file to the agent that runs the fleet. It stands on its own: you need nothing from earlier conversations, and nothing here needs access to any one account beyond GitHub on `Useful-Build/inhouse`.

## The job

Build the approved approval card redesign (the "Sentence card with Ink answers", approved by Wasim on 2026-12-18) as one milestone fleet, and run it end to end as its **one orchestrator**: waves of PRs into the fleet branch, heavy checks once on the fleet, the fleet PR into `main`, its reviews, release and live QA, then a short report.

- **Repo:** `Useful-Build/inhouse`
- **Fleet branch:** `fleet/approval-card` (cut from `main` at f1a0ed820, plus the docs commit that added this file)
- **Milestone:** "Approval card redesign" (https://github.com/Useful-Build/inhouse/milestone/24)
- **Tracking issue:** #2293. It lists every PR (wave, scope, files, the issues it closes, its checks), what's out and why, the Gate ledger and the decisions. Keep it current: tick PRs as they merge and log every call you make there.

## Read first, in this order

1. `AGENTS.md`, then `REVIEW.md` and `VERIFY.md`, **read from `main`** (`git show origin/main:REVIEW.md`), and `DESIGN.md`. They win over this file and over any skill.
2. The spec: `docs/history/2026-12-18-approval-card.md` (on the fleet branch). Everything in it is final; where a board and the spec disagree, the spec wins and the PR says so.
3. The reference in `docs/history/2026-12-18-approval-card/reference/`: open `previews/{stage,waiting,states,approvals,run}-{dark,light}.html` straight from disk in a browser (offline, no server; only the Geist font is remote). `boards/ApprovalFinal.dc.html` is the whole component; `source/` has it in parts (`card.css` holds every number and timing, `data.js` is `ask-card.ts` ported, `logic.js` the press flow).
4. The area docs: `docs/features/approvals.md` and `docs/features/chats.md`.
5. Tracking issue #2293, then the code it names (`app/src/screens/chat/ask-card.ts` and `AskCard.tsx` first). The spec was written against f1a0ed820: if `ask-card.ts`, `AskCard.tsx` or `card-fold.ts` moved since, re-read them before building.

## How to run it

- If you have the `fleet` skill, use it: it's the playbook (start message, waves, reviews, release, QA, close-out, trial numbers). If you don't, follow `AGENTS.md` §5 (§5.8 for milestones) and `REVIEW.md` §4 and §7, which say the same in repo terms.
- **Start message.** Before the first build, send Wasim one short message and wait for his yes: the scope (the 8 PRs and the issues in the tracking issue), a standing OK window and what it covers, the release, and the decisions listed in the tracking issue. Don't ask him which models or seats to use. Inside the window, decide as product owner and log each call in the tracking issue.
- **Waves.** Build in the tracking issue's waves; no two PRs in a wave touch the same file. Each PR: its own worktree off `fleet/approval-card`, a PR into `fleet/approval-card`, conventional commits, every non-merge commit ending with a `Verified: <what you ran>` trailer. Merge into the fleet with a merge commit pinned to the head (`--match-head-commit`). Before each wave, merge `main` into the fleet if `main` moved.
- **Per PR:** light checks pass locally, CI (`ci`, `pr-gates`, `gate`) is green, the area's `docs/features/` file is updated in the same PR, and one fresh-context review by another model (`AGENTS.md` §5.8) with no open Critical or High. Lane 3 PRs (`*.property.test.ts`, `app/e2e/` specs) follow `REVIEW.md` §2 and §4.
- **Clean before review** (`AGENTS.md` §5.3): no handoff notes, scratch files, screenshots or logs in a commit. Scratch lives in gitignored `verify/<branch>/`.
- **A finding you don't fix** becomes a `backlog` issue, linked from the tracking issue.

## The laptop rule

On Wasim's laptop (a 16 GB Mac) run only the light checks, through the lock: `~/.agents/tools/light-lock.sh npm run typecheck`, `npm run lint` and `npm run test:unit` in `app/`. Builds, bundle guards, E2E, a11y, visual baselines and screenshots run in GitHub CI, never locally; read results from the CI logs and artifacts. `npm run dev` only when Wasim asks to see it, through `~/.agents/tools/heavy-lock.sh`. A cloud or CI runner may run everything and skips the locks.

## The bar

- **Pixel identical to the reference boards**, in dark and light, at 1440 px (and nothing clipped at 1100 px). Put each preview beside the PR's Workers Preview and compare state by state. Take every size, spacing, timing and word from `reference/source/card.css` and the spec, never by eye.
- **Tokens per spec §8.** No hex, `rgb()` or arbitrary values in `.tsx` (`DESIGN.md` §4; lint enforces it). The new tokens are app tokens (`--app-*` in `src/index.css`, both themes, mapped in `@theme inline`, registered in `src/lib/merge-config.ts`); `ui-base.css` and `components/ui/` are base-owned and never edited. A size with no scale step becomes an `--app-*` token too.
- **No new server words.** Every kicker, outcome, label, count and refusal stays what `ask-card.ts` produces today; only the client words in spec §5 are new, each with a unit test.
- **Keep every selector tests use today** (spec §11); rename only the ones §11 names.
- **Done means spec §12, every box.** Paste the §12 checklist into the fleet PR's body and tick it with evidence (test names, CI run links, reel paths).

## Heavy checks, the fleet PR and reviews

- Visual baselines change (chat, Approvals, run report): dispatch `gh workflow run baselines --ref fleet/approval-card` as soon as the last UI PR merges, beside the heavy run; look at every PNG before committing. Check motion frame by frame with `gh workflow run motion --ref fleet/approval-card`.
- Open the fleet PR into `main` as soon as the last wave merges, ready for review (a draft runs only the fast set). Then start both reviews at once (`REVIEW.md` §4): the fleet review (a fresh-context Fable 5.2 high; if Fable can't be filled or Wasim has paused it, a separate Opus 5.5 high run) and the milestone review (a fresh-context Opus 5.5 high: every issue solved, the look matches the boards, nothing half-done). The PR is armed only after both approve, Wasim's yes is recorded (`wasim-approved` label, then the `wasim-approved: <sha>` comment, `REVIEW.md` §3) and CI is green on that exact head. Never `--admin`, never a direct push to `main`.

## Live QA before merge

Live QA runs in a fresh context (never the builder) with the `live-qa` skill, per `VERIFY.md` §5:

- **Before the fleet PR is armed:** on the fleet PR's Workers Preview (the demo build), film an approval in a chat (Allow once, then No on another card), the Approvals page (both sections, Open), a routine run report (Drafted approvals rows and a full card), and the waiting, done, failed, needs-a-check and denied states, at 1440 and 1100 px, light and dark. Fix the saved flows under `qa/preview/` that the new card breaks.
- **After the house release:** the house `chat` and `release` flows, with an approval card going out at once and this release's visible change (the new card).
- Proof in the PR: `Live QA: PASS - <what was verified>` and the reel's local path. Reels stay local in gitignored `verify/<branch>/qa/`; write `house`, never its address. `live-qa` needs Aside on Wasim's Mac: if you aren't on that Mac, hand the QA step to a session there (or to Wasim) and don't merge without it.

## What needs Wasim's OK

Build Lane 4 items, note them, and bring them to him in one batch; a blocker goes to him at once, on its own (`REVIEW.md` §3).

- The fleet PR into `main` (its content, recorded as `wasim-approved`).
- Any Lane 4 item (`REVIEW.md` §3): a deleted or renamed test (a line in `app/test-removals.txt`), a raised bundle budget, any edit to an existing check script, workflow, lint or `tsconfig` config, a `package.json` `scripts` entry, or any dependency change (none is expected: motion is CSS).
- The house release (a deploy to house). Production deploys only through `deploy.yml`, never from a laptop.
- Paid evals and any spend. None are expected: no prompt or server words change. Anything that costs money waits for his yes on the cap.

## The stuck rule

If a check or bug fails twice (for CI, one fix push or re-run is one round per check), escalate once to Fable 5.2 (high), or Gemini 4 Carbon if Fable is unavailable. If it still fails, stop and send Wasim a short plain report: what failed, what you tried, why it's stuck, the user impact. CI environment config is Lane 4.

## Close out and report back

- Close every issue the fleet fixed, with its PR as evidence ("Closes #N" in a PR into a fleet branch never closes it), move leftovers off the milestone, close the milestone, and tick a Done line for this milestone in the Roadmap issue #1317 (`AGENTS.md` §5.2).
- Remove your worktrees and local branches once their PRs are merged.
- **Report to Wasim, short, as done, blocked and dropped:** the fleet PR and its merge SHA, the deploy and the release, the live QA verdict with reel paths, the issues closed and filed, anything skipped and why, and the fleet numbers (start and merge times in UTC, PRs merged, agents started by kind and model, review findings that were real, CI re-runs lost to flakes). Post the numbers on #2293 too.
