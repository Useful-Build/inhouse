// The property sites the property budget (shared/testing/prop-budget.ts) doesn't reach: #968's review, CH-31.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ROOTS } from './deep-checks.mjs'

/**
 * Every property site that fixes its own count under 100 (`numRuns: <n>`, a literal), by file and count, in the unit
 * run's test files (vitest.config.ts's two projects: the folders deep-checks.mjs scans). The budget's tiers don't
 * reach them, so the deep tier runs each at its own count in each of its 10 shares, under 1,000 in all (deep.yml's
 * header, VERIFY.md). Moving them onto a tier is PR-5 (CH-31); until then the list is pinned, so a new one is seen,
 * and one moved off the list moves its pin. scripts/gate/ is left out: its `numRuns:` are text in the lanes check's
 * sample diffs, not counts.
 */
const FIXED_UNDER_100 = {
  'build-support/prop-seed.test.ts': 2,
  'evals/morning-check/remote.test.ts': 1,
  'ops/backup/encoding.test.ts': 2,
  'ops/backup/reconcile/differential.test.ts': 1,
  'ops/backup/refusals.test.ts': 1,
  'ops/backup/round-trip.test.ts': 1,
  'ops/coverage/chat-watch-connectors/person-deletion.test.ts': 1,
  'ops/delete/person.test.ts': 1,
  'ops/export/export.test.ts': 3,
  'ops/retention/retention.test.ts': 2,
  'server/api/activity-bell.test.ts': 3,
  'server/api/audit.test.ts': 1,
  'server/api/grants.test.ts': 1,
  'server/api/members.test.ts': 2,
  'server/api/photo.test.ts': 1,
  'server/api/settings.test.ts': 4,
  'server/api/tool-connections/credential.property.test.ts': 1,
  'server/brand-skills/skill-caps.property.test.ts': 1,
  'server/db/grants.test.ts': 1,
  'server/db/members.test.ts': 3,
  'server/do/brand-agent/core-order.test.ts': 1,
  'server/do/brand-agent/core.test.ts': 1,
  'server/do/brand-agent/gate.test.ts': 1,
  'server/do/brand-agent/sockets.test.ts': 1,
  'server/do/brand-agent/tokens.test.ts': 1,
  'server/do/brand-agent/typed-links.test.ts': 1,
  'server/do/runner/pool.test.ts': 1,
  'server/egress/files.test.ts': 1,
  'server/egress/hub.test.ts': 1,
  'server/egress/routes.test.ts': 1,
  'server/mcp/isolation.test.ts': 1,
  'server/mcp/search-stemming.test.ts': 2,
  'server/mcp/tools/memory/store-approval.test.ts': 1,
  'server/notify-slack/send.test.ts': 1,
  'server/outbox/mcp-writes-halves.property.test.ts': 3,
  'server/outbox/members-approve.property.test.ts': 1,
  'server/outbox/restore-hold.test.ts': 1,
  'server/outbox/write-safety.property.test.ts': 2,
  'server/permissions/claim-guard.property.test.ts': 1,
  'server/permissions/grants.test.ts': 1,
  'server/permissions/limits.property.test.ts': 6,
  'server/routines/one-run.test.ts': 2,
  'server/routines/slots.more-days.test.ts': 3,
  'server/routines/slots.times.test.ts': 2,
  'server/seed/seed.test.ts': 1,
  // checkTimeBoxed's own tests (#957): the helper's counts, set small to test the box, not the system.
  'server/testing/time-boxed.test.ts': 3,
  'server/usage/ledger.property.test.ts': 2,
  'src/agent/contract/targets/real/watch.live.test.ts': 1,
  'src/agent/http/client.test.ts': 1,
  'src/agent/http/skills.test.ts': 2,
  'src/screens/chat/markdown/diagram.property.test.ts': 2,
  'src/screens/chat/markdown/streamed.property.test.ts': 3,
  'src/screens/chat/reveal.test.ts': 1,
}

const APP = fileURLToPath(new URL('..', import.meta.url))

function fixedUnder100() {
  const found = {}
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name)
      if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p); continue }
      if (!/\.test\.(ts|tsx|mjs)$/.test(name)) continue
      const file = path.relative(APP, p).split(path.sep).join('/')
      if (file.startsWith('scripts/gate/')) continue
      const n = [...readFileSync(p, 'utf8').matchAll(/\bnumRuns:\s*([0-9][0-9_]*)\b/g)].filter(m => Number(m[1].replace(/_/g, '')) < 100).length
      if (n) found[file] = n
    }
  }
  for (const root of ROOTS) walk(path.join(APP, root))
  return found
}

describe('the property sites the budget doesn\'t reach (#968 review, CH-31)', () => {
  it('every literal numRuns under 100 in a unit test file is on the pinned list, by count', () => {
    expect(fixedUnder100()).toEqual(FIXED_UNDER_100)
  })
})
