#!/usr/bin/env node
// The e2e shards, balanced by measured time. Playwright's --shard splits by test count, and the demo suite's tests vary
// from under a second to a minute, so the four count-split shards ran 6 to 15 minutes. This script gives each shard a
// list of equal estimated time instead, from the per-test durations of the newest passed merge-queue ci run, and each
// shard runs its list with --test-list.
//
// ci.yml's flow:
//   1. the `timings` job (once per run, so every shard reads the same numbers):
//        source --out <timings>          finds the newest passed merge_group ci.yml run whose playwright-shard-*
//                                        artifacts are still there; prints run=<id> to $GITHUB_OUTPUT, or run= and
//                                        writes a timings file that says why there are none
//        durations <dir> --run <id> --out <timings>
//                                        every report.json under <dir> (that run's e2e and test-build artifacts), as per-test ms
//   2. each `e2e (n/N)` job (N is the matrix's size, strategy.job-total), from the same timings and its own
//      `playwright test --list --reporter=json`:
//        plan --shard <n> --of <N> --timings <timings> --listed <list.json> --out <dir>
//                                        writes every shard's list (<dir>/shard-<k>.txt, --test-list format) and this
//                                        shard's ids (<dir>/inventory-<n>.json, for test-inventory.mjs check after the
//                                        run); prints list=<file> to $GITHUB_OUTPUT. Fails when the lists' union isn't
//                                        exactly the listed tests, each once, or a line would select another test too.
//                                        With no timings it prints a ::warning:: and list= (the job falls back to --shard).
//                                        --by file (the test-build legs): each shard is a run of whole spec files in
//                                        the order they run in, since those tests share their leg's one database.
// Same inputs, same lists: the order is fixed (longest first, ties by id) and each test goes to the least loaded shard
// (the lowest index on a tie). A test the timings don't have (new since that run) counts as the mean of those they do,
// so new tests spread across the shards by count.
// Env: GITHUB_REPOSITORY, GITHUB_TOKEN (actions: read), GITHUB_API_URL, GITHUB_OUTPUT.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { args, UsageError } from './test-inventory.mjs'

export const TIMINGS_FORMAT = 'e2e-timings/1'
const INVENTORY_FORMAT = 'test-inventory/1'

/**
 * Every test in a Playwright JSON report (a run's, or `--list`'s), in report order: project, file, title path, ms, and
 * the spec file that registers it (`specFile`). `file` is where the test is written, which for a test made by a shared
 * helper (a `*.ts` that a spec imports and calls) is the helper, not the spec.
 */
export function testsOf(report) {
  if (!Array.isArray(report?.suites)) throw new UsageError('not a Playwright JSON report')
  const tests = []
  let specFile
  const walk = (suite, file, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const ms = (t.results ?? []).reduce((sum, r) => sum + (r.duration ?? 0), 0)
        tests.push({ project: t.projectName, file: spec.file ?? file, specFile, titles: [...titles, spec.title], ms })
      }
    }
    // An anonymous describe has an empty title, which Playwright's title path (and so --test-list) leaves out.
    for (const child of suite.suites ?? []) walk(child, child.file ?? file, child.title ? [...titles, child.title] : titles)
  }
  for (const fileSuite of report.suites) {
    specFile = fileSuite.file
    walk(fileSuite, fileSuite.file, [])
  }
  return tests
}

export const keyOf = t => JSON.stringify([t.project, t.file, ...t.titles])

const lineFor = (project, file, titles) => {
  const parts = [file, ...titles]
  if (parts.some(p => !p || p.includes('›') || p !== p.trim()) || !project || /[[\]›]/.test(project)) return null
  return `[${project}] › ${parts.join(' › ')}`
}

/** A test as a --test-list line, or null when Playwright couldn't read it back as written (it splits on › and trims). */
export const lineOf = t => lineFor(t.project, t.file, t.titles)

