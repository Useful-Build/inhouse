// The PR size gate, run by ci.yml's pr-gates job (decision 7 of the 2026-12-05 health round; decision 5 for the ratio).
//   BASE=<sha> HEAD=<sha> PR_LABELS=<comma-separated names> node app/scripts/size/pr-size.mjs
// It counts the hand-written product lines the PR changes (added plus deleted; classify.mjs says what is product, test,
// generated or recorded data) and reads them against two limits:
//   over 400  a warning: the PR is hard to review in one sitting
//   over 800  fails, unless the PR carries the `large-pr` label (add it, then re-run the pr-gates job: ci doesn't
//             listen to label events)
// Not counted: generated files, recorded data (.gitattributes), `.d.ts` files, lockfiles and every non-code file, and
// moves (git's rename detection: a pure rename is zero lines, a rename with edits counts only the edits).
// Test lines are shown beside product lines. A test-to-product ratio over 2.0 (3.0 in the security core) is a warning;
// it is undefined, and never warns, when the PR changes no product lines. The ratio never fails the check.
// The summary and the annotations hold numbers only, never file names (a name could carry a workflow command).
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isSecurityCore, makeClassifier, ratio, showRatio } from './classify.mjs'
import { parseNumstat } from './numstat.mjs'

export const SOFT_LIMIT = 400
export const HARD_LIMIT = 800
export const LARGE_PR_LABEL = 'large-pr'
export const RATIO_LIMIT = 2
export const CORE_RATIO_LIMIT = 3

/**
 * Judges a PR from its numstat entries (parseNumstat) and its label names.
 * Returns { product, test, groups, notCounted, moved, level, warnings, failures }.
 * level: 'ok', 'soft' (over 400), 'hard' (over 800, no label, fails) or 'hard-labelled' (over 800 with `large-pr`).
 */
export function judge({ entries, labels = [], classify }) {
  const group = () => ({ product: 0, test: 0 })
  const groups = { core: group(), other: group() }
  const notCounted = { generated: 0, other: 0 }
  let moved = 0
  for (const e of entries) {
    const lines = e.added + e.deleted
    const c = classify(e.path)
    if (c.kind === 'skip') {
      // Generated, recorded and declaration files are named apart; docs, lockfiles and the like go in "other".
      notCounted[c.reason === 'not-code' || c.reason === 'excluded' ? 'other' : 'generated'] += lines
      continue
    }
    if (e.oldPath && lines === 0) {
      moved += 1
      continue
    }
    groups[isSecurityCore(e.path) ? 'core' : 'other'][c.kind] += lines
  }
  const product = groups.core.product + groups.other.product
  const test = groups.core.test + groups.other.test
  const level = product > HARD_LIMIT ? (labels.includes(LARGE_PR_LABEL) ? 'hard-labelled' : 'hard') : product > SOFT_LIMIT ? 'soft' : 'ok'

  const warnings = []
  const failures = []
  if (level === 'soft') warnings.push(`This PR changes ${product} hand-written product lines (soft limit ${SOFT_LIMIT}). Consider splitting it.`)
  if (level === 'hard-labelled') warnings.push(`This PR changes ${product} hand-written product lines (hard limit ${HARD_LIMIT}); the ${LARGE_PR_LABEL} label allows it.`)
  if (level === 'hard') failures.push(`This PR changes ${product} hand-written product lines, over the hard limit of ${HARD_LIMIT}. Split it, or add the ${LARGE_PR_LABEL} label and re-run this job.`)
  for (const [name, g, limit] of [['the security core', groups.core, CORE_RATIO_LIMIT], ['everything else', groups.other, RATIO_LIMIT]]) {
    const r = ratio(g.test, g.product)
    if (r !== null && r > limit) warnings.push(`Test lines are ${showRatio(r)} times product lines in ${name} (${g.test} test, ${g.product} product; advisory limit ${limit.toFixed(1)}).`)
  }
  return { product, test, groups, notCounted, moved, level, warnings, failures }
}

/** The result as Markdown for the job summary. Numbers only. */
export function renderSummary(result) {
  const { product, test, groups, notCounted, moved, level } = result
  const row = (name, p, t) => `| ${name} | ${p} | ${t} | ${showRatio(ratio(t, p))} |`
  const status = { ok: 'within the limits', soft: `over the soft limit of ${SOFT_LIMIT}`, hard: `over the hard limit of ${HARD_LIMIT}: fails`, 'hard-labelled': `over the hard limit of ${HARD_LIMIT}, allowed by the ${LARGE_PR_LABEL} label` }[level]
  return [
    `### PR size: ${product} product lines, ${status}`,
    '',
    'Hand-written lines changed (added plus deleted). Soft limit 400, hard limit 800 (fails without the `large-pr` label).',
    '',
    '| | Product | Test | Test / product |',
    '|---|---:|---:|---:|',
    row('All', product, test),
    row('Security core', groups.core.product, groups.core.test),
    row('Everything else', groups.other.product, groups.other.test),
    '',
    `Not counted: ${notCounted.generated} lines in generated and recorded files, ${notCounted.other} in other files (documents, lockfiles, data), ${moved} moved without edits.`,
    '',
    ...result.warnings.map(w => `- Warning: ${w}`),
    ...result.failures.map(f => `- Failed: ${f}`),
    '',
  ].join('\n')
}

const FULL_SHA = /^[0-9a-f]{40}$/

function main() {
  const { BASE, HEAD, PR_LABELS = '', GITHUB_STEP_SUMMARY } = process.env
  if (!FULL_SHA.test(BASE ?? '') || !FULL_SHA.test(HEAD ?? '')) throw new Error('BASE and HEAD must be full commit SHAs')
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const classify = makeClassifier(readFileSync(new URL('../../../.gitattributes', import.meta.url), 'utf8'))
  const diff = execFileSync('git', ['-c', 'core.quotepath=off', 'diff', '--numstat', '-z', '-M', `${BASE}...${HEAD}`], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const result = judge({ entries: parseNumstat(diff), labels: PR_LABELS.split(',').map(l => l.trim()).filter(Boolean), classify })
  const text = renderSummary(result)
  console.log(text)
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${text}\n`)
  for (const w of result.warnings) console.log(`::warning title=PR size::${w}`)
  for (const f of result.failures) console.log(`::error title=PR size::${f}`)
  return result.failures.length ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main()
  } catch (e) {
    console.error(`::error title=PR size crashed::${String(e?.message ?? e).split('\n')[0]}`)
    process.exitCode = 2
  }
}
