// A Vitest reporter that writes the run's test inventory (scripts/test-inventory.mjs, format test-inventory/1): every
// test with its project, file, full title, status and skip note. Vitest's own json reporter has no project name.
// Use it beside the default reporter, from the CLI:
//   TEST_INVENTORY_OUT=<file> npx vitest run --reporter=default --reporter=./scripts/test-inventory-vitest-reporter.mjs
// TEST_INVENTORY_SUITE=<label> prefixes every project (ci.yml's contract suite on the test build runs the node project
// too, so its ids stay apart from the unit job's). A file that fails to load has no tests to list: it becomes one
// failed entry titled `(the file failed to load)`, so an inventory diff shows its tests as gone.
import { writeFileSync } from 'node:fs'
import { FORMAT, normalTitle } from './test-inventory.mjs'

const STATUS = { passed: 'passed', failed: 'failed', skipped: 'skipped', pending: 'skipped' }

export default class TestInventoryReporter {
  constructor() {
    this.out = process.env.TEST_INVENTORY_OUT
    if (!this.out) throw new Error('test-inventory-vitest-reporter: set TEST_INVENTORY_OUT to the file to write')
    this.suite = process.env.TEST_INVENTORY_SUITE
  }

  onTestRunEnd(testModules, unhandledErrors) {
    const tests = []
    const project = name => (this.suite ? `${this.suite}/${name || '(default)'}` : name || '(default)')
    for (const mod of testModules) {
      const file = mod.relativeModuleId.replace(/^\//, '')
      const cases = [...mod.children.allTests()]
      if (!cases.length && mod.state() === 'failed') {
        tests.push({ project: project(mod.project.name), file, title: '(the file failed to load)', status: 'failed' })
      }
      for (const t of cases) {
        const r = t.result()
        const status = STATUS[r.state]
        if (!status) throw new Error(`test-inventory-vitest-reporter: state ${r.state} for ${t.fullName}`)
        tests.push({ project: project(t.project.name), file, title: normalTitle(t.fullName), status, ...(status === 'skipped' ? { skip: r.note ?? t.options.mode ?? '(no reason)' } : {}) })
      }
    }
    const errors = unhandledErrors.map(e => String(e.message ?? e).split('\n')[0])
    writeFileSync(this.out, JSON.stringify({ format: FORMAT, errors, tests }) + '\n')
  }
}
