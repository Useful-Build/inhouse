// A Vitest reporter that measures where the unit suite's time and memory go (codebase health round, CH-44), so one CI
// run records what the unit-internals A/Bs compare: per project, how many files ran their setup and how long it
// took (p50, p90, max, sum), the time to set up the environment, prepare, collect and run the tests, and the project's
// wall time (its first file queued to its last file's end; the two projects run side by side, so these overlap); the workers Vitest resolved and the most it used at once;
// the migration SQL each server file applies (derived from the files in server/migrations/, the setup's input: counted
// from the files and the setup's code, not measured from D1); and the machine's peak
// memory in use while the run lasted (total minus available, sampled once a second; meaningful on Linux, where Node
// reads MemAvailable), with this process's own peak RSS. Setup times overlap: files set up side by side on one runtime.
// Use it beside the default reporter:
//   UNIT_METRICS_OUT=<file> npx vitest run --reporter=default --reporter=./scripts/unit-metrics-vitest-reporter.mjs
// It writes the JSON to UNIT_METRICS_OUT and appends a table to GITHUB_STEP_SUMMARY when that is set (the unit job's
// summary). It reads and reports only: once constructed it never fails a run. An error while measuring writes
// { "error": <message> } to UNIT_METRICS_OUT, a `::warning::` line and a one-line summary note instead (the run's own result
// stands). Unset UNIT_METRICS_OUT is a setup mistake and does throw.
import { readD1Migrations } from '@cloudflare/vitest-plugin'
import { appendFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Nearest-rank percentile; undefined for no values. */
export function percentile(values, p) {
  if (!values.length) return undefined
  const sorted = [...values].sort((x, y) => x - y)
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]
}

const s = ms => (ms === undefined ? undefined : Math.round(ms) / 1000)
const sum = xs => xs.reduce((a, b) => a + b, 0)

/**
 * The metrics from plain data: `files` are { project, setup, environment, prepare, collect, tests, start, end, worker }
 * (milliseconds; start and end epoch milliseconds), `memory` the samples' peak and baseline (bytes), `sql` the
 * migrations' size. Exported for scripts/unit-metrics-vitest-reporter.test.mjs.
 */
export function summarize({ files, wall, maxWorkers, availableParallelism, memory, sql }) {
  const projects = {}
  for (const name of [...new Set(files.map(f => f.project))].sort()) {
    const fs = files.filter(f => f.project === name)
    const setup = fs.map(f => f.setup)
    const starts = fs.map(f => f.start).filter(Number.isFinite), ends = fs.map(f => f.end).filter(Number.isFinite)
    projects[name] = {
      files: fs.length,
      setupFiles: fs.filter(f => f.setup > 0).length,
      setupSum: s(sum(setup)), setupP50: s(percentile(setup, 50)), setupP90: s(percentile(setup, 90)), setupMax: s(Math.max(0, ...setup)),
      environmentSum: s(sum(fs.map(f => f.environment))),
      prepareSum: s(sum(fs.map(f => f.prepare))),
      collectSum: s(sum(fs.map(f => f.collect))),
      testsSum: s(sum(fs.map(f => f.tests))),
      wall: starts.length && ends.length ? s(Math.max(...ends) - Math.min(...starts)) : undefined,
      workersUsed: new Set(fs.map(f => f.worker).filter(w => w > 0)).size,
    }
  }
  const serverFiles = projects.server?.files ?? 0
  return {
    wall: s(wall),
    maxWorkers,
    availableParallelism,
    projects,
    // Per server file: every statement, one ledger row per migration, the ledger's CREATE and SELECT. Round trips: one
    // batch for all of them (CH-45's setup) against one per migration (the plugin's applyD1Migrations).
    sql: sql && {
      migrations: sql.migrations,
      statementsPerFile: sql.statements + sql.migrations + 2,
      statementsTotal: serverFiles * (sql.statements + sql.migrations + 2),
      roundTripsPerFile: { oneBatch: 3, perMigration: sql.migrations + 2 },
    },
    memory: memory && {
      peakInUseMb: Math.round(memory.peakInUse / 2 ** 20),
      baselineInUseMb: Math.round(memory.baselineInUse / 2 ** 20),
      totalMb: Math.round(memory.total / 2 ** 20),
      reporterPeakRssMb: Math.round(memory.ownPeakRss / 2 ** 20),
      samples: memory.samples,
    },
  }
}

