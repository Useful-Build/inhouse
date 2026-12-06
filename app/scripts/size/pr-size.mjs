// The PR size gate, run by ci.yml's pr-gates job (decision 7 of the 2026-12-05 health round; decision 5 for the ratio).
//   BASE=<sha> HEAD=<sha> PR_LABELS='["name", ...]' node app/scripts/size/pr-size.mjs
// It counts the hand-written product lines the PR adds (classify.mjs says what is product, test, or generated and
// recorded data) and reads them against two limits:
//   over 400  a warning: the PR is hard to review in one sitting
//   over 800  fails, unless the PR carries the `large-pr` label (add it, then re-run the pr-gates job: ci doesn't
//             listen to label events)
// Only added lines count: an edit shows up as the lines it adds, so everything a reviewer has to read is counted, and a
// pure deletion is free. Deleted lines are shown in their own column. Not counted: generated and recorded files
// (.gitattributes, read from the BASE commit so a PR can't hide its own lines by marking them), lockfiles and every other
// non-code file, and moves (git's rename detection: a pure rename is zero lines, a rename with edits counts the edits).
// Test lines are shown beside product lines. A test-to-product ratio over 3.0 (in the security core and elsewhere) is a warning
// when that side adds at least 50 product lines; below that, or with no product lines, it never warns (and shows as
// undefined when there are none). The ratio never fails the check.
// Units: lines are git's added lines (blank lines included). The weekly report (count.mjs) counts non-blank lines in the
// tree, so its totals and this gate's numbers are different figures and aren't to be compared.
// The summary and the annotations hold numbers only, never file names (a name could carry a workflow command).
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isSecurityCore, makeClassifier, ratio, showRatio } from './classify.mjs'
import { parseNumstat } from './numstat.mjs'

export const SOFT_LIMIT = 400
export const HARD_LIMIT = 800
export const LARGE_PR_LABEL = 'large-pr'
export const RATIO_LIMIT = 3
export const CORE_RATIO_LIMIT = 3
/** A side needs at least this many added product lines before its ratio can warn. */
export const RATIO_FLOOR = 50

/**
 * Judges a PR from its numstat entries (parseNumstat) and its label names.
 * Returns { product, test, groups, notCounted, moved, level, warnings, failures }; `product` and `test` are added lines,
 * and each group also holds the deleted lines (productDeleted, testDeleted).
 * level: 'ok', 'soft' (over 400), 'hard' (over 800, no label, fails) or 'hard-labelled' (over 800 with `large-pr`).
 */
export function judge({ entries, labels = [], classify }) {
  const group = () => ({ product: 0, test: 0, productDeleted: 0, testDeleted: 0 })
  const groups = { core: group(), other: group() }
  const notCounted = { generated: 0, other: 0 }
  let moved = 0
  for (const e of entries) {
    const c = classify(e.path)
    if (c.kind === 'skip') {
      // Generated and recorded files are named apart; docs, lockfiles and the like go in "other".
      notCounted[c.reason === 'attributes' ? 'generated' : 'other'] += e.added + e.deleted
      continue
    }
    if (e.oldPath && e.added + e.deleted === 0) {
      moved += 1
      continue
    }
    const g = groups[isSecurityCore(e.path) ? 'core' : 'other']
    g[c.kind] += e.added
    g[`${c.kind}Deleted`] += e.deleted
  }
  const sum = key => groups.core[key] + groups.other[key]
  const [product, test] = [sum('product'), sum('test')]
  const level = product > HARD_LIMIT ? (labels.includes(LARGE_PR_LABEL) ? 'hard-labelled' : 'hard') : product > SOFT_LIMIT ? 'soft' : 'ok'

  const warnings = []
  const failures = []
  if (level === 'soft') warnings.push(`This PR adds ${product} hand-written product lines (soft limit ${SOFT_LIMIT}). Consider splitting it.`)
  if (level === 'hard-labelled') warnings.push(`This PR adds ${product} hand-written product lines (hard limit ${HARD_LIMIT}); the ${LARGE_PR_LABEL} label allows it.`)
  if (level === 'hard') failures.push(`This PR adds ${product} hand-written product lines, over the hard limit of ${HARD_LIMIT}. Split it, or add the ${LARGE_PR_LABEL} label and re-run this job.`)
  for (const [name, g, limit] of [['the security core', groups.core, CORE_RATIO_LIMIT], ['everything else', groups.other, RATIO_LIMIT]]) {
    const r = ratio(g.test, g.product)
    if (g.product >= RATIO_FLOOR && r > limit) warnings.push(`Test lines are ${showRatio(r)} times product lines in ${name} (${g.test} test, ${g.product} product added; advisory limit ${limit.toFixed(1)}).`)
  }
  return { product, test, groups, notCounted, moved, level, warnings, failures }
}

