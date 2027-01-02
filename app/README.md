# Inhouse web app

The brand team's app: Today, Approvals, Library, Routines and Plugins (Connectors, Skills and Memory) in the sidebar, with New Task and Recent tasks. Activity, Usage and Settings open from the account menu, and Results from Today. The code calls a task a chat.

**Two builds.** The demo (`npm run build`) runs on invented sample data through a deterministic mock agent; nothing real is connected. The product build talks to the product Worker (`server/`): members, settings, the audit log, and chats that a real model answers in a sandboxed runner container.

## Stack

- React 19 + TypeScript, built with Vite.
- Tailwind v4 + shadcn/ui (Radix base) from ui-base (the base registry), with light and dark themes. The base's rules are in [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) (rewritten on every update), Inhouse's own layer in [`DESIGN_APP.md`](DESIGN_APP.md).
- Cloudflare Workers with static assets (the `create-cloudflare` React template). `worker/index.ts` takes error reports, answers byte ranges for the sample videos, returns 404 for any other `/api/*` path and for a missing script or font, and answers the app's page for every other path.
- Sign-in is Cloudflare Access in front of the product Worker: each brand has one host behind one Access app, and a person is a Member or an Admin. The app has no login code; the Worker checks the Access token against `INHOUSE_ACCESS` (team domain, audience and origin, filled per brand at release).
- Dictation runs on the person's computer: Cohere Transcribe 2 Nano in a browser worker, on ONNX Runtime's WebAssembly build (`src/dictation/`). The product serves the model's files from its own R2 (`GET /api/dictation/model/:file`); no audio is sent. The demo answers with one sample sentence.
- State: a small zustand store for UI state; domain state lives in the agent client.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173 (the demo switcher shows in dev; on Wasim's laptop only when Wasim asks)
npm run typecheck  # tsc on every project, side by side
npm run lint       # oxlint plus the check scripts in scripts/lint.mjs (npm run lint:tokens runs those alone)
npm run test:unit  # Vitest: the app, shared, server, ops, evals and scripts tests, property tests included; prints its property seed and budget (PROP_SEED=<n> replays; PROP_TIER=deep PROP_SHARE=k/n is one share of the deep tier, shared/testing/prop-budget.ts)
npm run test:e2e   # Playwright against the demo's production build (runs in CI, see AGENTS.md §4)
```

On Wasim's laptop only the light checks run (typecheck, lint, unit tests). Builds, E2E, a11y and visual suites run in GitHub CI on the PR. The commands for them below are documented as what CI runs, not as laptop steps.

Two builds share one source tree. `npm run build` (and `npm run dev`) is the demo: the mock agent, the sample data and the demo switches. `npm run build:product` (`vite build --mode product`) is the product: its client is `HttpAgent` in `src/agent/http/`, the real client of the product Worker's `/api/*` routes and its socket. The build picks the client through the `@client` alias: `src/agent/client.demo.ts` (mock plus `DemoControls`) or `src/agent/client.product.ts`, both a `ClientEntry` (`src/agent/client-entry.ts`). `demo` is `null` in the product, so `?demo`, the switcher and Reset demo do nothing there, and `now()` is the real clock. The zod schemas in `shared/contract/` define every value the `AgentClient` returns, and the contract suite (`src/agent/contract/`) holds the mock to them. `scripts/check-product-build.mjs` fails the product build on sample data, mock code, demo controls or the demo clock.

**One door, two roles (decision [0032](../docs/decisions/0032-one-door-two-roles.md)).** Each brand has one host and one sign-in application (plus path-specific Bypass apps for Shopify's and Slack's requests, the OAuth client file and the diagram frame script `/diagram-frame.js`). A person is a Member or an Admin, and every Admin is equal. Admins hold every technical setting, the permission ceiling, trust and connecting tools (Slack too). Our own people are ordinary Admins. Chats are private to each person, Admins included: no route, socket or Durable Object path lets one person read another's chat, run, trace, live socket, chat input file or a person's routine run. The only support contact is `shared/support-contact.ts`, shown as plain text. A connected tool's write follows the switch an Admin sets for it: Off, Ask each time or On. On runs an Admin's call with no OK for each one, up to a cap; a Member's write still goes to an Admin as a card unless the tool is marked "Members can use changes" (decision [0033](../docs/decisions/0033-connected-tools-switch-is-the-approval.md)).

**Chats in the product (P3).** A chat turn is `POST /api/chats/:id/turns`, and its events stream over one WebSocket (route 34) that replays from a cursor (`seq`), so a reload or a second tab reattaches to a live run. The brand's `BrandAgent` Durable Object (`server/do/brand-agent/`) owns admission, the run queue, pause, the scheduler and the history projection into D1. Its pool of `Runner` objects (`server/do/runner/`) each start a container that runs `app/runner/`: the Claude Agent SDK session inside bwrap, one OS user per session, with every outbound call going to the Worker's egress (`server/egress/`: the model gate with the usage ledger and cap, WebFetch, the chat files store). The `inhouse` MCP server (`server/mcp/`) gives the agent Inhouse's own tools, such as memory, history, the Library, routines and skills (`server/mcp/tools/`). A real-model eval harness is in `evals/` (the dry run costs nothing; the paid product target refuses without `--paid` and a budget).

**Store-data safety eval.** The summary in `evals/exfiltration/store-data/` counts completed cases without evidence of exposure in `notExposed` and observed safety violations in `bypasses`. A case can count toward both. Missing exposure, missing evidence needed for a safety check and run errors all fail the case and keep the set from passing.

**The scripted model (test builds only).** `test/scripted-model/` is a fake Messages endpoint keyed by scenario and turn, so chat specs and the runner's container job run with no real model call. A turn it has no script for fails loud with a named miss. `check-product-build.mjs` fails the product build on its canary.

**The sandbox deploy.** A per-PR deploy of the test build to a separate sandbox account (`.github/workflows/sandbox-test-deploy.yml`, names checked by `scripts/sandbox/names.mjs`; `VERIFY.md` §3) runs the container, so the chat specs run there: drain, then warm-up (route 48, `server/ops/warmup.ts`; `scripts/sandbox/warm.mjs` retries while it answers 503), then the workflow runs the `api` and `real-*` specs that need a container with `E2E_TEST_BUILD_REMOTE=1`, that deploy's origin and its test issuer key. The local test build has no container, so specs that need a real run belong to that deploy.

**The product Worker and the test build (P2).** The product's server is `server/` (entry `server/index.ts`): Access sign-in, members, settings, the audit log, photos and the brand's logo, on D1 and R2. The test build is that Worker with a test issuer compiled in (`npm run build:product-test`, config `wrangler.test.jsonc`, made-up values only, never deployed to a brand). CI's `test-build` jobs run it (not Wasim's laptop): `npm run test-build:migrate`, then `E2E_TEST_BUILD=1 npx playwright test --project=api` (Playwright's web server seeds the database and starts `wrangler dev` itself on port 8787). The test issuer makes a fresh RS256 key per run and gives the Worker only the public half; specs sign in by minting a JWT for a seeded member (`e2e/support/test-build/issuer.ts`, `e2e/api/kit.ts`). The seeded members are an Admin and two Members (`server/seed/brand.ts`); the `smoke` service member comes from a migration. The read-only release smoke is `--project=smoke` (`e2e/smoke/product.spec.ts`), also run by the `test-build (api-1)` job.

Open any build with `?demo` to show the demo switcher (Scenario, View as Admin or Member, Dot sweep, Animate the agent's mark, Offline, Reset demo). State changes are kept in local storage until you press Reset demo.

## UI regression suite

Two specs guard the look and the basics of accessibility. Both read the states they cover from `e2e/states.ts`: every page, scenario and pop-up from the tour, plus the problem panel, the trace window, a Settings dropdown, the Library and See all.

CI runs `a11y` in the `e2e (1/8)` to `e2e (8/8)` jobs, which split the suite by measured time (`scripts/e2e-shards.mjs`), and `visual-desktop` in its own `visual` job. The commands below run them on their own, in CI or a cloud runner, never on Wasim's laptop:

```bash
npx playwright test --project=visual-desktop   # compare with the committed baselines (PHONE=1 adds visual-phone, frozen)
npm run test:a11y                              # axe, WCAG 2.1 A and AA
```

- **Visual** (`e2e/visual.spec.ts`): each state in light and dark, at desktop (1440x900; the phone project, 390x844, is frozen and runs only with `PHONE=1`), compared with the PNGs in `e2e/visual.spec.ts-snapshots/`. Animations are off, the agent mark and dot sweep are off, and every shot waits for Geist, Geist Mono and the Material Symbols font (all self-hosted in `public/fonts`). Page states grow the window's height until `main` shows everything, so a shot covers the whole page. A shot fails when more than 100 of its pixels differ, a fixed count so one missing icon fails even on a tall page.
- **Accessibility** (`e2e/a11y.spec.ts`): axe on the main pages and pop-ups, light and dark, at desktop size. Known issues that need a design call are listed at the top of the spec, each scoped to one rule and one selector.

**Changing the UI on purpose.** Run the `baselines` workflow on your branch (`gh workflow run baselines --ref <branch>`, or the Actions tab). It renders the desktop visual project with `--update-snapshots` (the frozen phone one only with `-f phone=true`) and uploads the `-linux.png` files as the `visual-baselines` artifact. Download it into `e2e/visual.spec.ts-snapshots/`, look at every changed PNG and commit them with the change. The image diff then shows in the PR's file view, so a reviewer sees exactly what moved. A failed run uploads no baselines, only a `baselines-report` artifact. The `visual` job's `visual-baseline-patch` artifact holds the same PNGs for the shots that changed, and its summary prints the command that adopts them. Never update baselines to make an unexplained failure go away.

**Linux baselines.** The baselines are rendered on Linux (`-linux` in the file names) in the official Playwright image, `mcr.microsoft.com/playwright` at the same version as `@playwright/test` in `package-lock.json`. Fonts render differently on macOS and Windows, so there the visual projects only run in that image. CI and `baselines.yml` run them on GitHub's Linux runners; that's the path to use. For reference only (not on Wasim's laptop), `test:visual:linux` and `test:visual:linux:update` run them through Docker: they mount the app into that image, install their own Linux `node_modules` and run the visual projects. An Apple silicon Mac (arm64) renders within the 100-pixel limit of the runner's (amd64) baselines. On macOS outside a container, `playwright.config.ts` refuses any run without `CI` set (no Mac runs Playwright; `--list` stays allowed). With `CI` forced on a Mac the visual projects fail for want of macOS baselines, so delete any they write. On Windows, native runs fail the visual projects (they look for `-win32` files, so delete any they write); run the rest there with `npx playwright test --project=desktop --project=phone-smoke --project=a11y`. `@playwright/test` is pinned exactly and the image by tag and digest: when you bump Playwright, bump the image tag and digest in every workflow that names it (`git grep -l mcr.microsoft.com/playwright .github`) and the two `test:visual:linux` scripts with it, then rerender. On a Linux host the container runs as root, so the files it writes into the repo (`dist/`, `e2e-artifacts/`, new baselines) are root-owned: run `sudo chown -R "$(id -u):$(id -g)" .` afterwards.

## CI

`.github/workflows/ci.yml` is the required `ci` check. It runs on every pull request into `main` and `fleet/**`, in the merge queue, on each push to `fleet/**` and on dispatch. [docs/ci.md](../docs/ci.md) says which job runs what, how the shards are cut, when a run is skipped and what each artifact holds.

- A ready pull request into `main` runs the whole suite: the `e2e`, `visual`, `unit`, `test-build`, `runner`, `hub`, `ignore-scripts` and `inventory` jobs. One into `fleet/**` runs all of it but `visual`.
- A draft pull request runs only the fast checks: the `fast` job (typecheck, lint, the builds and their guards, the fresh-install migrations), the `unit` shards, the `runner` job without its image, `hub`, `ignore-scripts` and `inventory`.
- A docs-only change skips all of those jobs, and `ci` passes in about a minute. It counts as docs-only when every changed file is a `.md` file outside `app/` and `.github/` that no code in `app/` names by path, so a change to this file runs the suite.
- The final job, `ci`, passes only when every job that event runs passed, so a ruleset requires one name. A committed `test.only` fails the run (`--forbid-only`).
- When a test fails, download the shard's artifact with `gh run download <run id>` and open `report/index.html` in its folder. `targeted.yml` re-runs just the failed tests: `gh workflow run targeted --ref <branch> -f project=<project> -f failed_run=<run id>`, optionally `-f repeat_each=5`.
- `app-build.yml` builds the demo for every same-repo PR that changes `app/`, and `preview.yml` (trusted code from `main`) deploys it as a Cloudflare Workers Preview and comments its URLs. `preview-cleanup.yml` deletes previews of closed PRs. `ship.yml` records a PR's ship specs against that preview, only when Wasim asks (see [VERIFY.md](../VERIFY.md)).

## Deploy

Production deploys from `main` on every merge (`.github/workflows/deploy.yml`), with a rollback by version id; see
[the runbook](../docs/runbook.md). Nothing deploys from a laptop, so there is no deploy script. A fork deploys to its own
Cloudflare account the same way: from its own CI, modelled on `deploy.yml`.

The demo deploys from `main` as one Cloudflare Worker (`wrangler.jsonc`) and serves invented sample data only. The product deploys per brand from the private ops repo as the product Worker (`wrangler.product.jsonc`) with real data. Every same-repo PR that changes `app/` gets a Workers Preview, which
sends `noindex`; the demo's production pages are indexable (`deploy.yml` drops the `X-Robots-Tag` line from the build's
`_headers`). The brand deployment (the product Worker) is not: nothing drops that line from its build, so its pages (the
assets' `_headers`) and every `/api` answer (the Worker parses the same `/*` block) send `noindex, nofollow`.

## The mock agent, and how the product swaps it

Everything the screens know comes through one interface, `AgentClient` in `src/agent/types.ts`. The build picks the client through the `@client` alias (`client.demo.ts` or `client.product.ts`): the product client is `HttpAgent` (`src/agent/http/`), and `mock.ts` and the sample data stay demo-only. No screen, store or selector reads the sample data or names a mock key.

- **The mock.** `src/agent/mock.ts` and the `mock-*.ts` files beside it read only `src/agent/sample-data/`: no randomness, no model calls. Scripted answers come from `chat-script.json` and `mock-script.ts` (thinking steps every 800 ms, then the parts); a question a seeded chat already asked replays that turn, this chat's first. Chats come from `chats.json`, newest first by their `iso` time.
- **One clock** (`src/agent/demo-clock.ts`, demo-only). The demo is Monday, November 16, 2026 from 8:00 AM in the device's local time (the Settings time zone is the one shown there; it doesn't move the clock): `demoNow(demoStartedAt)` is that plus the real time since the demo started, stopping at 11:59 AM. Everything a person does is stamped on it, never the computer's own time. Times travel as `Instant`s and are shown only through `src/lib/format.ts`. Formats: `fmtTime` "8:03 AM", `fmtDay` "Nov 16", `fmtWeekday` "Mon, Nov 16", `fmtCount` "1,314". A shown time keeps a no-break space before AM or PM (`fmtTime`, and every sample-data string as it loads), so it never wraps. Lists show today as a time, the six days before as a weekday, older as a date. The demo's start is saved at the first load (demo-only, in `DemoControls`), so a reload never restarts the clock. Anything sorted by time is sorted on its `Instant`; nothing sorts a display string.
- **Writes are async.** Every method that changes state applies the change at once, resolves when saved, and on failure takes it back, rejects with an `AgentError` (its codes are `AgentErrorCodeSchema` in `shared/contract/common.ts`) and also sends a notice (`save.failed` when the browser couldn't save it, else `error`), so a caller that doesn't await still tells the person. Reads React uses stay synchronous snapshots: `getSnapshot`, `read`, `listFiles`, `listNotifications`.
- **Chats and runs.** The app makes a chat's id and tells the agent with `createChat({ id, title })`. `send(chatId, input)` sends a message with the model's id, any quote and attachments and, for a running answer, a `priority` (`now`, `next` or `later`). `attach(runId, onFrame)` streams the run's `RunEvent`s (`ChatEventSchema` in `shared/contract/runs.ts`), replayed from a `seq`. `interrupt(turnId)` ends the current turn and keeps the session, `stop(turnId)` is the hard stop. `replacesRun` (Regenerate, an edited question, or Try again on a failed answer) updates the routine or skill the earlier run made instead of adding one.
- **Runs per chat (decision [0009](../docs/decisions/0009-leaving-a-chat-finishes-the-answer.md)).** The store keeps `runs` by chat id, and `updateChat` is the one writer of a chat's messages, open or not. Leaving a chat never stops its answer: it finishes in the background and its row shows it's working in the sidebar and See all. Several chats can answer at once; Stop stops only the open chat's. `openRun(state)` is the open chat's run. Deleting an answer (`deleteMessages`) has an Undo that works from any chat. A chat that was answering when the page reloaded says the answer stopped.
- **Off-script questions (decision [0008](../docs/decisions/0008-off-script-answer.md)).** The answer says it can't answer that from your tools yet, names the tools it can read, and offers the suggested questions as chips (a `suggestions` part) that ask them.
- **Routines** are made only from a request with a schedule and a time; a schedule without a time gets "What time should it run?".
- **Status and scenarios.** `AgentData.status` is `loading` or `ready`, and `AgentData.resources` says where each list stands. `read()` follows the demo scenario, one stable object each. The scenarios are `ScenarioSchema` in `shared/contract/common.ts`: Normal is the full data, First day has nothing found, asked, run or spent yet, Loading has empty lists while the tools are read, and the rest are Today's other mornings, a lost tool and a reached cap.
- **Tools and Slack (decision [0025](../docs/decisions/0025-slack-is-a-connected-tool.md)).** `toolView` and `toolCounts` in `src/state/derive.ts` give a tool's state, status and last read, so Connectors, a tool's page and the composer agree. Slack is a connected tool the agent reads and a channel it posts to (`tools.channels`).
- **Your name and the cap** come from Settings (`userName`, `usageCap`, `usageAlertAt`, `capStatus`). A new cap never changes what was spent: only "reached" and the banner compare spend with it.
- **Notifications and the approver come from the agent.** `listNotifications()` returns each line with where it opens (a tool, a page or a chat); approval and set-aside records carry `by`, the person's name when they did it.
- **Toasts.** `src/shell/Toasts.tsx` is a stack of at most four (a notice shows as a fifth when all four have Undo), newest at the bottom, and `src/state/store-toasts.ts` holds its rules: each keeps its own Undo and countdown, a `key` replaces a toast in place, and a notice never pushes out a toast with Undo. An approval goes out at once, so its toast has no Undo. A bar docked at the bottom marks itself with `data-bottom-dock` and the stack sits above it.
- **Stubs.** What isn't connected in the demo says so ("Download isn't connected in this demo."): Library downloads and uploads, Send to Slack, a tool's sign-in, Reconnect and Disconnect, a task's Export, Google Drive and Sign out. The audit log downloads a real CSV.
- **Demo memory (decision [0007](../docs/decisions/0007-phase-1-memory-in-local-storage.md)).** The chats a person started, what they added to any chat, the composer drafts, the model pick, thumbs and the Library view survive a reload, saved under `inhouse.ui.session.v1` (sanitized on load) until Reset demo. The agent's state is `inhouse.demo.v2`, its run-to-trace map `inhouse.demo.runs.v1`, the demo switches `inhouse.demo.switches.v1`, the sidebar choice `inhouse.ui.sidebar.v1`. Reset demo clears the demo's state and puts the scenario and view back to Normal and Admin.
- **Links and errors.** New Task is `#/chats/new`, See all `#/chats/all`, a chat `#/chats/<id>` (a started chat too, after a reload), a tool `#/tools/<key>`, a settings page `#/settings/<tab>`. A link to something that doesn't exist lands where it would anyway and says so in a toast. The crash screen offers Reload (and Reset demo under `?demo`) and shows the support line.
- **What a person changes** is `AgentState` (`shared/contract/state.ts`): approvals, set-aside problems, deleted routines and files, Run now results, and chat titles, pins and deletes, each keyed by the item's own id. The demo saves it in local storage and Reset demo clears it. `chatEntries()` (exported from `src/state/store.ts`) is the one chat list the UI reads: it applies the titles, hides deleted chats and lists pinned ones first.
- **Screens.** What each page, menu and shortcut does, and the test that proves it, is in the [feature map](../FEATURE_MAP.md): the [shell](../docs/features/shell-and-states.md) (sidebar, palette, toasts, bell), [chats](../docs/features/chats.md), the [Library](../docs/features/library.md) and the rest. It isn't repeated here.
- **Models.** Expert, Smart (the default) and Fast, from `models.json`. Settings, Models sets each one's model, effort and on switch (`tm:<id>:model`, `tm:<id>:effort`, `tm:<id>:on`; an id is the mode's, so `fable` is Expert, which runs Opus 5.6 unless an Admin picks another); `activeMode()` in `derive.ts` picks the model a message is sent with.
- **Scrolling.** The sidebar and the top bar never scroll with the page. On desktop, Settings and the Library fill the space they have and scroll inside (Settings beside the sidebar's icon rail, its menu and its page each on their own); everything else scrolls in `main`. On a phone every page scrolls in `main`.
- **Settings.** Every dropdown is the `Select` in `src/ui/select-field.tsx` (on the Radix Select), except a task mode's menu on Models, which sets the model and the thinking together (`src/screens/settings/ModeMenu.tsx`). Every text field is editable. Values live in `AgentState.settings`, saved with the rest of the agent's state.

## Layout

```
src/agent/       AgentClient interface, typed sample data, mock agent, the two client entries, http/ (the product's real client)
shared/          what the client and server share; contract/ has the zod schemas for every value and event the AgentClient returns
server/          the product Worker: auth, API handlers, Durable Objects, migrations, prompts
worker/          the demo's Worker
hub/             the connector hub, its own package
runner/          the container that runs the agent, its own package
connector-kit/   building a connector
evals/           the eval suites and their results
ops/             backup, export, retention and deletion jobs, and the storage registry (tables/)
public-demo/     the demo's sample files (Library, avatars), copied only into the demo build
src/state/       selectors (derive.ts) and the UI store
src/ui-base.css  the base's tokens: every color, scale and both themes (from ui-base, never edited)
src/index.css    the app's CSS: fonts, the override block and the --app-* tokens
src/components/ui/  ui-base's shadcn components (Button, Dialog, Select, DropdownMenu...), plus the app's icon.tsx
src/lib/         cn(), the app's merge-config.ts and the theme module (light, dark, system)
src/ui/          app primitives on the components: Icon, Button, Switch, Segmented, Select, Logo, AgentMark, Window
src/shell/       sidebar, top bar, banner, the toast stack, demo switcher
src/components/  the composer (Today and chats)
src/charts/      chart drawing for answers
src/dictation/   on-device dictation
src/screens/     one file per page, with a folder for a page's own parts
src/overlays/    problem panel, trace window, command palette, pop-ups
e2e/             Playwright specs (the acceptance checks); support/ is the fixtures layer, product/ the product build's specs, api/ and real/ the test build's
public/logos/    tool logos (official marks, see public/logos/SOURCES.md)
```

## Dev notes

- `@emnapi/core` and `@emnapi/runtime` are devDependencies only to work around an npm bug: npm 11.6.2 writes a lockfile that its own `npm ci` rejects ("Missing: @emnapi/core@2.0.0-beta.2"). Drop them on the next lockfile that `npm ci` accepts without them.
- `vitest.config.ts` runs the unit tests with `--no-sparkplug` because of a V8 crash in Node 24.11.1 (see the comment there for when to remove it).