/**
 * The line that makes Playwright load a helper-made test's spec file, or null for a test written in its spec. A test
 * list loads only the files its lines name, and matches a test by the file it's written in, so the helper's line alone
 * selects a test in a file that never loads. This line names the spec with the test's own title path: it selects no
 * test (the spec can't hold a second test of that title path; the guard checks it) and loads the file.
 */
export const loaderOf = t => (t.specFile && t.specFile !== t.file ? lineFor(t.project, t.specFile, t.titles) : null)

/** A shard's --test-list: each test's line, and the loader lines its helper-made tests need, once each. */
export const listOf = tests => [...new Set(tests.flatMap(t => [lineOf(t), loaderOf(t)].filter(Boolean)))]

/** How many of `tests` a --test-list line selects: Playwright matches the project, the file and a title-path prefix. */
export function selects(line, tests) {
  const [project, file, ...titles] = line.split('›').map(s => s.trim())
  const p = project.slice(1, -1)
  return tests.filter(t => t.project === p && t.file === file && titles.length <= t.titles.length && titles.every((x, i) => t.titles[i] === x)).length
}

/** Each test with its estimated ms. `timings` maps keyOf to ms; a test without one counts as the mean of the others. */
function estimate(tests, timings) {
  const known = tests.map(t => timings[keyOf(t)]).filter(ms => typeof ms === 'number')
  const mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1
  return tests.map(t => {
    const ms = timings[keyOf(t)]
    return { test: t, key: keyOf(t), ms: typeof ms === 'number' ? ms : mean, isNew: typeof ms !== 'number' }
  })
}

/** `of` lists of near-equal estimated ms. */
export function balance(tests, timings, of) {
  const items = estimate(tests, timings)
  items.sort((a, b) => b.ms - a.ms || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const shards = Array.from({ length: of }, () => ({ ms: 0, tests: [], fresh: 0 }))
  for (const item of items) {
    const s = shards.reduce((min, x) => (x.ms < min.ms ? x : min))
    s.ms += item.ms
    s.tests.push(item.test)
    if (item.isNew) s.fresh++
  }
  return shards
}

/**
 * `of` runs of whole spec files, in listed order, whose longest estimated ms is the least it can be. For tests that
 * share a database: a file's tests stay together, and the files of a run keep the order they have in the whole suite.
 */
export function balanceFiles(tests, timings, of) {
  const byFile = new Map()
  for (const item of estimate(tests, timings)) {
    const f = byFile.get(item.test.specFile) ?? { ms: 0, tests: [], fresh: 0 }
    f.ms += item.ms
    f.tests.push(item.test)
    if (item.isNew) f.fresh++
    byFile.set(item.test.specFile, f)
  }
  const files = [...byFile.values()]
  if (files.length < of) throw new UsageError(`${files.length} spec file(s) can't fill ${of} shards`)
  const total = (from, to) => files.slice(from, to).reduce((sum, f) => sum + f.ms, 0)
  // best[i]: the first i + 1 files in k runs, as the longest run's ms and where each later run starts.
  let best = files.map((_, i) => ({ ms: total(0, i + 1), starts: [0] }))
  for (let k = 2; k <= of; k++) {
    best = files.map((_, i) => {
      let min = { ms: Infinity, starts: [] }
      for (let j = k - 2; j < i; j++) {
        const ms = Math.max(best[j].ms, total(j + 1, i + 1))
        if (ms < min.ms) min = { ms, starts: [...best[j].starts, j + 1] }
      }
      return min
    })
  }
  const { starts } = best.at(-1)
  return starts.map((from, n) => {
    const run = files.slice(from, starts[n + 1])
    return { ms: total(from, starts[n + 1]), tests: run.flatMap(f => f.tests), fresh: run.reduce((sum, f) => sum + f.fresh, 0) }
  })
}

/** The guard: the lists hold exactly the listed tests, each once, and each line selects exactly its own test. */
export function guard(listed, shards) {
  const problems = []
  const want = new Map()
  for (const t of listed) want.set(keyOf(t), (want.get(keyOf(t)) ?? 0) + 1)
  for (const [k, n] of want) if (n > 1) problems.push(`listed ${n} times (a --test-list line can't tell them apart): ${k}`)
  const got = new Map()
  for (const s of shards) for (const t of s.tests) got.set(keyOf(t), (got.get(keyOf(t)) ?? 0) + 1)
  for (const [k, n] of want) if ((got.get(k) ?? 0) !== n) problems.push(`listed ${n} time(s), in the lists ${got.get(k) ?? 0}: ${k}`)
  for (const [k, n] of got) if (!want.has(k)) problems.push(`in the lists ${n} time(s), never listed: ${k}`)
  for (const t of listed) {
    const line = lineOf(t)
    if (!line) { problems.push(`a title --test-list can't hold as written (empty, a ›, or spaces at an end): ${keyOf(t)}`); continue }
    const n = selects(line, listed)
    if (n !== 1) problems.push(`the line "${line}" selects ${n} tests, not 1 (one test's title path is the start of another's)`)
    if (t.specFile && t.specFile !== t.file) {
      const loader = loaderOf(t)
      if (!loader) problems.push(`a spec file --test-list can't hold as written: ${t.specFile}, for ${keyOf(t)}`)
      else if (selects(loader, listed) !== 0) problems.push(`the loader line "${loader}" would also select a test`)
    }
  }
  return problems
}

const readJson = file => {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch (e) { throw new UsageError(`${file}: ${e.message}`) }
}
export const output = (k, v) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`) }
const writeTimings = (file, data) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ format: TIMINGS_FORMAT, ...data }) + '\n') }

/** GET `route` under this repo's API; an answer that isn't ok throws. */
export async function api(route, { token = process.env.GITHUB_TOKEN, signal } = {}) {
  const res = await fetch(`${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${process.env.GITHUB_REPOSITORY}/${route}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    signal,
  })
  if (!res.ok) throw new Error(`GET ${route}: ${res.status} ${(await res.text()).slice(0, 200)}`)
  return res.json()
}

