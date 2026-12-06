// Counts product and test lines per area, for the weekly size report (.github/workflows/size-report.yml) and by hand.
//   node app/scripts/size/count.mjs [--format markdown|json] [--top <n>] [--growth-days <n>]
// Run from anywhere inside the repo. It reads the tracked files (`git ls-files`), so build output and node_modules never
// count. A line is a non-blank line, comments included (what scc calls Code plus Comment). Generated files, `.d.ts`
// files and recorded data (classify.mjs says which) are reported apart, never in the product or test totals.
// Growth: the files that grew most in the last N days (default 7, the report's cadence; net lines added), found with `git diff` against the last commit
// before that; the checkout needs the history (fetch-depth: 0).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isSecurityCore, makeClassifier, ratio, showRatio } from './classify.mjs'
import { CORE_RATIO_LIMIT, RATIO_FLOOR, RATIO_LIMIT } from './pr-size.mjs'
import { parseNumstat } from './numstat.mjs'

/** Non-blank lines of a text. */
export const countLines = text => text.split('\n').filter(l => l.trim() !== '').length

/**
 * Totals per area from `files` ([{ path, lines }]). Returns { areas, total, skipped }:
 * areas and total hold { product, test, productFiles, testFiles, ratio }; skipped maps a reason to { files, lines, paths }.
 * bands holds the same lines split by area and by the PR gate's two groups ("core" is the security core, "other" is the
 * rest): a Map keyed `area|core` and `area|other` of { area, group, product, test, ratio }.
 */
export function countFiles(files, classify) {
  const blank = () => ({ product: 0, test: 0, productFiles: 0, testFiles: 0 })
  const areas = new Map()
  const total = blank()
  const skipped = {}
  const bands = new Map()
  for (const { path, lines } of files) {
    const c = classify(path)
    if (c.kind === 'skip') {
      if (c.reason === 'not-code' || c.reason === 'excluded') continue
      const s = (skipped[c.reason] ??= { files: 0, lines: 0, paths: [] })
      s.files += 1
      s.lines += lines
      s.paths.push({ path, lines })
      continue
    }
    const group = isSecurityCore(path) ? 'core' : 'other'
    const band = bands.get(`${c.area}|${group}`) ?? { area: c.area, group, product: 0, test: 0 }
    bands.set(`${c.area}|${group}`, band)
    band[c.kind] += lines
    const a = areas.get(c.area) ?? blank()
    areas.set(c.area, a)
    for (const t of [a, total]) {
      t[c.kind] += lines
      t[`${c.kind}Files`] += 1
    }
  }
  const withRatio = t => ({ ...t, ratio: ratio(t.test, t.product) })
  return { areas: new Map([...areas].map(([k, v]) => [k, withRatio(v)])), total: withRatio(total), skipped, bands: new Map([...bands].map(([k, v]) => [k, withRatio(v)])) }
}

/** The PR gate's advisory limit for a group: 3.0 in the security core and 3.0 elsewhere, kept as two constants. */
export const bandLimit = group => (group === 'core' ? CORE_RATIO_LIMIT : RATIO_LIMIT)

/** 'within' or 'over' the group's limit; under the gate's 50-product-line floor (its ratio never warns there) 'test only' with no product lines, else 'too small'. */
export function bandStatus({ group, product, ratio: r }) {
  if (product === 0) return 'test only'
  if (product < RATIO_FLOOR) return 'too small'
  return r > bandLimit(group) ? 'over' : 'within'
}

/** The files that grew most, from numstat entries: net lines added to product and test files, biggest first. */
export function fastestGrowing(entries, classify, top) {
  return entries
    .map(e => ({ ...e, ...classify(e.path), net: e.added - e.deleted }))
    .filter(e => e.kind !== 'skip' && e.net > 0)
    .sort((a, b) => b.net - a.net || a.path.localeCompare(b.path))
    .slice(0, top)
    .map(e => ({ path: e.path, kind: e.kind, area: e.area, net: e.net }))
}

const num = n => n.toLocaleString('en-US')

