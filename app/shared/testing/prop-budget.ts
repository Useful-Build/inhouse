// The property budget: every named property tier's run count, in one place, and how a
// run resolves it. Pure (no Vitest import): vitest.config.ts reads it to check the mode and print the resolved table at
// the start of every run, and shared/testing/prop-runs.ts gives a test its count with `runs(tier)`.
//
// The mode comes from the environment (vitest.config.ts reads it once and hands it to every project):
//   - nothing set: the PR and merge-queue counts (`pr` below, exactly the counts the files held before the resolver);
//   - PROP_TIER=deep, PROP_SHARE=k/n: the deep tier (deep.yml), one of n shares, each on its own seed. A tier's share is
//     its PR count or DEEP_DRAWS / n, the larger, so n shares draw at least DEEP_DRAWS in all and no share runs a property
//     past the count its test's timeout was set for. n is 10 or more (DEEP_MIN_SHARES): a property with no count of its
//     own draws fast-check's default 100 a share, and nothing raises that (build-support/prop-seed.ts sets no global
//     count), so fewer shares would draw it under DEEP_DRAWS. A `deep: 'same'` tier keeps its PR count per share
//     (the answer-link campaigns, deep "as today"; the grids, deep "priced per grid first");
//   - VITE_PROP_RUNS=n: the compatibility path for the variable 16 files read before (app/README.md, targeted.yml's
//     prop_runs). Each tier keeps the meaning its file gave it: `override` runs n, `floor` runs n or its PR count, the
//     larger, and `ignore` keeps its PR count (the outbox, jobs and batch properties never read it). n >= 1000 is also
//     the deep tier's timed checks' switch (shared/testing/wall-clock.ts).
// The seed is vitest.config.ts's too (PROP_SEED, or VITE_PROP_SEED, the old name): every run has one and prints it.
// Lowering a PR count is a change to `pr` below and nothing else; its rollback is this file.

/** The draws each property gets in the deep tier, across its shares. */
export const DEEP_DRAWS = 1000
/** fast-check's own count for a property that sets none. */
export const FC_DEFAULT_RUNS = 100
/** The fewest shares the deep tier runs in: at fast-check's default count a share, they draw DEEP_DRAWS. */
export const DEEP_MIN_SHARES = DEEP_DRAWS / FC_DEFAULT_RUNS

export type EnvRule = 'override' | 'floor' | 'ignore'
export interface Tier {
  /** The PR and merge-queue count. */
  pr: number
  /** What VITE_PROP_RUNS does to it. */
  env: EnvRule
  /** `share`: max(pr, DEEP_DRAWS / n) per deep share. `same`: the PR count per share. */
  deep: 'share' | 'same'
  /** The properties that run it. */
  where: string
}

export const TIERS = {
  // Plan §2.6's rows (the heavy storage properties, about 53% of the unit job's file time).
  'write-safety.main': { pr: 400, env: 'ignore', deep: 'share', where: 'server/outbox/write-safety.property.test.ts W1 to W7' },
  'write-safety.send-path': { pr: 300, env: 'ignore', deep: 'share', where: 'server/outbox/write-safety.property.test.ts W1 to W7 on the send path' },
  'write-safety.m3': { pr: 300, env: 'ignore', deep: 'share', where: 'server/outbox/write-safety.m3.property.test.ts M3 W1 to W9' },
  'write-safety.scripts': { pr: 80, env: 'ignore', deep: 'share', where: 'server/outbox/write-safety.m3.property.test.ts scripts W1 to W11' },
  'write-safety.batch-send': { pr: 300, env: 'ignore', deep: 'share', where: 'server/outbox/write-safety.batch-send.property.test.ts M3 batch send path' },
  'write-safety.rare': { pr: 150, env: 'ignore', deep: 'share', where: 'server/outbox/write-safety.batch-send.property.test.ts #597 rare paths' },
  'outbox': { pr: 300, env: 'ignore', deep: 'share', where: 'server/outbox/outbox.property.test.ts every kind of step' },
  'outbox.send-path': { pr: 300, env: 'ignore', deep: 'share', where: 'server/outbox/outbox.property.test.ts the send path' },
  'outbox.group': { pr: 150, env: 'ignore', deep: 'share', where: 'server/outbox/group/group.property.test.ts' },
  'jobs': { pr: 150, env: 'ignore', deep: 'share', where: 'server/do/brand-agent/jobs/jobs.property.test.ts' },
  'batch': { pr: 200, env: 'ignore', deep: 'share', where: 'server/outbox/batch/batch.property.test.ts' },
  'answer-links.render': { pr: 3000, env: 'floor', deep: 'same', where: 'src/screens/chat/answer-links.render.test.ts rounds 3 and 4' },
  'answer-links.parser': { pr: 2000, env: 'floor', deep: 'same', where: 'shared/answer-links.test.ts' },
  // The files that read VITE_PROP_RUNS before, each at the default it had.
  'answer-links.route': { pr: 40, env: 'floor', deep: 'share', where: 'server/egress/answer-links.property.test.ts' },
  'grid': { pr: 2, env: 'override', deep: 'same', where: 'server/egress/{taint,taint-files,arg-guard}.property.test.ts, per grid cell (multiplied inside the files)' },
  'fold': { pr: 1000, env: 'override', deep: 'share', where: 'server/people/fold.property.test.ts' },
  'tool-search': { pr: 40, env: 'override', deep: 'share', where: 'server/mcp/tools/{library/{tools,delete},team/member-find}.test.ts' },
  'default': { pr: 100, env: 'override', deep: 'share', where: 'server/activity/{checks,render}.test.ts, server/api/library.test.ts, server/questions/connect.test.ts, src/state/session.property.test.ts, src/state/chat-snapshot.test.ts, src/breadcrumbs.property.test.ts, src/agent/contract/agent.contract.test.ts, server/do/brand-agent/start-parallel.property.test.ts, server/do/brand-agent/admit-model.property.test.ts, server/do/brand-agent/prompt-copy.test.ts, server/egress/hub.test.ts (the turn cache), server/egress/hub-preload.test.ts, server/egress/store-delta.test.ts, server/egress/store-chunks.test.ts, shared/taint/trim-trailing.property.test.ts, src/screens/chat/markdown/figure-estimate.test.ts, server/do/brand-agent/helper-name.property.test.ts, src/screens/chat/view.test.ts (the helpers property), server/api/tool-connections/draft-about.test.ts (the about draft check), src/state/store-live.late-cards.test.ts (the threads an approvals notice reads), server/files-io/range.property.test.ts, server/egress/media.property.test.ts, server/egress/count-answers.property.test.ts, server/today/fixes.property.test.ts, server/routines/retry.test.ts (any order), server/today/fix-result.property.test.ts, server/outbox/batch/change-versions.property.test.ts, server/results/results.property.test.ts, src/screens/results/words.property.test.ts, server/routines/first-check.test.ts (any order), server/today/rules.test.ts, shared/contract/today-reasons.test.ts, server/outbox/like.property.test.ts, server/stock/orders.test.ts (one approval), server/do/brand-agent/reload.property.test.ts, server/egress/search-cap.test.ts, src/agent/http/answers-in-any-order.property.test.ts (each list)' },
} as const satisfies Record<string, Tier>

