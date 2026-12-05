#!/usr/bin/env node
// Shadow test selection (codebase health round, CH-42): what a path-based selector WOULD run for a change, printed beside
// the full run ci.yml makes anyway. Nothing reads its answer to decide anything: every job still runs. The weekly
// scorecard (ci-scorecard.mjs, "shadow misses") reads the line this prints from the changes job's log of every failed
// run and counts a miss when a failure sits in something the selector would have skipped. 100 PR runs with zero misses
// come before anyone asks to switch it on (the plan's CH-42; the queue would stay full either way).
//
// It selects five things, each true (would run) or false (would skip):
//   unit_node and unit_server: the unit suite's two Vitest projects;
//   evals: the eval harness's own tests (evals/**/*.test.ts, in the node project);
//   runner_image: the runner job's image build, start check and container probes (runner/Dockerfile's inputs);
//   cross_engine: the diagram specs in Firefox and WebKit (playwright.config.ts's engine projects).
// Path rules, first match wins (RULES below). Imports cross the app's folders in every direction (server tests import
// src/, src/ imports server/ and test/, server/ imports hub/ and evals/, several tests read runner/ files), so the rules
// are wide; a path no rule names selects everything, as does any event but a PR, a merge-queue group or a push, and a
// missing or empty file list. Node built-ins only: the changes job runs it with the runner's own node, before any install.
//
// Usage: node app/scripts/shadow-select.mjs --event <event> --files <file with one changed path per line>
//   prints `shadow-selection: <json>` (the line the scorecard reads) and a table to GITHUB_STEP_SUMMARY when set.
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const TARGETS = ['unit_node', 'unit_server', 'evals', 'runner_image', 'cross_engine']
const ALL = TARGETS
const SHARED = ['unit_node', 'unit_server', 'evals', 'cross_engine']

/** [pattern, what it selects, why]. Paths are from the repo root. */
export const RULES = [
  [/^\.github\//, ALL, 'CI itself'],
  [/^app\/(package(-lock)?\.json|[^/]+\.config\.ts|tsconfig[^/]*\.json|wrangler[^/]*\.jsonc|worker-configuration\.d\.ts|\.nvmrc|components\.json)$/, ALL, 'a config or lockfile every suite reads'],
  [/^app\/(build-support|scripts)\//, ALL, 'build and CI scripts'],
  [/^app\/runner\/(src\/guards\/lists\.ts$|image\/plugin\/skills\/)/, ALL, 'read by the scripted model, the server\'s skills and their tests'],
  [/^app\/runner\/package\.json$/, ['unit_node', 'runner_image'], 'the runner\'s package (a sandbox script test reads it)'],
  [/^app\/runner\//, ['runner_image'], 'the runner, its image and probes'],
  [/^app\/shared\/(protocol|files)\//, ALL, 'shared code the runner image copies in'],
  [/^app\/(shared|server|test|hub|connector-kit)\//, SHARED, 'imported across the app (the client included)'],
  [/^app\/src\//, ['unit_node', 'unit_server', 'cross_engine'], 'the client (server tests import some of it)'],
  [/^app\/ops\//, ['unit_node', 'unit_server'], 'the ops jobs and their tests (both projects)'],
  [/^app\/evals\//, ['unit_node', 'unit_server', 'evals'], 'the eval harness (the server imports evals/targets)'],
  [/^app\/e2e\//, ['unit_node', 'cross_engine'], 'the specs and their support code'],
  [/^app\/(public|public-demo)\/|^app\/index\.html$/, ['unit_node', 'cross_engine'], 'the client\'s static files'],
  [/^docs\/|^[^/]+\.md$/, ['unit_node', 'unit_server'], 'documentation, which a test may read'],
]

/** The selection for one change: each target with the first path that needs it and why, or false. */
export function select(event, files) {
  const wide = reason => ({ full: true, reason, targets: Object.fromEntries(TARGETS.map(t => [t, true])), because: {} })
  if (!['pull_request', 'merge_group', 'push'].includes(event)) return wide(`a ${event} run always runs everything`)
  if (!files.length) return wide('no changed files to select from')
  const targets = Object.fromEntries(TARGETS.map(t => [t, false]))
  const because = {}
  for (const f of files) {
    const rule = RULES.find(([re]) => re.test(f))
    if (!rule) return wide(`${f} matches no rule`)
    for (const t of rule[1]) if (!targets[t]) { targets[t] = true; because[t] = `${f}: ${rule[2]}` }
  }
  const full = TARGETS.every(t => targets[t])
  return { full, reason: full ? 'every target is needed' : undefined, targets, because }
}

/** The line ci.yml's changes job prints and the scorecard reads back. */
export const selectionLine = sel => `shadow-selection: ${JSON.stringify(sel.targets)}`
/** The selection in a job log, or undefined when the log has none (a run from before CH-42). */
export function parseSelection(log) {
  const m = /shadow-selection: (\{[^}\n]*\})/.exec(log)
  if (!m) return undefined
  const targets = JSON.parse(m[1])
  if (!TARGETS.every(t => typeof targets[t] === 'boolean')) throw new Error(`a shadow-selection line without every target: ${m[1]}`)
  return targets
}

export function selectionMarkdown(event, sel) {
  const rows = TARGETS.map(t => `| ${t} | ${sel.targets[t] ? 'run' : '**skip**'} | ${sel.targets[t] ? (sel.because[t] ?? sel.reason ?? '') : ''} |`)
  return [
    `### Shadow selection (CH-42, prints only: this run runs everything)`, '',
    `Event: ${event}. ${sel.full ? `Would run everything (${sel.reason}).` : 'Would skip what says skip.'}${event === 'merge_group' ? ' The queue would always run everything.' : ''}`, '',
    '| Target | Would | First path that needs it |', '|---|---|---|', ...rows, '',
  ].join('\n')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2)
  const opt = name => {
    const i = argv.indexOf(name)
    if (i < 0 || !argv[i + 1]) throw new Error(`shadow-select: ${name} is required`)
    return argv[i + 1]
  }
  const event = opt('--event')
  const files = readFileSync(opt('--files'), 'utf8').split('\n').map(l => l.trim()).filter(Boolean)
  const sel = select(event, files)
  console.log(selectionLine(sel))
  const md = selectionMarkdown(event, sel)
  console.log(md)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
}