/** The result as Markdown for the job summary. Numbers only. */
export function renderSummary(result) {
  const { product, test, groups, notCounted, moved, level } = result
  const row = (name, g) => `| ${name} | ${g.product} | ${g.productDeleted} | ${g.test} | ${g.testDeleted} | ${showRatio(ratio(g.test, g.product))} |`
  const all = { product, test, productDeleted: groups.core.productDeleted + groups.other.productDeleted, testDeleted: groups.core.testDeleted + groups.other.testDeleted }
  const status = { ok: 'within the limits', soft: `over the soft limit of ${SOFT_LIMIT}`, hard: `over the hard limit of ${HARD_LIMIT}: fails`, 'hard-labelled': `over the hard limit of ${HARD_LIMIT}, allowed by the ${LARGE_PR_LABEL} label` }[level]
  return [
    `### PR size: ${product} product lines added, ${status}`,
    '',
    `Hand-written lines, as git counts them (added lines include blank ones). Only added product lines count against the limits: soft ${SOFT_LIMIT}, hard ${HARD_LIMIT} (fails without the \`large-pr\` label). Deleted lines are shown, not counted. The ratio is test added over product added, and warns only from ${RATIO_FLOOR} product lines.`,
    '',
    '| | Product added | Product deleted | Test added | Test deleted | Test / product |',
    '|---|---:|---:|---:|---:|---:|',
    row('All', all),
    row('Security core', groups.core),
    row('Everything else', groups.other),
    '',
    `Not counted: ${notCounted.generated} lines in generated and recorded files, ${notCounted.other} in other files (documents, lockfiles, data), ${moved} moved without edits.`,
    '',
    ...result.warnings.map(w => `- Warning: ${w}`),
    ...result.failures.map(f => `- Failed: ${f}`),
    '',
  ].join('\n')
}

/** PR_LABELS: a JSON array of label names (never split on a separator: a label may contain any character). */
export function parseLabels(text) {
  let labels
  try {
    labels = JSON.parse(text ?? '')
  } catch {
    throw new Error('PR_LABELS must be a JSON array of label names')
  }
  if (!Array.isArray(labels) || labels.some(l => typeof l !== 'string')) throw new Error('PR_LABELS must be a JSON array of label names')
  return labels
}

const FULL_SHA = /^[0-9a-f]{40}$/
const git = (root, args) => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

/**
 * The .gitattributes at the base commit: the rules the PR is judged by are the ones already merged, never the PR's own.
 * Empty only when the base has no .gitattributes; any other git failure (a bad commit, a broken repo) throws.
 */
export function attributesAtBase(root, base) {
  if (!FULL_SHA.test(base ?? '')) throw new Error('BASE must be a full commit SHA')
  const listed = git(root, ['ls-tree', '--name-only', base, '--', '.gitattributes']).trim()
  if (listed === '') return ''
  if (listed !== '.gitattributes') throw new Error(`unexpected ls-tree output ${JSON.stringify(listed.slice(0, 80))}`)
  return git(root, ['show', `${base}:.gitattributes`])
}

/** Judges the PR between two commits of the repo at `root`. */
export function run({ root, base, head, labels }) {
  if (!FULL_SHA.test(head ?? '')) throw new Error('HEAD must be a full commit SHA')
  const classify = makeClassifier(attributesAtBase(root, base))
  const entries = parseNumstat(git(root, ['diff', '--numstat', '-z', '-M', `${base}...${head}`]))
  return judge({ entries, labels, classify })
}

function main() {
  const { BASE, HEAD, PR_LABELS, GITHUB_STEP_SUMMARY } = process.env
  const result = run({ root: fileURLToPath(new URL('../../../', import.meta.url)), base: BASE, head: HEAD, labels: parseLabels(PR_LABELS) })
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
