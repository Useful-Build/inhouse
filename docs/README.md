# Docs index

Where the current truth lives. Start with the root guides; come here for everything else. The code wins when a doc
disagrees with it: fix the doc.

## Root guides

- [AGENTS.md](../AGENTS.md): how agents work here (lanes, branches, merging). [REVIEW.md](../REVIEW.md) and
  [VERIFY.md](../VERIFY.md): review and checks. [DESIGN.md](../DESIGN.md): the design bar.
  [FEATURE_MAP.md](../FEATURE_MAP.md): every feature and its test, an index of the area files in
  [features/](features/).
- [Roadmap issue](https://github.com/Useful-Build/inhouse/issues/1317): themes in order (Now, Next, Later, Done), each one an issue labelled `theme`.
- [Backlog issues](https://github.com/Useful-Build/inhouse/issues?q=is%3Aissue+is%3Aopen+label%3Abacklog): open fixes, bugs and deferred review findings, labelled `backlog` plus an `area:` label. File deferred work as an issue.

## How it's built and run

- [how-we-build.md](how-we-build.md): how agents build this repo, and what went wrong along the way.
- [architecture.md](architecture.md): the code layout, the demo and product builds, the Worker, hub and runner.
- [data-map.md](data-map.md): every store, what it holds and who can see it.
- [adopted-libraries.md](adopted-libraries.md): the base libraries we build on, how they're pinned, and their changelogs.
- [ci.md](ci.md): how CI runs: which job runs what, the sandbox deploy, the test inventory, the deep tier.
- [runbook.md](runbook.md): the demo Worker. [runbook-backend.md](runbook-backend.md): brand operations (pause,
  key rotation, member removal, restore, teardown, hub release, rollback).
  [runbook-tracing.md](runbook-tracing.md): from a report to a turn's trace, span names, trace retention, a brand's
  Langfuse key, dashboards and alerts.
- [onboarding-checklist.md](onboarding-checklist.md): setting up a new brand.
- App level: [app/README.md](../app/README.md) (commands), [app/DESIGN_APP.md](../app/DESIGN_APP.md) (Inhouse
  tokens and components), [app/DESIGN_SYSTEM.md](../app/DESIGN_SYSTEM.md) (the base, never edit),
  [app/connector-kit/](../app/connector-kit/README.md) (building a connector).

## Decisions

[decisions/](decisions/README.md): one record per decision, numbered. A record is never deleted; a later one marks it
superseded.

## Plans

Active (being built, or partly built):

- [2026-12-10 the Speed milestone](plans/2026-12-10-speed/plan.md): approved 2026-12-10, building on `fleet/speed`; stream words, a warm
  container, fewer waits per turn, fast navigation, a benchmark and a CI guard, on one fleet
  ([tracker](plans/2026-12-10-speed/tracker.md)).
- [2026-12-08 tracing and observability](plans/2026-12-08-tracing/plan.md): planned, decided; Cloudflare tracing
  per brand plus Langfuse Cloud US.
- [2026-12-07 open tools, a one-click catalog and the chat fixes](plans/2026-12-07-open-tools-and-chat-fixes.md):
  building (decision [0033](decisions/0033-connected-tools-switch-is-the-approval.md)).
- [2026-12-06 one door, two roles](plans/2026-12-06-one-door-two-roles.md): Release 1 merged (#1038), Release 2
  waits.
- [2026-11-24 master plan](plans/2026-11-24-master-plan.md): Stage 1 done; what's left is in
  the [Roadmap issue](https://github.com/Useful-Build/inhouse/issues/1317).

Finished, kept at their path because code or specs cite them (each has a status line):
[production](plans/2026-11-19-production.md), [P5 connectors](plans/2026-11-19-p5-connectors.md),
[needs-you cards](plans/2026-11-21-needs-you-cards-and-panel.md), [P6a memory and skills](plans/2026-11-22-p6a-memory-skills.md),
[M4 acceptance evidence](m4-acceptance-evidence.md).

History: [history/](history/) holds finished, retired and superseded plans (the backend plan and its phases, the
setup plan, the 2026-11-22 master plan, connect any tool, the UI plans, the 2026-11-24 cleanup audit plan). Read them for why, not for what's current.

## Evals

[app/evals/results/](../app/evals/results/): one write-up per run, never rewritten. Suites and their READMEs live in
[app/evals/](../app/evals/).