const SHARD_ARTIFACT = /^playwright-shard-\d+$/

/**
 * `{ run, why }`: the newest passed ci.yml merge_group run with artifacts named like `artifact` (by default the e2e shard
 * reports; scripts/unit-shards.mjs asks for the unit metrics), or run null and the reason.
 */
export async function findSource({ read = api, look = 10, artifact = SHARD_ARTIFACT, what = 'playwright-shard-*' } = {}) {
  try {
    const runs = (await read(`actions/workflows/ci.yml/runs?event=merge_group&status=success&per_page=${look}`)).workflow_runs
      .filter(r => r.event === 'merge_group' && r.conclusion === 'success' && r.path === '.github/workflows/ci.yml')
      .sort((a, b) => b.id - a.id)
    for (const run of runs) {
      const artifacts = (await read(`actions/runs/${run.id}/artifacts?per_page=100`)).artifacts
      if (artifacts.some(a => artifact.test(a.name) && !a.expired)) return { run, why: `run ${run.id} (${run.html_url})` }
    }
    return { run: null, why: `none of the newest ${runs.length} passed merge-queue ci runs has its ${what} artifacts` }
  } catch (e) {
    return { run: null, why: `the lookup failed (${e.message.replace(/\s+/g, ' ')})` }
  }
}

const reportsUnder = dir => readdirSync(dir, { recursive: true }).map(String).filter(f => path.basename(f) === 'report.json').sort().map(f => path.join(dir, f))

/** Per-test ms from every report.json under `dir`. A test in two reports (it can't be, in one run) keeps the larger. */
export function durationsOf(reports) {
  const tests = {}
  for (const r of reports) for (const t of testsOf(r)) tests[keyOf(t)] = Math.max(tests[keyOf(t)] ?? 0, t.ms)
  return tests
}

