# Inhouse

**An AI agent that helps run your brand.** It works in the tools you already use, finds what needs attention, prepares the next step and asks before it changes anything there, unless you've told it that it can go ahead.

**[Try the live demo](https://demo.usefulbuild.com)** (no sign-in, invented data) · **[Get Inhouse for your brand](https://usefulbuild.com)** · [Releases](https://github.com/Useful-Build/inhouse/releases)

![Today on house: 4 things need a look, with 3 refunds worth $84.00 in the middle card, 2 unpaid orders on one side and a sold out jacket on the other.](docs/images/readme/today.png)

Inhouse checks your store through the day and puts what needs you on Today: oversold products, late orders, low stock, a jump in refunds. Each card shows the numbers and how it found them.

## What it does for your brand

### Ask a question, or hand over the work

Ask in plain words, in the app or in Slack. It can read from several of your tools for one answer, and you can open its steps to see what it read. Then tell it what to do next.

![A task: a request to add the tag qa-readme to order #1349, waiting with Allow once, Always allow, Change something and No, above a table of the newest orders.](docs/images/readme/task.png)

### See the exact change before it goes out

A card shows what will change and where. Approve it, ask for something different or say no.

![Approvals: two order tags to approve together with Approve all 2, then an order to mark as shipped and a 10% discount code, each with Approve, Change something and No.](docs/images/readme/approval.png)

### Decide what it may do alone

Changes to your Shopify store start switched off. An Admin turns on the ones you want and sets the limits. A few, such as order tags and adding stock, can then run without asking, up to a daily limit. Any Shopify change that moves money, reaches a customer or can't be undone always asks, so every refund, cancelled order and new price waits for a yes. Changes in your other tools ask first, until an Admin lets one run without asking. Reading your Shopify store never asks, so every read below is on Always allow.

![Shopify permissions: 38 in all, with 14 reads such as Find orders and Check stock, each set to Always allow, and a key to Always allow, Ask first and Block.](docs/images/readme/limits.png)

### Connect your tools

Useful Build connects your Shopify store for you. An Admin adds the others, such as ShipBob, Klaviyo, Gorgias, Stripe, Triple Whale and Slack, for the whole team or just for themselves. If a tool isn't listed, an Admin can add it by its web address, as long as it supports MCP, the open standard for connecting tools to AI.

![Connectors: 17 tools, 13 of them connected, in groups such as Store and shipping, Money, Customers and Marketing.](docs/images/readme/plugins.png)

### Put regular work on a schedule

Describe a job and when it should run. Each routine says when it last ran, what came of it and when it runs next.

![Routines: the built-in Store check and two team routines, a daily stockout and fulfillment alert and a weekly sales report, each with its schedule, last run and next run.](docs/images/readme/routines.png)

### Make pictures and files

Ask for product pictures, a spreadsheet, a PDF or slides. The finished pictures come first, with the drafts tucked into one row. What you keep is in the Library.

![A task with finished pictures, each with Edit and Download, and a closed row that says Show 5 drafts.](docs/images/readme/pictures.png)

Results counts the problems found, the changes approved and the fixes that held. Like every page, it comes in light and dark.

![Results in dark mode for January 2027: 1 problem found, 24 changes approved and 20 that went through. It's too early to tell if the fix held.](docs/images/readme/results-dark.png)

## Get Inhouse for your brand

[Useful Build](https://usefulbuild.com) is the agency that makes Inhouse. To run it for your brand, [talk to us](https://usefulbuild.com). Each brand gets its own copy, with its own data and sign-in. Inhouse is at v1.1.0, proven on house, Useful Build's own workspace.

## For engineers

One React app, two builds:

- **The demo** runs a scripted agent on invented data. Nothing real is connected. Merging into `main` deploys it.
- **The product** runs the real agent on Cloudflare: a Worker with Durable Objects, D1 and R2, a container for the agent and a separate connector hub that holds the tool connections.

Both share the same screens through one `AgentClient` interface. The code is in [`app/`](app/), and [its README](app/README.md) has the details.

- **Stack:** React 19, TypeScript, Vite, Tailwind v4, [ui-base](https://github.com/Useful-Build/ui-base) (shadcn/ui on Radix), Claude Agent SDK, MCP, Cloudflare Workers and Containers, Playwright and Vitest.
- **How it's built:** AI coding agents write the code, the tests and the reviews. Read [how that works](docs/how-we-build.md), the [architecture](docs/architecture.md), the [decision records](docs/decisions/README.md), the runbooks for the [demo](docs/runbook.md) and the [product](docs/runbook-backend.md), the [roadmap](https://github.com/Useful-Build/inhouse/issues/1317), the [backlog](https://github.com/Useful-Build/inhouse/issues?q=is%3Aissue+is%3Aopen+label%3Abacklog) or the [docs index](docs/README.md).
- **Versions:** [Semantic Versioning](https://semver.org) from v1.0.0. A version is cut after it passes live checks on house. [GitHub Releases](https://github.com/Useful-Build/inhouse/releases) are the changelog.

### Run the demo

You need Node 26 (see `app/.nvmrc`) and npm.

```bash
cd app
npm ci
npm run dev
```

Open http://localhost:5173/?demo. The `?demo` part shows the demo switcher: scenario, Admin or Member view, Offline and Reset demo.

### Check it, from `app/`

```bash
npm run typecheck   # every TypeScript project
npm run lint        # oxlint and the repo's own checks
npm run test:unit   # Vitest, property tests included
npm run build       # the demo build; CI runs this
npm run test:e2e    # Playwright against the demo build; CI runs this
```

GitHub CI runs the full set before a change merges. Playwright refuses to run on a Mac unless `CI` is set, and the visual baselines are Linux renders. For E2E on Linux or Windows, run `npx playwright install chromium` first. [`app/README.md`](app/README.md) covers the other suites.

## License and contributing

Inhouse is source-available, not open source, under [PolyForm Strict 1.0.0](LICENSE). You can read it and run it for noncommercial purposes. Commercial use, changes and redistribution aren't permitted. To use it for your brand, [talk to Useful Build](https://usefulbuild.com).

Issues are welcome. Outside pull requests aren't accepted. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Sample data

The brand, the people, the orders and the numbers in the demo are invented. The pictures above come from house and its test store, except the finished pictures, which come from the demo. There's no real customer data in this repo.
