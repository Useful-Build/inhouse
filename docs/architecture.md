# Architecture

Inhouse is a single-page app, served by one Cloudflare Worker: a demo build on invented sample data and a product build
backed by the product Worker. This page covers how the app is
put together and how a change travels from a PR to production. Why each piece is the way it is lives in the
[decision records](decisions/README.md). How to run and test it is in [app/README.md](../app/README.md).

## The app

A React 19 and TypeScript single-page app, built with Vite, styled with Tailwind v4 and shadcn/ui components on Radix.
Routes are hashes (`#/today`, `#/chats/<id>`, `#/settings/<tab>`), so every deep link is the same `index.html` and the
server never needs to know the routes.

```
app/src/agent/    AgentClient interface, the mock agent, its clock and the invented sample data
app/src/state/    selectors (derive.ts) and the UI store (zustand)
app/src/screens/  one file per page
app/src/shell/    sidebar, top bar, toasts, demo switcher
app/src/ui/       the app's components on top of the base's (app/src/components/ui/)
app/worker/       the demo build's Worker
app/server/       the product Worker (auth, D1, API handlers, Durable Objects, migrations, prompts)
app/shared/       zod schemas and types the client and server share
app/hub/          the connector hub, its own package
app/runner/       the container runner, its own package
```

### One seam: AgentClient

Every screen reads and writes through one interface, `AgentClient` in `app/src/agent/types.ts`.
`app/src/agent/index.ts` is the one place that picks the implementation: it imports `@client`, which Vite resolves by
build mode (`vite.config.ts`) to `client.demo.ts` (`MockAgent`) or `client.product.ts` (`HttpAgent`). No screen, store
or selector reads the sample data directly.

The contract is shaped like a real agent:

- Writes are async. They apply at once, resolve when saved, and on failure take the change back, reject with a typed
  `AgentError` and send a notice.
- Reads React uses are synchronous snapshots (`getSnapshot`, `read`, `listFiles`). The Library's files are read only while its page shows (`showLibrary`), an earlier month's spending when the Usage page picks it (`loadUsageMonth`); every other list is read at the start and on its live notice.
- A question streams `RunEvent`s: `run.started`, `step`, `part`, `approval.requested`, `run.finished` and so on. A
  running answer takes messages (`send` with a priority), `interrupt` and `stop`.

The demo uses the deterministic `MockAgent`. Answers come from a script in `sample-data/`, timed against one
demo clock ([0005](decisions/0005-us-formats-one-demo-clock.md)). The product uses `HttpAgent` to talk to the Worker
through the same `AgentClient` interface. The shared contract suite (`app/src/agent/contract/`) runs against both
clients.

### State and persistence

- **Domain state** (chats, approvals, routines, files, settings) belongs to the agent client. The mock keeps it in
  local storage, so the demo survives a reload ([0007](decisions/0007-phase-1-memory-in-local-storage.md)).
- **UI state** (the open chat, runs by chat, queued messages, drafts, toasts) is a small zustand store,
  `app/src/state/store.ts`. A chat that's left mid-answer keeps answering
  ([0009](decisions/0009-leaving-a-chat-finishes-the-answer.md)).