export async function main(argv, log = console.log) {
  const [cmd, ...rest] = argv
  const o = args(rest)
  if (cmd === 'source') {
    if (!o.out) throw new UsageError('source --out <timings file>')
    const { run, why } = await findSource()
    if (run) {
      log(`Timings from ${why}.`)
      output('run', run.id)
    } else {
      log(`::warning::No e2e timings, so the e2e shards split by count (--shard): ${why}.`)
      writeTimings(o.out, { run: null, why, tests: {} })
      output('run', '')
    }
    return 0
  }
  if (cmd === 'durations') {
    if (o._.length !== 1 || !/^\d+$/.test(o.run ?? '') || !o.out) throw new UsageError('durations <reports dir> --run <id> --out <timings file>')
    const files = reportsUnder(o._[0])
    if (!files.length) throw new UsageError(`no report.json under ${o._[0]}: run ${o.run}'s playwright-shard-* artifacts hold none`)
    const tests = durationsOf(files.map(readJson))
    writeTimings(o.out, { run: Number(o.run), why: `run ${o.run}`, tests })
    log(`${Object.keys(tests).length} test durations from ${files.length} reports of run ${o.run}, written to ${o.out}`)
    return 0
  }
  if (cmd === 'plan') {
    const shard = Number(o.shard), of = Number(o.of)
    if (!Number.isInteger(of) || of < 1 || !Number.isInteger(shard) || shard < 1 || shard > of || !o.timings || !o.listed || !o.out || !['file', undefined].includes(o.by)) {
      throw new UsageError('plan --shard <n> --of <N> --timings <timings file> --listed <playwright --list json> --out <dir> [--by file]')
    }
    const timings = readJson(o.timings)
    if (timings.format !== TIMINGS_FORMAT) throw new UsageError(`${o.timings}: not an ${TIMINGS_FORMAT} file`)
    if (timings.run === null) {
      log(`::warning::No e2e timings (${timings.why}), so this shard runs --shard=${shard}/${of}, split by count.`)
      output('list', '')
      return 0
    }
    const listedReport = readJson(o.listed)
    if (listedReport.errors?.length) throw new UsageError(`${o.listed}: Playwright couldn't list the suite: ${listedReport.errors.map(e => e.message ?? e).join('; ').slice(0, 500)}`)
    const listed = testsOf(listedReport)
    if (!listed.length) throw new UsageError(`${o.listed} lists no test`)
    const shards = (o.by === 'file' ? balanceFiles : balance)(listed, timings.tests, of)
    const problems = guard(listed, shards)
    if (problems.length) {
      log(`::error::The e2e shard lists don't cover the suite exactly (${problems.length} problem(s)):\n${problems.map(p => `  ${p}`).join('\n')}`)
      return 1
    }
    mkdirSync(o.out, { recursive: true })
    shards.forEach((s, i) => writeFileSync(path.join(o.out, `shard-${i + 1}.txt`), listOf(s.tests).join('\n') + '\n'))
    const mine = shards[shard - 1].tests.map(t => ({ project: t.project, file: t.file, title: t.titles.join(' › '), status: 'listed' }))
    writeFileSync(path.join(o.out, `inventory-${shard}.json`), JSON.stringify({ format: INVENTORY_FORMAT, errors: [], tests: mine }) + '\n')
    log(`${listed.length} tests, timings from run ${timings.run}. Estimated time per shard:`)
    shards.forEach((s, i) => log(`  ${i + 1}/${of}: ${s.tests.length} tests (${s.fresh} without a timing), ${(s.ms / 60000).toFixed(1)} min${i + 1 === shard ? '  <- this shard' : ''}`))
    output('list', path.join(o.out, `shard-${shard}.txt`))
    return 0
  }
  throw new UsageError('usage: e2e-shards.mjs source | durations | plan (see the header)')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (e) {
    console.error(e instanceof UsageError ? `e2e-shards: ${e.message}` : e)
    process.exitCode = 2
  }
}