export function renderMarkdown({ counts, growth, growthDays, head }) {
  const { areas, total, skipped, bands } = counts
  const out = [`## Repo size${head ? ` at \`${head.slice(0, 12)}\`` : ''}`, '', 'Hand-written code only: non-blank lines of TypeScript and JavaScript in the tree, comments included. Advisory. The PR size gate counts a PR\'s added lines as git does (blank lines included), so its figures are a different unit and aren\'t comparable to these.', '']
  out.push('### Lines per area', '', '| Area | Product | Test | Product files | Test files | Test / product |', '|---|---:|---:|---:|---:|---:|')
  const row = (name, t) => `| ${name} | ${num(t.product)} | ${num(t.test)} | ${num(t.productFiles)} | ${num(t.testFiles)} | ${showRatio(t.ratio)} |`
  for (const [name, t] of [...areas].sort((a, b) => b[1].product + b[1].test - (a[1].product + a[1].test))) out.push(row(name, t))
  out.push(row('**Total**', total), '')
  if (bands) {
    out.push('### Bands per area', '', `The PR gate's advisory limits (${RATIO_LIMIT.toFixed(1)} test lines per product line, ${CORE_RATIO_LIMIT.toFixed(1)} in the security core) read against the tree, one row per area and group. An area under ${RATIO_FLOOR} product lines in a group is too small to judge. Never blocking.`, '', '| Area | Group | Product | Test | Test / product | Limit | Band |', '|---|---|---:|---:|---:|---:|---|')
    for (const b of [...bands.values()].sort((x, y) => x.area.localeCompare(y.area) || x.group.localeCompare(y.group))) {
      out.push(`| ${b.area} | ${b.group === 'core' ? 'security core' : 'other'} | ${num(b.product)} | ${num(b.test)} | ${showRatio(b.ratio)} | ${bandLimit(b.group).toFixed(1)} | ${bandStatus(b)} |`)
    }
    out.push('')
  }
  out.push('### Not counted', '', '| Why | Files | Lines |', '|---|---:|---:|')
  const reasons = Object.entries(skipped)
  if (!reasons.length) out.push('| none | 0 | 0 |')
  for (const [reason, s] of reasons) out.push(`| ${reason} | ${num(s.files)} | ${num(s.lines)} |`)
  const recorded = skipped.attributes?.paths ?? []
  if (recorded.length) out.push('', 'Marked `linguist-generated` in .gitattributes:', ...recorded.map(p => `- \`${p.path}\`: ${num(p.lines)} lines`))
  out.push('')
  out.push(`### Fastest-growing files (net lines added, last ${growthDays} days)`, '')
  if (growth === null) out.push('No commit that old in this checkout, so no growth to show.')
  else if (!growth.length) out.push('No file grew.')
  else out.push('| Lines added | File | Kind |', '|---:|---|---|', ...growth.map(g => `| +${num(g.net)} | \`${g.path}\` | ${g.kind} |`))
  return `${out.join('\n')}\n`
}

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

function parseArgs(argv) {
  const args = { format: 'markdown', top: 20, growthDays: 7 }
  for (let i = 0; i < argv.length; i += 2) {
    const [k, v] = [argv[i], argv[i + 1]]
    if (v === undefined) throw new Error(`${k} needs a value`)
    if (k === '--format' && (v === 'markdown' || v === 'json')) args.format = v
    else if (k === '--top' && /^[1-9]\d*$/.test(v)) args.top = Number(v)
    else if (k === '--growth-days' && /^[1-9]\d*$/.test(v)) args.growthDays = Number(v)
    else throw new Error(`bad argument ${k} ${v}\nusage: node app/scripts/size/count.mjs [--format markdown|json] [--top <n>] [--growth-days <n>]`)
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim()
  const attributes = readFileSync(join(root, '.gitattributes'), 'utf8')
  const classify = makeClassifier(attributes)
  const paths = git(root, ['ls-files', '-z']).split('\0').filter(Boolean)
  const files = paths.map(path => ({ path, lines: classify(path).reason === 'not-code' ? 0 : countLines(readFileSync(join(root, path), 'utf8')) }))
  const counts = countFiles(files, classify)
  const head = git(root, ['rev-parse', 'HEAD']).trim()
  const base = git(root, ['rev-list', '-n', '1', `--before=${args.growthDays} days ago`, 'HEAD']).trim()
  const growth = base ? fastestGrowing(parseNumstat(git(root, ['diff', '--numstat', '-z', '-M', base, 'HEAD'])), classify, args.top) : null
  if (args.format === 'json') {
    console.log(JSON.stringify({ head, areas: Object.fromEntries(counts.areas), total: counts.total, skipped: counts.skipped, bands: Object.fromEntries(counts.bands), growth }, null, 2))
  } else {
    const text = renderMarkdown({ counts, growth, growthDays: args.growthDays, head })
    process.stdout.write(text)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main()
  } catch (e) {
    console.error(`count: ${e.message}`)
    process.exitCode = 1
  }
}