const fmt = x => (x === undefined || x === null ? 'n/a' : String(x))
export function metricsMarkdown(m) {
  const names = Object.keys(m.projects)
  const rows = [
    ['Files (setup ran in)', p => `${p.files} (${p.setupFiles})`],
    ['Setup, sum / p50 / p90 / max (s)', p => `${fmt(p.setupSum)} / ${fmt(p.setupP50)} / ${fmt(p.setupP90)} / ${fmt(p.setupMax)}`],
    ['Environment setup, sum (s)', p => fmt(p.environmentSum)],
    ['Prepare, sum (s)', p => fmt(p.prepareSum)],
    ['Collect (import), sum (s)', p => fmt(p.collectSum)],
    ['Tests and hooks, sum (s)', p => fmt(p.testsSum)],
    ['Wall, first file queued to last file done (s)', p => fmt(p.wall)],
    ['Workers used', p => fmt(p.workersUsed)],
  ]
  const lines = [
    '### Unit suite metrics (CH-44)', '',
    `Run wall ${fmt(m.wall)} s. Workers: ${fmt(m.maxWorkers)} resolved, ${fmt(m.availableParallelism)} CPUs available.`, '',
    `| Measure | ${names.join(' | ')} |`, `|---|${names.map(() => '---:').join('|')}|`,
    ...rows.map(([label, f]) => `| ${label} | ${names.map(n => f(m.projects[n])).join(' | ')} |`), '',
  ]
  if (m.sql) lines.push(`Migrations: ${m.sql.migrations}. SQL per server file, derived from the migration files (not measured): ${m.sql.statementsPerFile} statements in ${m.sql.roundTripsPerFile.oneBatch} round trips (${m.sql.roundTripsPerFile.perMigration} one migration at a time), ${m.sql.statementsTotal} in all.`, '')
  if (m.memory) lines.push(`Memory in use: peak ${m.memory.peakInUseMb} MB of ${m.memory.totalMb} MB (${m.memory.baselineInUseMb} MB at the start, ${m.memory.samples} samples). This reporter's process: peak RSS ${m.memory.reporterPeakRssMb} MB.`, '')
  return lines.join('\n')
}

export default class UnitMetricsReporter {
  constructor() {
    this.out = process.env.UNIT_METRICS_OUT
    if (!this.out) throw new Error('unit-metrics-vitest-reporter: set UNIT_METRICS_OUT to the file to write')
    this.starts = new Map()
    this.ends = new Map()
  }

  onInit(vitest) {
    this.vitest = vitest
    this.t0 = Date.now()
    const inUse = () => os.totalmem() - os.freemem()
    this.memory = { total: os.totalmem(), baselineInUse: inUse(), peakInUse: inUse(), samples: 1, ownPeakRss: 0 }
    this.timer = setInterval(() => {
      this.memory.peakInUse = Math.max(this.memory.peakInUse, inUse())
      this.memory.samples++
    }, 1000)
    this.timer.unref()
  }

  // Queued, not started: Vitest reports a module started only once its setup has run.
  onTestModuleQueued(mod) { this.starts.set(mod.moduleId, Date.now()) }
  onTestModuleEnd(mod) { this.ends.set(mod.moduleId, Date.now()) }

  async onTestRunEnd(testModules) {
    clearInterval(this.timer)
    try {
      await this.measure(testModules)
    } catch (e) {
      const message = `unit metrics not measured: ${e instanceof Error ? e.message : String(e)}`.replace(/\s+/g, ' ')
      writeFileSync(this.out, JSON.stringify({ error: message }) + '\n')
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Unit suite metrics (CH-44)\n\n${message}\n`)
      process.stdout.write(`\n::warning::${message}\n`)
    }
  }

  async measure(testModules) {
    this.memory.ownPeakRss = process.resourceUsage().maxRSS * 1024
    const files = testModules.map(mod => {
      const d = mod.diagnostic()
      return {
        project: mod.project.name || '(default)',
        file: path.relative(this.vitest.config.root, mod.moduleId).split(path.sep).join('/'),
        setup: d.setupDuration, environment: d.environmentSetupDuration, prepare: d.prepareDuration, collect: d.collectDuration, tests: d.duration,
        start: this.starts.get(mod.moduleId), end: this.ends.get(mod.moduleId), worker: d.concurrencyId,
      }
    })
    const migrations = await readD1Migrations(fileURLToPath(new URL('../server/migrations', import.meta.url)))
    const metrics = summarize({
      files,
      wall: Date.now() - this.t0,
      maxWorkers: this.vitest.config.maxWorkers,
      availableParallelism: os.availableParallelism(),
      memory: this.memory,
      sql: { migrations: migrations.length, statements: sum(migrations.map(m => m.queries.length)) },
    })
    // Each file's own time, for the next runs' unit shards (scripts/unit-shards.mjs balances them by it).
    const fileTimes = files.map(f => ({ project: f.project, file: f.file, ms: Math.round(sum([f.setup, f.environment, f.prepare, f.collect, f.tests].map(x => x ?? 0))) }))
    writeFileSync(this.out, JSON.stringify({ ...metrics, fileTimes }, null, 2) + '\n')
    const md = metricsMarkdown(metrics)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
    process.stdout.write(`\n${md}\n`)
  }
}
