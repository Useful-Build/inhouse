#!/usr/bin/env node
// The unit shards' timings in CI (the plan and its rules: build-support/unit-shards.ts). ci.yml's flow:
//   1. the `timings` job (once per run, so every shard plans from the same numbers):
//        source --out <timings>       finds the newest passed merge_group ci.yml run whose unit-metrics-* artifacts are
//                                     still there; prints run=<id> to $GITHUB_OUTPUT, or run= and writes a timings file
//                                     that says why there are none
//        durations <dir> --run <id> --out <timings>
//                                     every unit-metrics-<n>.json under <dir> (that run's artifacts), as per-file ms; a
//                                     run whose metrics have no fileTimes writes a timings file that says so
//   2. each `unit (n/4)` job runs vitest with --shard=n/4 and UNIT_TIMINGS=<timings>; the sequencer vitest.config.ts
//      names (build-support/unit-shard-sequencer.ts) plans every shard and runs its own. With no times, a ::warning::
//      and Vitest's hash split.
// Env: GITHUB_REPOSITORY, GITHUB_TOKEN (actions: read), GITHUB_API_URL, GITHUB_OUTPUT.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { durationsOf, TIMINGS_FORMAT } from '../build-support/unit-shards.ts'
import { findSource } from './e2e-shards.mjs'

const METRICS_ARTIFACT = /^unit-metrics-\d+$/

class UsageError extends Error {}

const output = (k, v) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`) }
const writeTimings = (file, data) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ format: TIMINGS_FORMAT, ...data }) + '\n') }

function args(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const v = argv[++i]
    if (v === undefined) throw new UsageError(`${a} needs a value`)
    out[a.slice(2)] = v
  }
  return out
}

export async function main(argv, log = console.log, find = findSource) {
  const [cmd, ...rest] = argv
  const o = args(rest)
  const none = why => {
    log(`::warning::No unit timings, so the unit shards split by Vitest's hash: ${why}.`)
    writeTimings(o.out, { run: null, why, files: {} })
  }
  if (cmd === 'source') {
    if (!o.out) throw new UsageError('source --out <timings file>')
    const { run, why } = await find({ artifact: METRICS_ARTIFACT, what: 'unit-metrics-*' })
    if (run) log(`Unit timings from ${why}.`)
    else none(why)
    output('run', run ? run.id : '')
    return 0
  }
  if (cmd === 'durations') {
    if (o._.length !== 1 || !/^\d+$/.test(o.run ?? '') || !o.out) throw new UsageError('durations <metrics dir> --run <id> --out <timings file>')
    const dir = o._[0]
    const found = readdirSync(dir, { recursive: true }).map(String).filter(f => /^unit-metrics-\d+\.json$/.test(path.basename(f))).sort()
    // The e2e shards wait on this job too, so a run with no usable metrics is no unit timings, never a failed job.
    if (!found.length) { none(`run ${o.run}'s unit-metrics-* artifacts hold no unit-metrics-<n>.json`); return 0 }
    const d = durationsOf(found.map(f => JSON.parse(readFileSync(path.join(dir, f), 'utf8'))))
    if ('missing' in d) { none(`run ${o.run}: ${d.missing}`); return 0 }
    writeTimings(o.out, { run: Number(o.run), why: `run ${o.run}`, files: d.files })
    log(`${Object.keys(d.files).length} file times from ${found.length} unit metrics files of run ${o.run}, written to ${o.out}`)
    return 0
  }
  throw new UsageError('source --out <file> | durations <dir> --run <id> --out <file>')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, e => {
    console.error(e instanceof UsageError ? `unit-shards: ${e.message}` : e)
    process.exitCode = 1
  })
}
