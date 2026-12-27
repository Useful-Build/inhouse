# Brief: classify past bug fixes, find the guardrail that would really have caught each one

Repo: Inhouse (React 19 app + Cloudflare Worker, Durable Objects, D1, R2, a container runner, a connector hub). Code is under `app/`. You may read it. Read only: no edits in the repo, no git writes, no servers, no test runs, no other agents.

Your batch file holds about 50 digests. Each is one merged fix PR: title, start of its body, files, new test titles, and the app code diff (`-` lines are the code WITH the bug, `+` lines the fix). Read the whole batch file (in parts).

What we want to know, for each PR: **what general, automatic check would have failed on the code BEFORE the fix, without anyone knowing this bug in advance?**

We already replayed these on every PR, and they catch almost nothing here: all oxlint built-in rules, type-aware lint rules (floating promises, exhaustive switch and so on), stricter TypeScript flags. So don't answer "a lint rule" out of habit. Say `static` only if you can quote the exact pre-fix line it would match and the pattern is general and low-noise.

Better answers are usually **structural tests** that list every X in the code and assert a property of each (every table column is classified for export, every API answer tolerates an extra field, every status value has a label, every route/tool/kind has an entry in each lookup, every config file agrees on Y, every screen in every state has no overflow at 1100 px, every write shows its failure), **property or state-machine tests** (any order of events gives the same final state, any retry sends once), or **a test in the real runtime**. If only the example regression test the fix added would catch it, say `example-only`. Be honest: many will be.

Write one JSON object per line to your output file (JSONL, no wrapper), one line per PR in the batch, fields:

- `pr`: number
- `kind`: `product-bug` | `flaky-test` | `test-harness` | `ci-infra` | `tooling` | `prompt-eval` | `docs` | `not-a-bug` (feature or cleanup work titled "fix")
- `class`: one of `stale-async` (an answer or effect lands after things moved on, races, wrong order), `missing-ui-state` (empty, loading, error, offline or not-connected state has no or wrong UI), `failure-hidden` (a failed or partial action looks fine, or an error is swallowed), `contract-drift` (client, server, stored data or deploy skew disagree on a shape), `enum-gap` (a new or rare kind, status or code isn't handled in every place), `privacy-scope` (data reaches the wrong person), `trust-boundary` (auth, injection, untrusted input), `sql` (order, plan, limits, migration, restore), `do-lifecycle` (eviction, hibernation, alarms, isolate memory, concurrency in a Durable Object), `unbounded` (no deadline, no cap, slow growth), `platform-trap` (workerd, R2, RPC, CSP or browser behaves unlike the test), `layout`, `a11y-focus`, `copy`, `number-date-format`, `parse-encode` (regex, unicode, markdown, encoding), `idempotency` (double send, retry, dedupe), `config-parity` (wrangler, CI, Docker, env, build flavours disagree), `vendor-surprise` (Shopify, Slack, an MCP server or a model answers in a way nobody assumed), `test-timing`, `test-shared-state`, `test-wrong-assumption`, `prompt-behaviour`, `perf`, `unwired` (built but not connected), or `other:<short-slug>`
- `cause`: root cause in 25 words or fewer, concrete
- `layer`: `static` | `types` | `structural-test` | `property-test` | `real-runtime` | `browser-sweep` | `example-only` | `none`
- `guard`: the general check in 40 words or fewer: what it lists, what it asserts. Empty for `example-only` or `none`
- `evidence`: the pre-fix line it would match, or the exact input or state it would generate that fails (30 words or fewer). Empty if none
- `reach`: how many other places in this code the same check would protect: `one`, `few`, `many`
- `noise`: `low` | `medium` | `high` (false alarms you'd expect)
- `sure`: 0 to 1, how sure you are the check would have fired on the pre-fix code

Rules: judge from the diff, not the title. Where a PR fixes several bugs, take the biggest and put `"multi": true`. Never invent evidence: if you can't point at it, use `example-only`. Use the same `guard` wording when two PRs in your batch need the same check, so they can be counted.

When done, check the file has one valid line per PR (`wc -l`, `jq -c . file > /dev/null`). Your final message (150 words at most): the counts per `layer`, then the 5 general checks from your batch that would have caught the most PRs, each with its PR numbers.