- **Derived views** (a tool's state, counts, the chat list) come from selectors in `app/src/state/derive.ts`, so every
  screen shows the same fact.
- In the demo build, open `?demo` to use Reset demo. It clears the demo state and restores the starting state.

## The demo Worker

The demo build runs on one Worker, `inhouse-app` (`app/wrangler.jsonc`), with static assets. Cloudflare serves the built files before the
Worker runs. A path no file has goes to the Worker (`not_found_handling: none`), which answers the app's page, or a 404
that is never cached under `/assets/` and `/fonts/`. Headers come from `app/public/_headers`.

`/api/*` is the exception: it goes to the Worker first (`run_worker_first`). Its one route is `/api/client-error`,
which takes error reports from the browser, rate-limits and scrubs them and logs them to Workers Logs with the release
SHA ([0020](decisions/0020-client-errors-into-workers-logs.md)). Any other `/api/*` path gets a 404 with the same
security headers as the pages.

## CI and the gates

Two rulesets, kept as JSON in `.github/rulesets/`, guard `main` and `fleet/**`
([0013](decisions/0013-rulesets-as-committed-json.md)), with no bypass. `main` requires a PR and three checks, `ci`, `pr-gates` and `gate`, and merges through a merge queue that tests each PR on top of `main` and the PRs ahead of it ([0028](decisions/0028-merge-lanes-and-merge-queue.md)); `fleet/**` requires `ci` and `pr-gates`:

- **`ci`** (`.github/workflows/ci.yml`): type check and lint (oxlint plus the design token rules), four `unit` jobs
  (Vitest and fast-check property tests), eight `e2e` jobs that build the app and run every default Playwright project
  but visual (desktop, phone-smoke, accessibility; `e2e (3/8)` also the product builds and the `product` project; the
  phone projects are frozen, see decision 0031) and a `visual` job for the screenshot baselines, in a
  digest-pinned Playwright image so screenshots render the same every run, the two `test-build` legs, the `hub`,
  `runner`, `ignore-scripts` and `inventory` jobs. A docs-only PR skips the suites, and a final job named `ci` passes
  only if every job that event runs did. A draft PR runs only the fast set, and a ready PR into `fleet/**` everything
  but `visual` (`VERIFY.md` §4); the full suite runs on a ready PR into `main`, in the merge queue and on each push to
  `fleet/**` (until a ready PR into `main` covers the pushed commit), where changed screenshots warn and leave a
  baseline patch instead of failing.
- **`pr-gates`**: every commit carries a `Verified:` trailer saying how it was checked, and a change to an existing
  check (a spec, a baseline, a property test, a lint script, a workflow) is flagged so the PR has to explain it.
- **`gate`** (`.github/workflows/gate.yml`, run from `main`'s code): reports the PR's merge lane, fails a Lane 4
  item until Wasim's yes is recorded, and fails ledger items until both reviewers confirm them (`REVIEW.md`).

The visual suite compares Linux baselines in light and dark, desktop and phone; the phone half is frozen (decision
0031). A change meant to show commits new baselines, so the image diff is part of the PR.

## Previews

When `app-build` has built a same-repo PR, `preview.yml` deploys that build as a Cloudflare Workers Preview named
`pr-<n>` ([0011](decisions/0011-workers-previews-from-trusted-workflow.md)). It runs on `workflow_run`, so its code is
always `main`'s. The build is treated as untrusted: only plain files under `dist/` pass, and the generated wrangler
config must match `main`'s field by field before the token is used. One PR comment carries a URL that follows the PR, a
deployment URL fixed to one commit and the head SHA. Previews are public and send `noindex`
([0012](decisions/0012-public-preview-urls.md)). `preview-cleanup.yml` deletes the previews of closed PRs daily.

## The ship recording

`ship.yml` is run by hand on a milestone's last PR, while it's still open. It reads the fixed deployment URL from the preview comment, runs the
project's ship specs (`app/e2e/ship/<topic>.spec.ts`) against it with video on and slowed down, on desktop (`ship-phone` is frozen, decision 0031),
and stitches one `reel.mp4` with a title card per scenario carrying the SHA. The PR's code runs only in the recording
job, with read access and no secrets. The owner watches the reel as the milestone review; for an all-at-once `fleet/<topic>` PR his yes on its
content is the merge approval ([0016](decisions/0016-ship-recording-and-exact-sha-approval.md),
[0028](decisions/0028-merge-lanes-and-merge-queue.md)).

## Deploys

Every merge into `main` deploys ([0019](decisions/0019-deploy-on-merge-with-rollback.md)):

1. A merge into `main` starts `deploy.yml`. A build job with no secrets uploads the exact build.
2. A trusted job in environment `production` uploads it as a new Worker version tagged with the SHA, smokes that
   version's URL, promotes it to 100%, then smokes the live hostname.
3. It tags a GitHub release `vYYYY.MM.DD.N`.
4. Rollback promotes an earlier version by id, in the same concurrency group as deploys. Steps are in the
   [runbook](runbook.md).

An hourly check (`monitor.yml`) watches production and opens an issue assigned to the owner on failure
([0021](decisions/0021-monitoring-and-runbook.md)). The Cloudflare token lives only in GitHub environments that
`main`'s workflows can use ([0015](decisions/0015-one-cloudflare-token-in-environments.md)).

## From PR to production

```mermaid
flowchart TD
  W[Feature PR into main] --> CI{ci, pr-gates and gate}
  CI -- fail --> W
  CI -- pass --> PV[Workers Preview and PR comment]
  PV --> RV[Review by lane: REVIEW.md]
  RV -- findings, at most 3 rounds --> W
  RV -- clean --> L4{Lane 4 item?}
  L4 -- yes --> OK[Wasim's yes: label and approved-head line]
  L4 -- no --> AM[Auto-merge armed on the exact head]
  OK --> AM
  AM --> MQ[Merge queue: full ci on main plus the PRs ahead]
  MQ -- fail --> W
  MQ -- pass --> SQ[Squash merge]
  SQ --> DP[deploy.yml: upload, smoke, promote, smoke]
  DP --> PR[Production and a GitHub release]
```

Small changes skip the integration branch and go straight into `main` through the same checks. How the agents work
inside this flow is in [how-we-build.md](how-we-build.md).

## Product Worker and connector hub

The product build (`app/server/`, entry `server/index.ts`) replaces `MockAgent` with `HttpAgent` (`app/src/agent/http/`) and runs behind a Cloudflare Worker with D1, R2, Durable Objects (`BrandAgent` and `Runner`, `server/do/`), a container runner (`app/runner/`) and an isolated connector hub (`app/hub/`).

- **Request pipeline:** every `/api/*` request passes through Cloudflare Access JWT authentication (`server/auth/`), the `Origin` check, route dispatch (`server/routes.ts`), its row in `server/access-matrix.ts` (`checkAccess`), and the handler. Each brand has one host and one Access application, and a person is a Member or an Admin (decision [0032](decisions/0032-one-door-two-roles.md)). Every answer carries the security headers (`shared/security-headers.ts`, synced from `app/public/_headers`). Number new routes with plain integers (`/* N */`) so `e2e/api/kit.ts` parses them. The route list and each route's access class live only in those two files.
- **Configs and builds:** `app/wrangler.product.jsonc` is a secret-free template (filled by the private ops repo at release). `app/wrangler.test.jsonc` is the local and sandbox test build (`npm run build:product-test`, never deployed); `scripts/check-product-config.mjs` exits `0` for a deployable config, `1` for refused configs (CI requires `1` on `wrangler.test.jsonc`), and `2` on usage or a crash. `app/wrangler.eval.jsonc` (`npm run build:product-eval`) compiles the eval trace (`@eval-trace`) with real models through the gateway (no scripted model) and deploys only to the sandbox.
- **Compile-time seams:** import the test issuer only as `@test-issuer` (resolves to `server/auth/issuer-off.ts` outside `product-test` and `product-eval`), the eval trace only as `@eval-trace` (`server/eval-trace/off.ts` outside `product-eval`), and the test build's controls only as `@test-controls` (`server/ops/test-controls-off.ts` outside `product-test`). `scripts/check-product-build.mjs` proves their modules and canaries are absent from the deployable bundle.
- **Migrations and storage registry:** `app/server/migrations/` is forward-only (never rename or drop a column in the release that stops using it). Register every D1 table, Durable Object store and R2 prefix in `app/ops/tables/`; [data-map.md](data-map.md) lists them with their privacy and retention rules.
- **Connector hub (`app/hub/`):** a standalone package (`app/wrangler.hub.jsonc` template, `app/wrangler.hub.test.jsonc` test config) with no public route (`check-hub-config.mjs` rejects public routes and secrets in `vars`; `check-hub-build.mjs` scans bundles). The product Worker reaches it only through service bindings: `HUB` (`ReadGateway`), `HUB_CONNECT` (`ConnectGateway`), `HUB_DELIVERY` (`DeliveryGateway`) and `HUB_WRITE` (`WriteGateway`, for the outbox dispatcher only). Sign-in and OAuth connect live in `app/hub/signin/` and `app/hub/oauth/`, Slack delivery in `app/hub/connectors/slack/`, any MCP server and code mode in `app/hub/connectors/mcp/` and `app/hub/codemode/`, and the Shopify pack under `app/hub/packs/` (below). In the test build the product Worker and the hub run together under one `wrangler dev`, on recorded Shopify fixtures (`app/test/upstreams/shopify/`, no npm imports allowed because CI installs only `app/hub/node_modules`) plus fake OAuth, MCP and Slack upstreams.
- **Prompt:** `BrandAgent` builds each turn's system prompt in `server/prompt/connected.ts` (`SYSTEM_PROMPT_VERSION` in `server/prompt/system.ts`) and falls back to `SYSTEM_PROMPT_V2` when the connected accounts can't be read.
- **Routines** run as the shared `m_system` service member (`server/routines/tick.ts`) and end through `routine-end` (`server/routines/end.ts`).
- **Sandbox deploys:** container-backed features (chats, routines, evals) can't run Bash locally, so per-PR test-build deploys (`inhouse-sbx-pr<N>`, names guarded by `scripts/sandbox/names.mjs`) run in the separate sandbox Cloudflare account through this repo's `sandbox-test-deploy.yml` and are exercised with `E2E_TEST_BUILD_REMOTE=1` (`VERIFY.md` §3). Brand releases run only from the private ops repo.

## Packs (Stage 1 M7)

A pack is a sector's code (today `ecommerce-shopify`) kept out of the core. It is **three sibling folders with one id**, one per runtime, so every tsconfig, test project, build scan and review lane that already walks those roots covers it with no config change:

- `app/shared/packs/<id>/`: data only (operation keys, `order`, titles, tool label, limits). Imports types only, so the browser, the product Worker and the hub can all bundle it.
- `app/server/packs/<id>/`: operations (`operations/`), webhook handlers and store (`privacy/`), routines (`routines/`).
- `app/hub/packs/<id>/`: connector tools, write handlers (`write/`), sign-in provider (`signin/`), scope checks (`scope/`), code-mode measures (`measure/`).

**Registries.** The files directly inside the three `packs/` folders are the only way the core reaches a pack: `shared/packs/installed.ts` (the one source of `WRITE_OPERATIONS` and `WriteOperationKey`), `server/packs/{operations,routines,webhooks,stores,signals}.ts` and `hub/packs/{installed,writes,do-exports}.ts`. One registry per seam, never one manifest per pack, so the module graph is today's graph plus one hop and no load-order cycle appears. A registry imports pack files, plus the core builders it feeds (`hub/packs/writes.ts` imports `outbox-entry/pack-writes` at run time); a pack never imports a registry; core never imports a file inside a pack. The oxlint `no-restricted-imports` rule enforces the last two (core into a pack, a pack into a registry); "a registry imports pack files" is by convention and review (`scripts/import-boundary.test.mjs` plants each case). Tables built from a registry check themselves at load and throw on a key with no entry, an entry with no key, a duplicate, or a key outside the pack's own connector prefix (`operationsOf`, `operationTableOf`, `routineTablesOf`, `writeHandlerTableOf`, `writeSideTableOf`, `readProviderOf`). The `seam.test.ts` files beside the registries drive these builders with an inline toy pack that is never installed.

**What stays in the core on purpose** (each is a trust register or a saved name that two reviewers should see; a second pack adds a line to each):

- Accounts and the store pin: the two account connectors (a second pack with its own account extends the core connector list, `OperationConnector` and the account lists, N84), the pinned shop in SQL (`connector_accounts.shop`) and in the hub's wire contract. Inhouse's own write, `purchase_order.create` (connector `inhouse`), has no account, no limits row and no hub entry: `HUB_OPERATIONS` is every write but it.
- Trust registers: route and access-matrix rows, the taint exemptions, the reserved connection slugs. Each defaults closed.
- Code mode's host (Shopify's account) and the prompt's two checks for it, the fallback apps line, and Today's words.
- Durable Object bindings, secrets and migrations, and the catalog cards.
- Saved names never change in M7: `shopify:store`, `slack:workspace`, the eight operation keys, `ShopifyWriteSignIn` and `SHOPIFY_WRITE_SIGNIN`, `privacy_requests`, `morning-check` and `morning_check`, the `shopify-privacy` notice source, routes 91 to 94 and their access rows, D1 table `privacy_requests` and columns `connector_accounts.shop` and `.currency`, `SHOPIFY_*` env and secret names, the DO migration tag, and the fake hosts `example-fixture.myshopify.com` and `example-write.myshopify.com`.
