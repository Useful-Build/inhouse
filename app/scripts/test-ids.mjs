#!/usr/bin/env node
// Every test id a checkout collects, without running a test. ci.yml's inventory-lists job runs it on the head, and on the
// base when no earlier run has the base's ids; its inventory job then compares the two (`test-inventory.mjs removed`).
// Writes test-inventory/1 files into <out>:
//   - vitest.json: app/'s Vitest projects (node, server), from scripts/vitest-collect.mjs: every file loaded in its
//     project's pool as a run loads it, no test run, so `.each`/`.for` rows, tests made in a loop and skipIf/runIf
//     tests are each their own id (the ids the unit shards' runs report). --without-unit leaves this file out: in CI
//     the head's is written from those reports, so no file is loaded a second time;
//   - playwright.json: every Playwright project ci.yml runs (the demo, visual, a11y and engine projects, product, api,
//     real-desktop, smoke), from `playwright test --list` with the env ci.yml's jobs set. The product and test-build
//     projects refuse to load without their builds, which --list never serves, so an empty placeholder stands in for
//     each build's Worker config while it lists (removed after; an existing file is left alone);
//   - hub.json and runner.json: the hub's and the runner's own Vitest projects, the same way, with their own installs
//     (app/hub and app/runner each need `npm ci` first).
// Paths are relative to app/. Fails loud: a command that fails, or a list that names no test, stops it (exit 1).
// Usage, from anywhere: node scripts/test-ids.mjs <app dir> <out dir> [--without-unit]
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { toInventory } from './test-inventory.mjs'

const COLLECT = fileURLToPath(new URL('./vitest-collect.mjs', import.meta.url))

// The two Worker configs playwright.config.ts checks for before it adds the product and test-build projects.
export const BUILD_PLACEHOLDERS = ['dist-product/inhouse_product/wrangler.json', 'dist-product-test/inhouse_product/wrangler.json']
// ci.yml's e2e, product and test-build steps, together: every project they run. PHONE stays unset (decision 0031).
export const PLAYWRIGHT_ENV = { CI: '1', E2E_ENGINES: '1', E2E_PRODUCT: '1', E2E_TEST_BUILD: '1', E2E_PREBUILT: '1' }

function sh(cmd, args, cwd, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = [], err = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', reject)
    child.on('close', (status, signal) => {
      if (status !== 0) reject(new Error(`${cmd} ${args.join(' ')} (in ${cwd}) exited ${status ?? signal}:\n${Buffer.concat(err).toString('utf8').slice(-4000)}`))
      else resolve(Buffer.concat(out).toString('utf8'))
    })
  })
}

function save(out, name, inv) {
  if (!inv.tests.length) throw new Error(`${name}: the list names no test`)
  writeFileSync(path.join(out, name), JSON.stringify(inv) + '\n')
  console.log(`${name}: ${inv.tests.length} tests`)
}

/** scripts/vitest-collect.mjs on `dir`, ids relative to `root`, every project prefixed with `suite` when given. */
async function vitestIds(dir, root, out, name, suite) {
  const file = path.join(out, name)
  const args = [COLLECT, dir, file, '--root', root, ...(suite ? ['--suite', suite] : [])]
  process.stdout.write(await sh(process.execPath, args, dir))
  save(out, name, toInventory(JSON.parse(readFileSync(file, 'utf8'))))
}

async function playwrightIds(app, out) {
  const made = []
  try {
    for (const rel of BUILD_PLACEHOLDERS) {
      const file = path.join(app, rel)
      if (existsSync(file)) continue
      // The build's own folder when there was none (removed whole after), else just the file.
      const top = path.join(app, rel.split('/')[0])
      made.push(existsSync(top) ? file : top)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, '{}\n')
    }
    const report = await sh('npx', ['--no-install', 'playwright', 'test', '--list', '--reporter=json'], app, PLAYWRIGHT_ENV)
    save(out, 'playwright.json', toInventory(JSON.parse(report)))
  } finally {
    for (const made1 of made) rmSync(made1, { recursive: true })
  }
}

export async function main([appDir, outDir, flag, ...rest]) {
  if (!appDir || !outDir || (flag !== undefined && flag !== '--without-unit') || rest.length) throw new Error('usage: test-ids.mjs <app dir> <out dir> [--without-unit]')
  const app = path.resolve(appDir), out = path.resolve(outDir)
  mkdirSync(out, { recursive: true })
  const tasks = [
    playwrightIds(app, out),
    vitestIds(path.join(app, 'hub'), app, out, 'hub.json', 'hub'),
    vitestIds(path.join(app, 'runner'), app, out, 'runner.json', 'runner'),
  ]
  if (!flag) tasks.unshift(vitestIds(app, app, out, 'vitest.json'))
  await Promise.all(tasks)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(e => {
    console.error(`test-ids: ${e.message}`)
    process.exitCode = 1
  })
}
