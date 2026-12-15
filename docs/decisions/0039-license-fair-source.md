# 0039. License: Fair Source (FSL), free to use and self-host, not to resell

- Status: accepted in principle, 2026-12-15 (Wasim chose FSL-1.1-ALv2, keeping the copyright in his own name for now,
  and option A for agencies). Not built: the `LICENSE` change waits for Wasim's go and a lawyer's read (Lane 4).
- Reviewed: Gemini 4 Neon (high), 2026-12-15, approved with fixes; the fixes are applied here.
- Supersedes, once built: the PolyForm Strict 1.0.0 license. Amends [0024](0024-issues-only-contributions.md) (its
  reason changes; the rule stands until step 6 below).

## Context

The repo has been public since 2026-11-18 under PolyForm Strict 1.0.0. That license allows noncommercial use only and
grants no right to change or redistribute the code, so no brand can legally run Inhouse in its business today.

What Wasim wants the license to do (2026-12-15):

1. Individuals use it free.
2. Any business uses it free for its own internal work, such as an e-commerce brand running it for its team.
3. A brand self-hosts it on its own infrastructure, and its developers, or a developer it hires, set it up and
   customize it.
4. Nobody sells it as a product. An agency that hosts it for one brand or several needs a commercial license from us.
5. Our own business stays: we run Inhouse for 5 to 10 brands as a managed service, and sell commercial licenses.
6. Outside code contributions stay closed for now and open later.

No license approved by the Open Source Initiative (OSI) can do point 4. The Open Source Definition forbids limits on
who uses the code or for what, so MIT, Apache 2.0 and AGPL all let anyone sell it or host it for others.

## Decision

1. **License:** the Functional Source License 1.1 with the Apache 2.0 future license (`FSL-1.1-ALv2`), the standard
   template from <https://fsl.software>, unedited. Only the year and licensor are filled in. Any edit to its terms
   would break the SPDX id `FSL-1.1-ALv2` that tools and compliance teams recognize (and the FSL FAQ says a different
   change license must be called something other than FSL), so we never edit them.
2. **Licensor and copyright owner: Wasim Jalali, for now** (Wasim, 2026-12-15: "keep it for now under my name").
   Inhouse is built under Usefulbuild, a brand of Karko AI Inc., a Delaware corporation, which sells the commercial
   licenses. Until the copyright moves, Karko AI Inc. sells them under a written license from Wasim that lets it grant
   them. Moving the copyright to Karko AI Inc. later is recommended, and the reasons are below.
3. **Agencies:** a developer or agency that sets Inhouse up, customizes and maintains it inside a brand's own
   accounts is a permitted professional service. An agency that offers Inhouse hosting to brands as its service needs
   a commercial license. A one-off, hosting a single brand's copy on that brand's behalf, stays free: Wasim chose to
   keep plain FSL, which most likely allows it ("The agency line", below).
4. **What we call it:** "Fair Source" or "source-available", never "open source" (below).
5. **Contributions:** issues only for now. When we open them, we use a contributor license agreement (CLA), not a
   DCO (step 6).

## What FSL-1.1-ALv2 says

Quoted from the license template, `FSL-1.1-ALv2.template.md` at `fsl.software`:

- **Grant:** "use, copy, modify, create derivative works, publicly perform, publicly display and redistribute the
  Software for any Permitted Purpose".
- **Competing Use**, the one thing barred: "making the Software available to others in a commercial product or service
  that: 1. substitutes for the Software; 2. substitutes for any other product or service we offer using the Software
  that exists as of the date we make the Software available; or 3. offers the same or substantially similar
  functionality as the Software."
- **Named as permitted:** "for your internal use and access", non-commercial education and research, and "in
  connection with professional services that you provide to a licensee using the Software in accordance with these
  Terms and Conditions".
- **Future license:** each version becomes Apache 2.0 "on the second anniversary of the date we make the Software
  available", irrevocably. The FSL FAQ and its authors (issue #41) say pushing a Git commit counts as making a version
  available, so every commit converts two years after it's pushed. Commits pushed under PolyForm Strict never convert
  on their own, but any code they hold that is still in the first FSL commit converts with that commit, two years
  after it.
- **Trademarks:** "Except for displaying the License Details and identifying us as the origin of the Software", no
  right to "our trademarks, trade names, service marks or product names".
- **Redistribution:** copies must include "a copy of or a link to" the terms and keep the copyright notices.

How it maps to Wasim's six points:

