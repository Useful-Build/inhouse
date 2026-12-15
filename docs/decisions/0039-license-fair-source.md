# 0039. License: free to use and self-host, not to resell (FSL)

- Status: proposed, 2026-12-15 (needs Wasim's OK; Lane 4, and a lawyer's read before the `LICENSE` file changes)
- Would supersede: the PolyForm Strict 1.0.0 license, and revisit [0024](0024-issues-only-contributions.md)

## Context

The repo is public under PolyForm Strict 1.0.0. That license allows noncommercial use only and grants no right to change
or redistribute the code, so a brand can't legally run Inhouse in its business, and its developers can't customize it.

Wasim, 2026-12-15, on what the license should allow:

- Free for individuals, and free for any business to use internally (an e-commerce brand running it for its own team).
- A brand can self-host it on its own infrastructure, and its developers (or a developer it hires) can set it up and
  customize it.
- Nobody can take it and sell it to others as a product.
- Our own business stays: we run Inhouse for 5 to 10 brands, and others self-host.

MIT and Apache 2.0 can't express the third point. Both let anyone sell the code or host it as a paid service. No
license approved by the Open Source Initiative can bar selling either, because the open source definition forbids
limits on who uses the code or for what. A "use it, don't resell it" license is source-available. The common name for
that kind is Fair Source.

## Options

| License | Brand's internal use | A developer sets it up for a brand | Someone resells or hosts it for others | OSI open source |
|---|---|---|---|---|
| PolyForm Strict (today) | No | No | No | No |
| MIT, Apache 2.0 | Yes | Yes | **Yes** | Yes |
| AGPL-3.0 | Yes | Yes | **Yes**, if they publish their changes | Yes |
| Elastic 2.0 | Yes | Yes | Hosting barred, selling copies allowed | No |
| PolyForm Shield 1.0.0 | Yes | Unclear: barred if it competes with a service we sell | No | No |
| BUSL-1.1 | Depends on the grant we write | Depends | No, until a date we set (up to 4 years) | No |
| **FSL-1.1-ALv2** | **Yes** | **Yes, named in the license** | **No, for 2 years per release** | No (Fair Source) |

## Decision (proposed)

License Inhouse under the **Functional Source License 1.1 with the Apache 2.0 future license (`FSL-1.1-ALv2`)**,
from <https://fsl.software>. Sentry made it and uses it; it's on the SPDX list.

What it says, in its own words:

- Any purpose is permitted except a **Competing Use**: "making the Software available to others in a commercial
  product or service that substitutes for the Software", substitutes for a product we offer with it, or "offers the
  same or substantially similar functionality".
- Permitted purposes "specifically include" internal use, non-commercial education and research, and "professional
  services that you provide to a licensee using the Software". That last one covers a developer or agency setting it
  up for a brand.
- Each release becomes Apache 2.0 two years after we publish it, irrevocably.
- It grants no right to our name or logo.

Why it fits:

1. It says exactly what Wasim asked, with no clauses we write ourselves (BUSL's grant, Shield's "competes" test).
2. The trust that open source buys (read every line, run it in your own Cloudflare account, keep your data, no lock-in)
   comes with it. The one right it holds back is the right to compete with us.
3. It's one-way safe. We can loosen later (to Apache or MIT) at any time; we can never take back a permissive license.
4. The 2-year conversion answers "is this really open?": everything becomes open source, just not the newest code.

Why not fully permissive now: the moat in the AI era is trust and distribution, and FSL gives both. MIT adds only the
right for a funded agency or SaaS to host "Inhouse for brands" against our own managed offer, using our code. If that
risk ever stops mattering, relicense to Apache 2.0 then.

What to say in public: "source-available" or "Fair Source, Apache 2.0 after two years". Never "open source": calling a
non-OSI license open source draws the backlash HashiCorp and Elastic got.

## The grey zone, and how we answer it

| Case | Allowed |
|---|---|
| A brand runs it in its own Cloudflare account for its team | Yes |
| A person runs it for themselves | Yes |
| A brand's developer, or a hired developer, installs and customizes it in that brand's account | Yes |
| An agency hosts one Inhouse and sells its brand clients access to it | No: a commercial license from us |
| Someone sells Inhouse, or a rename of it, as their product | No |

A short "Can I...?" section in the README says this in plain words, and names a contact for a commercial license.

## Plan, once Wasim says yes

1. **Licensor.** Decide who grants the license: Wasim (today's notice) or Useful-Build (the GitHub owner, and whoever
   would sell commercial licenses). If the company, Wasim assigns the copyright to it. A lawyer reads the plan and this
   step (about an hour; it's money and an irreversible publish).
2. **One PR, Lane 4:** replace `LICENSE` with the FSL-1.1-ALv2 text (year and licensor filled in); set `"license":
   "FSL-1.1-ALv2"` in `app/package.json` and `app/hub/package.json` (and add it to `app/runner/package.json`, which has
   none); rewrite the README's License section with the "Can I...?" table; update `CONTRIBUTING.md`, which says the
   license allows no changes or redistribution.
3. **Third-party notices.** The runner's bundled skills (`pdf`, `skill-creator`) are Apache 2.0 and keep their own
   `LICENSE` and `NOTICE`. The Claude Agent SDK is an npm dependency under Anthropic's commercial terms, not in this repo:
   a self-hoster installs it, uses their own Anthropic key and accepts those terms. The README says so. The app's other
   production dependencies are permissive (MIT, ISC, BSD, Apache), plus `elkjs` (EPL-2.0 or GPL-3.0, used unmodified).
4. **Contributions.** Keep 0024 (issues only) for now. FSL now lets anyone fork, but taking outside code would need a
   contributor agreement so we can keep selling commercial licenses and change the license later. Revisit when there's
   demand.
5. **Self-host guide (its own milestone, after the license).** The architecture already runs in the brand's own
   Cloudflare account, but every install today goes through the private ops repo and
   [onboarding-checklist.md](../onboarding-checklist.md). A self-hoster needs a public path: a config template with
   placeholders, the Access app, D1, R2, Durable Objects, the container runner, the hub, their own Anthropic key, and
   the Shopify apps. That's real work and gets its own issue, scoped separately.

## Consequences

- From the commit that lands the new `LICENSE`, any brand or person can use, change and self-host Inhouse for free.
  Releases published before it stay under PolyForm Strict, which is only stricter, so nobody loses anything.
- Reselling or hosting it for others needs a commercial license from us, which is a revenue path, not just a fence.
- Each release becomes Apache 2.0 two years after it ships.
