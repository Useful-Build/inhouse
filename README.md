# Inhouse

Inhouse is a web app for a brand's team to work with an AI agent: Today, Library, Approvals, Routines, Activity, Tools, Skills, Usage and Settings, plus chats.

This repo ships two builds. The demo runs on invented sample data through a deterministic mock agent, so nothing real is connected. The product runs on a Cloudflare Worker with Durable Objects, D1 and R2, a container runner for the agent and an isolated connector hub. Each brand has one host and one sign-in, and a person is a Member or an Admin ([decision 0032](docs/decisions/0032-one-door-two-roles.md)). Every screen reads through one `AgentClient` interface: a mock in the demo, an HTTP client in the product.

The code lives in [`app/`](app/). Its [README](app/README.md) covers the architecture, the mock agent and the UI regression suite.

**Live demo:** [demo.usefulbuild.com](https://demo.usefulbuild.com). It deploys from `main` on every merge.

![Today in light mode on desktop: six things that need the team, each with a drafted fix](app/e2e/visual.spec.ts-snapshots/light-act-today-visual-desktop-linux.png)

| Desktop, dark | Phone, light |
|---|---|
| ![A chat in dark mode: a table of stuck orders, a drafted message and a new routine](app/e2e/visual.spec.ts-snapshots/dark-act-chat-stuck-visual-desktop-linux.png) | ![The same chat on a 390px phone](app/e2e/visual.spec.ts-snapshots/light-act-chat-stuck-visual-phone-linux.png) |

The screenshots are the committed visual baselines, so they match what CI checks.

## How it's built

This repo is also a case study in building with AI coding agents.

- [Architecture](docs/architecture.md): the app, its one agent seam, the Worker, CI, previews and deploys
- [Decision records](docs/decisions/README.md): why each piece is the way it is
- [How this repo is built](docs/how-we-build.md): the agents, the gates and what went wrong
- [Runbooks](docs/runbook.md): the demo Worker, and [the backend runbook](docs/runbook-backend.md) for brand operations
- [Roadmap](https://github.com/Useful-Build/inhouse/issues/1317): the themes in order, and [the backlog](https://github.com/Useful-Build/inhouse/issues?q=is%3Aissue+is%3Aopen+label%3Abacklog) of open fixes, both as issues
- [Docs index](docs/README.md): every other doc, plan and decision

## Stack

- React 19 and TypeScript, built with Vite
- Tailwind v4 and shadcn/ui (Radix), light and dark themes
- Cloudflare Workers with static assets
- Playwright for end-to-end, visual and accessibility tests

## Run it

You need Node 26 (see `app/.nvmrc`) and npm.

```bash
cd app
npm ci
npm run dev
```

Then open http://localhost:5173. Add `?demo` to the URL to show the demo switcher (scenario, Admin or Member view, and Reset demo).

## Check it

On Wasim's laptop, run only `typecheck`, `lint` and `test:unit`. The build, E2E, visual and a11y suites run in GitHub CI on every PR, not on Wasim's laptop.

```bash
cd app
npm run typecheck   # tsc -b
npm run lint        # oxlint plus the design token checks
npm run test:unit   # Vitest, property tests included
npm run build       # CI
npm run test:e2e    # CI: every Playwright project, against the production build
```

E2E runs in CI. On a Linux or Windows machine, the first run needs a browser: `npx playwright install chromium`. On any Mac, Playwright refuses to run unless `CI` is set (`app/playwright.config.ts`); push and read the CI results instead. The visual baselines are Linux renders, so CI runs the visual projects in the Playwright image, and baselines update through the `baselines` workflow. See `app/README.md`.

## Contributing

Issues are welcome. Outside pull requests aren't accepted. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[PolyForm Strict 1.0.0](LICENSE). Commercial use isn't permitted.

## Sample data

Everything in `app/src/agent/sample-data/` is invented: the brand, the people, the orders and the numbers. There's no real customer data in this repo.