| Case | FSL | How |
|---|---|---|
| A person runs it for themselves | Free | Not a Competing Use |
| A brand runs it for its own team | Free | "internal use and access" |
| A brand's developers, or a hired developer, set it up in the brand's own accounts | Free | "professional services ... to a licensee" |
| An agency maintains it in the brand's own accounts for a fee | Free | Same clause; the brand is the licensee |
| An agency offers Inhouse hosting to brands as its service (for many brands, or advertised) | Commercial license | Competing Use: it substitutes for the Software and for our managed service |
| An agency hosts a single brand's copy on that brand's behalf, as a one-off | Free (option A) | FSL's drafting history: see "The agency line" |
| A company sells it, or a renamed copy, as its product | Commercial license | Competing Use, prongs 1 and 3 |
| Anyone, two years after a commit | Free, Apache 2.0 | Future license |

## The agency line (Wasim chose A, 2026-12-15)

Wasim wants an agency that hosts Inhouse "for a brand or for several brands" to need a commercial license. Plain FSL
covers the "several brands" half well and the "one brand" half poorly.

What FSL's authors said when they settled this exact question (issue #24, December 2023 to February 2024, before
FSL 1.1):

- Gavin Zee, FSL's co-author and counsel: if a user "wanted a MSP to host the software on the user's behalf, that
  doesn't fundamentally change the intended permitted use". He set that apart from an MSP "offering it to the market
  en masse - a competing use".
- Chad Whitacre, for Sentry: "our design decision for FSL is to allow professional services. We recognize this is a
  bit of a gray area and may be a deal-breaker for some folks", leaving it "to each adopter to interpret". He added
  that "the license is with the company hiring the professional services consultant, not with the consultant".
- One prospective adopter dropped FSL for this reason, because its "main competition is from consultants".

So under FSL-1.1-ALv2:

| Agency case | FSL's answer |
|---|---|
| Sets up, customizes or maintains it in the brand's own accounts | Free (named professional service) |
| Markets "Inhouse hosting" to brands, or hosts many brands | Competing Use: needs our commercial license |
| Hosts one brand's copy on that brand's behalf, as a one-off | Most likely free; a public FAQ can't take that right back, because the license text governs |

The two ways to settle it, and Wasim's choice:

- **A. Keep FSL and accept the one-off case. Chosen.** The threat to our business is an agency that sells
  Inhouse hosting to many brands, and FSL stops that. A one-off for a single brand is close to that brand hosting it
  itself. We keep a standard license that compliance teams already accept, a two-year conversion, and no custom
  terms. PowerSync's lesson is that every unclear term costs adoption, and option B adds terms.