export type TierName = keyof typeof TIERS

export interface PropMode {
  tier: 'pr' | 'deep'
  /** The deep tier's share: k of n (1 of 1 outside it). */
  share: { k: number; n: number }
  /** VITE_PROP_RUNS, when set. */
  envRuns: number | null
}

/** The run's mode from its environment. Throws on anything it can't read, so a mistyped tier never runs the PR counts. */
export function readPropMode(env: Record<string, string | undefined>): PropMode {
  const tier = env.PROP_TIER || 'pr'
  if (tier !== 'pr' && tier !== 'deep') throw new Error(`PROP_TIER must be pr or deep; got ${JSON.stringify(tier)}`)
  const rawShare = env.PROP_SHARE || ''
  if (rawShare && tier !== 'deep') throw new Error('PROP_SHARE is for the deep tier (PROP_TIER=deep)')
  const m = /^([1-9][0-9]?)\/([1-9][0-9]?)$/.exec(rawShare || '1/1')
  const share = m ? { k: Number(m[1]), n: Number(m[2]) } : null
  if (!share || share.k > share.n) throw new Error(`PROP_SHARE must be k/n with 1 <= k <= n <= 99; got ${JSON.stringify(rawShare)}`)
  const rawRuns = env.VITE_PROP_RUNS || ''
  if (rawRuns && !/^[1-9][0-9]{0,4}$/.test(rawRuns)) throw new Error(`VITE_PROP_RUNS must be 1 to 99999; got ${JSON.stringify(rawRuns)}`)
  if (rawRuns && tier === 'deep') throw new Error('VITE_PROP_RUNS and PROP_TIER=deep are two budgets: set one')
  if (tier === 'deep' && share.n < DEEP_MIN_SHARES) {
    throw new Error(`the deep tier runs in ${DEEP_MIN_SHARES} shares or more (PROP_SHARE=k/n, n >= ${DEEP_MIN_SHARES}): a property with no count of its own draws ${FC_DEFAULT_RUNS} a share; got ${JSON.stringify(rawShare || '1/1')}`)
  }
  return { tier, share, envRuns: rawRuns ? Number(rawRuns) : null }
}

/** A tier's run count in this mode. */
export function resolveRuns(name: TierName, mode: PropMode): number {
  const t: Tier = TIERS[name]
  if (!t) throw new Error(`no property tier ${JSON.stringify(name)} (shared/testing/prop-budget.ts)`)
  if (mode.envRuns !== null) return t.env === 'override' ? mode.envRuns : t.env === 'floor' ? Math.max(mode.envRuns, t.pr) : t.pr
  if (mode.tier === 'deep') return t.deep === 'same' ? t.pr : Math.max(t.pr, Math.ceil(DEEP_DRAWS / mode.share.n))
  return t.pr
}

/**
 * A random floor on what a property reached, calibrated at `calibratedRuns`: scaled to `runs` and asserted in the deep
 * tier or at the calibrated count and above. Below it (a PR count lowered) the fixed examples beside the
 * property hold each path instead, and a floor on a small sample would only flake. `null`: don't assert.
 */
export function floorAt(floor: number, calibratedRuns: number, runs: number, mode: PropMode): number | null {
  return mode.tier === 'deep' || runs >= calibratedRuns ? (floor * runs) / calibratedRuns : null
}

/** The mode in words, for the line every run prints. */
export function describeMode(mode: PropMode): string {
  if (mode.envRuns !== null) return `VITE_PROP_RUNS=${mode.envRuns}`
  return mode.tier === 'deep' ? `deep tier, share ${mode.share.k} of ${mode.share.n}` : 'PR and merge-queue counts'
}

/** Every tier's resolved count in this mode, one line each. */
export function budgetLines(mode: PropMode): string[] {
  return (Object.keys(TIERS) as TierName[]).map(name => `  ${name.padEnd(24)} ${String(resolveRuns(name, mode)).padStart(5)}  ${TIERS[name].where}`)
}
