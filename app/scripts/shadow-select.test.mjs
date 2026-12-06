// The shadow selector (CH-42): what it would skip, what it never skips, and the line the scorecard reads back. Its
// rules must hold the import edges the app has today; the last test checks the ones its header names against the code.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { parseSelection, select, selectionLine, selectionMarkdown, TARGETS } from './shadow-select.mjs'

const app = fileURLToPath(new URL('..', import.meta.url))
const skipped = sel => TARGETS.filter(t => !sel.targets[t])

describe('shadow selection', () => {
  test('a runner-only change would skip the unit suite, the evals and the engines, and keep the image', () => {
    const sel = select('pull_request', ['app/runner/src/server.ts', 'app/runner/image/probes/run.ts'])
    expect(sel.full).toBe(false)
    expect(skipped(sel)).toEqual(['unit_node', 'unit_server', 'evals', 'cross_engine'])
    expect(sel.because.runner_image).toBe('app/runner/src/server.ts: the runner, its image and probes')
  })

  test('a spec-only change would skip the server project, the evals and the image', () => {
    expect(skipped(select('pull_request', ['app/e2e/diagram-engines.spec.ts']))).toEqual(['unit_server', 'evals', 'runner_image'])
  })

  test('a client change keeps the server project (server tests import src/) and skips the evals and the image', () => {
    expect(skipped(select('pull_request', ['app/src/screens/Today.tsx']))).toEqual(['evals', 'runner_image'])
  })

  test('an ops change runs both unit projects and nothing else here', () => {
    expect(skipped(select('merge_group', ['app/ops/tables/registry.ts']))).toEqual(['evals', 'runner_image', 'cross_engine'])
  })

  test.each([
    [['.github/workflows/ci.yml'], 'CI itself'],
    [['app/package-lock.json'], 'a config or lockfile'],
    [['app/vitest.config.ts'], 'a config or lockfile'],
    [['app/scripts/gate/lanes.mjs'], 'build and CI scripts'],
    [['app/shared/protocol/wire.ts'], 'the runner image copies'],
    [['app/runner/src/guards/lists.ts'], 'scripted model'],
    [['app/runner/image/plugin/skills/about-inhouse/SKILL.md'], 'skills'],
  ])('%j selects everything', (files, why) => {
    const sel = select('pull_request', files)
    expect(sel.full).toBe(true)
    expect(Object.values(sel.because).join(' ')).toContain(why)
  })

  test('an unknown path, an empty list or another event selects everything', () => {
    expect(select('pull_request', ['app/new-folder/x.ts'])).toMatchObject({ full: true, reason: 'app/new-folder/x.ts matches no rule' })
    expect(select('pull_request', ['LICENSE']).full).toBe(true)
    expect(select('pull_request', []).full).toBe(true)
    expect(select('workflow_dispatch', ['app/runner/src/x.ts'])).toMatchObject({ full: true, reason: 'a workflow_dispatch run always runs everything' })
  })

  test('the printed line reads back; a log without one reads as none', () => {
    const sel = select('pull_request', ['app/runner/src/x.ts'])
    const log = `2026-12-05T10:00:00.0000000Z ${selectionLine(sel)}\nmore`
    expect(parseSelection(log)).toEqual(sel.targets)
    expect(parseSelection('no line here')).toBeUndefined()
    expect(() => parseSelection('shadow-selection: {"unit_node":true}')).toThrow(/every target/)
    expect(selectionMarkdown('pull_request', sel)).toContain('| unit_server | **skip** |  |')
  })

  test('the command line prints the line from a file list', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'shadow-'))
    const list = path.join(dir, 'files.txt')
    writeFileSync(list, 'app/runner/src/x.ts\n\n')
    const out = execFileSync(process.execPath, [fileURLToPath(new URL('./shadow-select.mjs', import.meta.url)), '--event', 'pull_request', '--files', list], { encoding: 'utf8', env: { PATH: process.env.PATH } })
    expect(out.split('\n')[0]).toBe('shadow-selection: {"unit_node":false,"unit_server":false,"evals":false,"runner_image":true,"cross_engine":false}')
  })

  // The edges the wide rules stand on: if one goes, a rule may be wider than it needs to be (never narrower: that would
  // take a new edge, which this can't see; the misses count does).
  test('the import edges the header names are still in the code', () => {
    const read = f => readFileSync(path.join(app, f), 'utf8')
    expect(read('server/outbox/demo-parity.test.ts')).toMatch(/\.\.\/(\.\.\/)*src\//)
    expect(read('test/scripted-model/scenarios.ts')).toMatch(/runner\/src\/guards\/lists\.ts/)
    expect(read('server/skills/built-in.ts')).toContain('runner/image/plugin/skills/')
    expect(read('runner/Dockerfile')).toMatch(/COPY shared\/protocol[\s\S]*COPY shared\/files/)
  })
})