- **B. Use BUSL-1.1 to close the one-off case too. Not chosen; kept here if agencies start abusing the one-off.** BUSL allows only non-production use by default; an Additional
  Use Grant we write adds the production use we allow (a person's use, a business's internal use, and developers
  working in that business's own accounts) and simply leaves out hosting by anyone else. Its covenants bar the grant
  from adding restrictions, and the Change License must be GPL-2.0-or-later compatible (Apache 2.0 qualifies). We can
  set the change date to two years. The cost: a custom grant that every user's lawyer must read, the lawyer drafts
  it, and BUSL carries the HashiCorp backlash in developers' minds.

Either way:

1. Our managed service is publicly offered (a page that says we host and operate Inhouse for brands) **before** the
   first FSL or BUSL commit. Under FSL, prong 2 covers only offers that exist on each version's date. The page offers
   hosting and operations, not paid setup or customization, so a hired developer doing setup is never read as
   competing with us.
2. The licensing FAQ states the line in plain words. It can widen what the license allows (it binds us where it
   promises more), but it can't narrow it.
3. If option B is ever revisited, n8n's Sustainable Use License is the explicit model for its line: you may charge for setup and maintenance,
   but not "host n8n as a service".

## Can we say "open source under FSL"?

No. Three reasons, all sourced:

1. **It's false advertising risk, not just style.** "Open source" isn't a trademark. In *Neo4j v. PureThink*, a
   competitor stripped the Commons Clause from Neo4j's license and marketed its fork as a "free and open source"
   drop-in replacement for the paid edition. The district court held that false advertising under the Lanham Act, and
   the Ninth Circuit affirmed the preliminary injunction in 2022, in an unpublished memorandum (not binding precedent,
   and it doesn't enforce the OSI's definition). It still shows a US court treating "open source" on a restricted
   license as a false claim. The OSI's summary: "open source" is "a term of art for software that has been licensed
   under a specific type of license".
2. **FSL's own authors stopped.** Sentry labelled a non-compete license "Open Source" in 2023, was told "just don't
   call it Open Source", and made the term "Fair Source" in response. Sentry's licensing page says FSL "does not fit the
   strict OSI definition of open source". Liquibase's FAQ answers "Is FSL an open source license? No."
3. **AI agents check.** PowerSync moved off FSL to Apache 2.0 on 2026-11-03, partly because in its prompt evals agents
   "repeatedly flagged FSL's non-OSI status" with a warning sign. Calling FSL "open source" makes that flag look like a
   caught mislabel.

What we can say, all accurate:

- "Inhouse is **Fair Source**: free to use, change and self-host, under the Functional Source License."
- "**Source-available** under FSL-1.1-ALv2. Each release becomes **open source (Apache 2.0) two years** after it ships."
- "**Eventually open source**" (Sentry's own phrase).

Not: "open source", "OSS", "100% open", or the GitHub topic `open-source` on the repo.

## Copyright owner: Wasim now, Karko AI Inc. later

Wasim keeps the copyright for now. Every source we found (law firm guides on founder IP, 2025 to 2026) says it
should end up with the company, for these reasons:

- **Forming a company doesn't move a founder's copyright.** Wasim wrote Inhouse personally, so today he owns it, and
  the `LICENSE` notice says "Copyright 2026 Wasim Jalali". The company can't grant a commercial license to code it
  doesn't own.
- **Investors and acquirers check the chain of title.** A gap (the founder still owns the core product) means lower
  valuations, escrow holdbacks or a failed deal. Fixing it later costs more than doing it now.
- **Liability and enforcement.** The company, not Wasim personally, should be the party that grants licenses, signs
  commercial agreements and sues an infringer.

Credit is separate from ownership: the README says Inhouse was created by Wasim Jalali, and the git history shows it.
The chain of title is short. Wasim authored 502 of the 505 commits on `main`; the other 3 are Dependabot's. The
AI co-authors can't own copyright, and Anthropic's Commercial Terms assign any rights in outputs to the customer
("Anthropic hereby assigns to Customer its right, title and interest (if any) in and to Outputs"). Where Wasim used a
personal plan, the Consumer Terms assign those rights to him personally, so a later assignment carries them on to
the company. Google's Gemini terms claim no ownership of generated content.

## A real limit: copyright in AI-written code is thin

FSL, like every license, works only through copyright. Most of Inhouse was written by AI agents under Wasim's
direction, and US law gives purely AI-generated material no copyright:

- The US Copyright Office's January 2025 report: outputs are protected "only where a human author has determined
  sufficient expressive elements", and prompts alone aren't enough. Using AI "to assist" or including AI material in a
  larger human work doesn't bar protection.
- *Thaler v. Perlmutter* (D.C. Circuit, 2025) requires human authorship; the Supreme Court denied review on
  2026-03-02.

What this means: the license still holds over what Wasim authored (the design, the selection and arrangement of the
system, the specs, the code he wrote or reworked, the docs), but someone copying a single AI-written file may have a
defense. This doesn't change the choice: MIT and Apache depend on copyright too. It does change what we rely on:

1. **The managed service and the brand relationships are the moat**, not the fence. The license stops honest
   companies; the service wins the rest.
2. **Keep the provenance.** The repo already records human direction: decision records, issues, reviews, the
   `Verified:` trailers. Keep them; they're the evidence of human authorship if it's ever disputed.
3. **The trademark carries more weight.** See the name risk below.
4. **Commercial licenses are contracts.** An agency that signs one is bound by contract, whatever the copyright
   status of each file.

## Risks and what we do about them

| Risk | Evidence | What we do |
|---|---|---|
| Users unsure what's allowed, so they never ask | PowerSync: every enquiry's answer was "yes", but they suspect many never asked | A "Can I...?" table in the README and a licensing page, and one contact that answers fast |
| AI agents flag the non-OSI license | PowerSync's prompt evals | Say "Fair Source" plainly; never claim open source |
| An agency hosts one brand's copy free | FSL drafting history (issue #24) | Accepted (option A); agencies selling hosting to many brands still need our license; revisit with option B if one-offs become a pattern |
| The name is weak | "Inhouse" is likely merely descriptive under USPTO rules (TMEP 1209) | A trademark lawyer checks; options are a distinctive composite name or logo, the Supplemental Register, or acquired distinctiveness after use |
| Forks of old commits | Each commit becomes Apache 2.0 after two years | Accepted: that's the deal FSL offers, and it protects brands if we stop |

## Plan (not started; Wasim says when)

1. **Paperwork (Wasim, with a lawyer).** This step is money and legal, so it's Lane 4.
   - **Now:** the lawyer reads this record, including the agency line (option A), and drafts the commercial license
     template (step 5).
   - **Before the first commercial license is sold:** a written license from Wasim to Karko AI Inc. that lets the
     company grant commercial licenses on Inhouse (the lawyer picks the form, such as an exclusive license with the
     right to sublicense). Without it, the company would be selling rights it doesn't hold.
   - **Later, when Wasim decides** (at the latest before raising money or selling the company): a founder IP
     assignment from Wasim to Karko AI Inc., in present-tense "hereby assigns" language. It covers (a) Inhouse and
     everything before its first commit (2026-11-18), including designs, specs and drafts; (b) claims for past
     infringement; (c) the names, logos and domains, and the `Useful-Build` GitHub organization; (d) any rights in AI
     outputs assigned to Wasim personally (above). Plus a proprietary information and inventions assignment agreement
     (PIIA) for future work. Then one commit changes the notice to Karko AI Inc. Copies already out keep the old
     notice, which FSL bars others from removing, and the assignment covers them.
2. **Publish the managed offer.** A public page saying we host and operate Inhouse for brands (hosting and operations,
   not paid setup), live before step 3.
3. **One license PR, Lane 4.** Wasim's yes is recorded as `REVIEW.md` §3 sets out: the `wasim-approved` label, then a
   comment with the line `wasim-approved: <full 40-character head SHA>`.
   - Replace `LICENSE` with FSL-1.1-ALv2, keeping the notice `Copyright 2026 Wasim Jalali`.
   - Set `"license": "FSL-1.1-ALv2"` in `app/package.json`, `app/hub/package.json` and
     `app/connector-kit/package.json` (all three say PolyForm Strict today), and add it to `app/runner/package.json`
     and `app/runner/harness/package.json`, which have none.
   - Rewrite the README's License section: "Fair Source", what's free, the "Can I...?" table, the agency rule, the
     two-year conversion, "Created by Wasim Jalali", "Built by Usefulbuild, a brand of Karko AI Inc.", and the
     commercial license contact (Karko AI Inc.).
   - Add `docs/licensing.md` with the full FAQ and the commercial license path. The repo-root rule refuses a new root
     file, so it can't be a root `COMMERCIAL.md`. The FAQ says plainly that a brand's employees, its contractors and
     its wholly owned affiliates using the brand's own copy are internal use, since FSL doesn't define "internal".
   - Update `CONTRIBUTING.md`: it says the license allows no changes. Forking and changing are now allowed, and the
     issues-only rule stays.
   - Mark this record accepted, and update 0024's context line.
   - Check the repo: no "open source" claims in the README, docs, site copy or GitHub topics.
4. **Third-party notices,** in `docs/licensing.md`:
   - The runner's bundled skills (`pdf`, `skill-creator`) stay under Apache 2.0 with their own `LICENSE.txt` and
     `NOTICE`.
   - Vendored and bundled code: `app/runner/image/lib/chart.umd.min.js` (Chart.js, MIT, with its license file beside
     it), `app/vendor/xlsx-0.20.3.tgz` (SheetJS, Apache 2.0), and LibreOffice in the runner image
     (`app/runner/Dockerfile`, MPL-2.0).
   - The Claude Agent SDK isn't in this repo. It's an npm dependency under Anthropic's commercial terms: a self-hoster
     installs it, uses their own Anthropic API key and accepts those terms.
   - The app's other production dependencies are MIT, ISC, BSD, Apache, 0BSD and Unlicense, plus `elkjs`
     (`EPL-2.0 OR GPL-3.0-or-later`, used unmodified) and `dompurify` (`MPL-2.0 OR Apache-2.0`). None conflicts with
     FSL.
5. **Commercial license, drafted in step 1, ready before step 3.** A short agreement for agencies and resellers:
   hosting for clients, white-label and resale. Priced per hosted brand, as a first guess for the lawyer and Wasim to
   set.
6. **Opening contributions, later.**
   - Use a CLA, as Sentry and Liquibase do for their FSL code (Liquibase through CLA Assistant). A DCO only certifies
     the contributor's right to submit; it doesn't give us the right to sell commercial licenses on their code or
     change the license.
   - A corporate CLA too, so a contributor's employer confirms the code is theirs to give.
   - The CLA grants a broad license that includes relicensing and sublicensing (Apache ICLA style plus a relicensing
     clause), not a copyright assignment, which puts more contributors off.
   - Before the first outside PR, two repo checks. Outside PRs never run workflows that hold secrets (see 0011). PR
     text is untrusted input to the agents that review it, so reviewers treat it as data.
   - Then a new record supersedes 0024.
7. **Self-host guide, its own milestone after step 3.** Inhouse already runs in each brand's own Cloudflare account,
   but every install today goes through the private ops repo and [onboarding-checklist.md](../onboarding-checklist.md).
   A self-hoster needs a public path: a config template with placeholders, the Access app, D1, R2, Durable Objects,
   the container runner, the hub, their own Anthropic key and the Shopify apps.

## Options compared

| License | Brand's internal use | A developer sets it up for a brand | Someone resells or hosts it for others | OSI open source |
|---|---|---|---|---|
| PolyForm Strict (today) | No | No | No | No |
| MIT, Apache 2.0 | Yes | Yes | **Yes** | Yes |
| AGPL-3.0 | Yes | Yes | **Yes**, if they publish their changes | Yes |
| Elastic 2.0 | Yes | Yes | Hosting barred, selling copies allowed | No |
| PolyForm Shield 1.0.0 | Yes | Unclear: barred if it competes with a service we sell | No | No |
| BUSL-1.1 | Depends on the grant we write | Depends | No, until a date we set (up to 4 years) | No |
| **FSL-1.1-ALv2** | **Yes** | **Yes, named in the license** | **No, for 2 years per commit** (a one-off for a single client is likely allowed) | No (Fair Source) |

Why not fully permissive now: the trust that open source buys (read every line, run it in your own Cloudflare account,
keep your data, no lock-in) comes with FSL. MIT adds only the right for an agency or a SaaS to host Inhouse against our
own managed service. PowerSync could make that trade because it has closed-source enterprise features and a cloud to
sell; our product is the managed service itself. Loosening later is always possible; taking back a permissive license
isn't.

## Consequences

- From the first FSL commit, anyone can use, change and self-host Inhouse free, except for a Competing Use.
- Agencies and resellers become a commercial license customer, not a free rider.
- Each commit becomes Apache 2.0 two years after it's pushed, so brands keep their copy if we stop.
- We never call Inhouse "open source" while its current releases are under FSL. A specific version that has converted
  to Apache 2.0 may be called open source, and only that version.

## Sources (checked 2026-12-15)

- FSL text and FAQ: <https://fsl.software>, the template <https://fsl.software/FSL-1.1-ALv2.template.md>
- FSL clarifications: issue #13 (internal use), #14 (service providers), #24 (managed services and hosting for a
  client), #41 (two years per commit),
  <https://github.com/getsentry/fsl.software/issues>
- Sentry's licensing page: <https://open.sentry.io/licensing/>; "Sentry is now Fair Source", 2024-08-06,
  <https://blog.sentry.io/sentry-is-now-fair-source/>; Fair Source definition: <https://fair.io/about/>
- Liquibase moves to FSL, with a CLA, 2025-09-30: <https://www.liquibase.com/blog/liquibase-community-for-the-future-fsl>
- PowerSync moves from FSL to Apache 2.0, 2026-11-03: <https://powersync.com/blog/moving-the-powersync-service-to-apache>
- *Neo4j v. PureThink*, Ninth Circuit memorandum No. 21-16029, 2022-02-18:
  <https://cdn.ca9.uscourts.gov/datastore/memoranda/2022/02/18/21-16029.pdf>; the OSI's summary, 2022-03-17:
  <https://opensource.org/blog/court-affirms-its-false-advertising-to-claim-software-is-open-source-when-its-not>
- US Copyright Office, AI report Part 2, 2025-01-29: <https://www.copyright.gov/newsnet/2025/1060.html>
- *Thaler v. Perlmutter* cert denied, 2026-03-02 (Mayer Brown):
  <https://www.mayerbrown.com/en/insights/publications/2026/03/supreme-court-denies-review-in-ai-authorship-case>
- n8n license FAQ (agency line): <https://docs.n8n.io/n8n-community-license/community-license/license-faq>
- SPDX license list (`FSL-1.1-ALv2`, `BUSL-1.1`, `Elastic-2.0`): <https://spdx.org/licenses/>; BUSL-1.1 text and
  covenants: <https://spdx.org/licenses/BUSL-1.1.html>
- USPTO on descriptive marks: <https://www.uspto.gov/trademarks/additional-guidance-and-resources/possible-grounds-refusal-mark>
- Founder IP assignment guides: WilmerHale Launch, Pillsbury, DLA Piper (2025 to 2026)
- Anthropic Commercial Terms (outputs assigned to the customer): <https://www.anthropic.com/legal/commercial-terms>
