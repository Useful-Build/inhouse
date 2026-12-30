# Inhouse

**An internal AI agent connected to the tools a company runs on.** It checks them through the day, finds what's wrong, prepares the fix and asks before it acts.

**[Try the live demo](https://demo.usefulbuild.com)** (no sign-in, invented data) · [Architecture](docs/architecture.md) · [How it's built](docs/how-we-build.md)

![Today: three problems found across Shopify and ShipBob, each with a prepared fix.](docs/images/readme/today-light.png)

## What it does

- **Finds problems first.** Scheduled checks read the connected tools and put what matters on Today: oversold stock, late purchase orders, items about to run out.
- **Prepares the fix.** Each card shows the numbers, where they came from and the action ready to go.
- **Asks before it acts.** Changes wait for a yes, unless that kind of action is already allowed.
- **Answers across tools.** Ask about orders, stock or refunds and get one answer with its sources.
- **Runs routines.** Turn any request into a scheduled job, in plain words.
- **Works in Slack, with your connected tools.** Tag it in a channel an Admin picked, or message it directly. It answers in the thread from the same tools as the app, with tables, charts and files, and you follow up there without tagging it again. A change still waits for a yes, on a card in the thread. People link their own Slack account, and a channel only gets the team's shared tools and memory.
- **Takes dictation.** The speech model runs in your browser, so a recording never leaves your computer.

It's built for ecommerce first, with connectors such as Shopify, ShipBob, Slack and Triple Whale, and it can connect to other tools over MCP. Each company gets its own deployment, with its own data and sign-in.

### Ask, then hand over the work

![A chat: three stuck orders found, then a drafted Slack post and a new morning routine.](docs/images/readme/chat-light.png)

### See the exact change before you approve it

![Approvals: each request shows the exact change, with Allow once, Change something and No.](docs/images/readme/approvals-light.png)

### Connected to the company's tools

![Plugins: connectors grouped by what they are for, what needs you on top, and what a check for updates found.](docs/images/readme/plugins-light.png)

### Light and dark

![Today in dark mode.](docs/images/readme/today-dark.png)

## Two builds, one app

- **The demo** runs on invented sample data with a scripted agent, so nothing real is connected. It deploys from `main` on every merge.
- **The product** runs the real agent on Cloudflare: a Worker with Durable Objects, D1 and R2, a container that runs the agent and an isolated connector hub that holds the tool connections.

Every screen reads through one `AgentClient` interface, so both builds share the same UI. The code lives in [`app/`](app/), and its [README](app/README.md) covers the details.

## How it's built

This repo is also a case study in building with AI coding agents.

- [Architecture](docs/architecture.md): the app, its one agent seam, the Worker, CI, previews and deploys
- [Decision records](docs/decisions/README.md): why each piece is the way it is
- [How this repo is built](docs/how-we-build.md): the agents, the gates and what went wrong
- [Runbooks](docs/runbook.md): the demo Worker, and [the backend runbook](docs/runbook-backend.md) for brand operations
- [Roadmap](https://github.com/Useful-Build/inhouse/issues/1317): the themes in order, and [the backlog](https://github.com/Useful-Build/inhouse/issues?q=is%3Aissue+is%3Aopen+label%3Abacklog) of open fixes, both as issues
- [Docs index](docs/README.md): every other doc, and the old plans kept as history

## Stack

- React 19 and TypeScript, built with Vite
- Tailwind v4 and [ui-base](https://github.com/Useful-Build/ui-base) (shadcn/ui on Radix), light and dark
- Claude Agent SDK, with tools connected over MCP
- Cloudflare Workers, Durable Objects, D1, R2 and Containers
- Playwright for end-to-end, visual and accessibility tests, Vitest for unit and property tests

## Run it

You need Node 26 (see `app/.nvmrc`) and npm.

```bash
cd app
npm ci
npm run dev
```

Then open http://localhost:5173. Add `?demo` to the URL to show the demo switcher (scenario, Admin or Member view, Offline and Reset demo).

## Check it

GitHub CI runs the full set on every PR.

```bash
cd app
npm run typecheck   # tsc on every project, side by side
npm run lint        # oxlint plus the repo's own check scripts
npm run test:unit   # Vitest, property tests included
npm run build       # CI
npm run test:e2e    # CI: the default Playwright projects, against the demo's production build
```

The Playwright suites are made for CI: the visual baselines are Linux renders, and Playwright refuses to run on a Mac unless `CI` is set. To run E2E on Linux or Windows, install a browser first with `npx playwright install chromium`. See [`app/README.md`](app/README.md).

## Contributing

Issues are welcome. Outside pull requests aren't accepted. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Source-available under [PolyForm Strict 1.0.0](LICENSE). You can read it and run it for noncommercial purposes. Commercial use, changes and redistribution aren't permitted.

## Sample data

Everything in `app/src/agent/sample-data/` is invented: the brand, the people, the orders and the numbers. There's no real customer data in this repo.
