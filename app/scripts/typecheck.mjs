#!/usr/bin/env node
// `npm run typecheck`: the projects tsconfig.json references, side by side, each with its last run's state.
//
// `tsc -b` starts from nothing every time here: with `noEmit` and no saved state it looks for .js files that are never
// written. Turning `incremental` on for `tsc -b` isn't safe either: it trusts file times, so a file moved in with an
// older time than the last run passes unread. `tsc -p` reads every file and compares its content with the state, then
// re-checks only what a change can reach.
//
// The state sits in node_modules/.tmp, so it belongs to one checkout, `npm ci` clears it and a fresh CI checkout has none.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = fileURLToPath(new URL('../', import.meta.url))
const tsc = path.join(app, 'node_modules/typescript/bin/tsc')
// Another folder to check, for this script's own test.
const root = path.resolve(process.argv[2] ?? app)
const projects = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8')).references.map((r) => r.path)
if (projects.length === 0) throw new Error('typecheck.mjs: tsconfig.json references no project')

/**
 * @param {string} project
 * @returns {Promise<{ project: string, code: number | null, signal: string | null, output: string }>}
 */
function check(project) {
  const state = `node_modules/.tmp/typecheck-${project.replace(/^\.\//, '').replaceAll('/', '-')}.tsbuildinfo`
  return new Promise((resolve, reject) => {
    const args = [tsc, '-p', project, '--incremental', '--tsBuildInfoFile', state]
    const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ project, code, signal, output }))
  })
}

for (const { project, code, signal, output } of await Promise.all(projects.map(check))) {
  process.stdout.write(output)
  if (code === 0) continue
  console.error(`typecheck: ${project} failed (${signal ?? `exit ${code}`})`)
  process.exitCode = 1
}
