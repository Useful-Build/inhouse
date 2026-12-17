// The pre-push gate's title parser, test-file classifier, Verified trailer check and changed-file removal check.
// Fixtures are built in real temporary git repositories so the range diff, declarations and printed lines match what
// the hook and CI's changes job see.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'
import { missingTrailers, parseVitestTitles, testFileInfo } from './pre-push.mjs'

const SCRIPT = fileURLToPath(new URL('./pre-push.mjs', import.meta.url))
const REASON = '<why it goes, and what covers its behaviour now>'

const dirs = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true })
})

function run(cwd, cmd, args, input, env = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', input, env: { ...process.env, ...env } })
  if (r.error) throw r.error
  return r
}
function git(cwd, ...args) {
  const r = run(cwd, 'git', args)
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`)
  return r.stdout.trim()
}
function write(root, rel, text) {
  const file = path.join(root, rel)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}
function tempRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'inhouse-pre-push-test-'))
  dirs.push(dir)
  git(dir, 'init', '-q')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'commit.gpgsign', 'false')
  return dir
}
function commit(root, message) {
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}
function removed(root, base, head) {
  return run(root, process.execPath, [SCRIPT, '--removed', base, head])
}

describe('the Vitest static title parser', () => {
  test('reads nested describes and test/it variants, ignoring comments, strings, regexes and other .test calls', () => {
    const source = `
      // test('commented out', () => {})
      /* it('in a block comment', () => {}) */
      const example = "test('in a string', () => {})"
      const re = /\\/\\/ test('in a regex')/
      const ok = /[}]/g.test(example)
      foo.test('not a suite call', () => {})
      describe('outer', () => {
        it('one', () => {})
        test(\`two\`, () => {})
        test.skip('three', () => {})
        test.todo('four')
        describe.skip('inner', () => {
          it.runIf(cond)('five', () => {})
        })
        test.each([[1, 2]])('row %i', () => {})
        test(\`dynamic \${example}\`, () => {})
      })
      describe.runIf(cond)('conditional', () => {
        test('six', () => {})
      })
    `
    expect(parseVitestTitles(source)).toEqual([
      'outer > one',
      'outer > two',
      'outer > three',
      'outer > four',
      'outer > inner > five',
      'conditional > six',
    ])
  })

  test('a describe with a dynamic or table title contributes no titles', () => {
    expect(parseVitestTitles("describe(`x ${y}`, () => { test('hidden', () => {}) })")).toEqual([])
    expect(parseVitestTitles("describe.each([1])('d %i', () => { test('hidden', () => {}) })")).toEqual([])
  })
})

describe('changed test file classification', () => {
  test.each([
    ['app/src/a.test.ts', 'vitest', 'node', 'src/a.test.ts'],
    ['app/src/a.property.test.ts', 'vitest', 'node', 'src/a.property.test.ts'],
    ['app/server/x.test.ts', 'vitest', 'server', 'server/x.test.ts'],
    ['app/ops/backup/x.test.ts', 'vitest', 'server', 'ops/backup/x.test.ts'],
    ['app/ops/other.test.ts', 'vitest', 'node', 'ops/other.test.ts'],
    ['app/e2e/support/fx.test.ts', 'vitest', 'node', 'e2e/support/fx.test.ts'],
    ['app/scripts/x.test.mjs', 'vitest', 'node', 'scripts/x.test.mjs'],
    ['app/hub/oauth/x.test.ts', 'vitest', 'hub/node', 'hub/oauth/x.test.ts'],
    ['app/hub/do/x.workers.test.ts', 'vitest', 'hub/workers', 'hub/do/x.workers.test.ts'],
    ['app/hub/do/x.eval.workers.test.ts', 'vitest', 'hub/workers-eval', 'hub/do/x.eval.workers.test.ts'],
    ['app/connector-kit/tests/x.test.ts', 'vitest', 'hub/node', 'connector-kit/tests/x.test.ts'],
    ['app/test/connectors/mcp/x.test.ts', 'vitest', 'hub/node', 'test/connectors/mcp/x.test.ts'],
    ['app/runner/test/run/x.test.ts', 'vitest', 'runner/(default)', 'runner/test/run/x.test.ts'],
    ['app/e2e/api/x.spec.ts', 'playwright', undefined, 'e2e/api/x.spec.ts'],
  ])('%s is %s', (file, kind, project, appPath) => {
    expect(testFileInfo(file)).toEqual(project === undefined ? { kind, appPath } : { kind, project, file: appPath })
  })

  test('ignores non-test files, fixtures and node --test scripts outside the inventory', () => {
    expect(testFileInfo('app/src/a.ts')).toBeNull()
    expect(testFileInfo('docs/x.test.ts')).toBeNull()
    expect(testFileInfo('app/scripts/check-hub-config.test.mjs')).toBeNull()
    expect(testFileInfo('app/scripts/check-hub-build.test.mjs')).toBeNull()
    expect(testFileInfo('app/scripts/check-app-rules-probes/clean/probe.spec.ts')).toBeNull()
  })
})

describe('the Verified trailer check', () => {
  test('flags commits off origin/main with no trailer and skips commits already on it', () => {
    const root = tempRepo()
    write(root, 'a.txt', 'base\n')
    const base = commit(root, 'base')
    git(root, 'update-ref', 'refs/remotes/origin/main', base)
    write(root, 'a.txt', 'one\n')
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'no trailer')
    write(root, 'a.txt', 'two\n')
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'has trailer', '-m', 'Verified: node --test')
    git(root, 'add', '-A')
    const head = git(root, 'rev-parse', 'HEAD')
    const missing = missingTrailers(root, base, head)
    expect(missing).toHaveLength(1)
    expect(missing[0]).toMatch(/^[0-9a-f]+ no trailer$/)
  })
})

describe('the changed-file removal check', () => {
  const baseFile = `describe('suite', () => {
  test('kept', () => {})
  it('removed', () => {})
  test('renamed old', () => {})
})
test('top', () => {})
`
  const headFile = `describe('suite', () => {
  test('kept', () => {})
  test('renamed new', () => {})
})
test('top', () => {})
test('added', () => {})
`

  test('prints the exact declaration line for every removed title not declared in the range', () => {
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# Declared test removals\nnode|src/example.test.ts|removed -- an old declaration does not excuse a new removal\n')
    write(root, 'app/src/example.test.ts', baseFile)
    const base = commit(root, 'base')
    write(root, 'app/src/example.test.ts', headFile)
    const head = commit(root, 'rename and remove tests')
    const r = removed(root, base, head)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`node|src/example.test.ts|suite > removed -- ${REASON}`)
    expect(r.stderr).toContain(`node|src/example.test.ts|suite > renamed old -- ${REASON}`)
    expect(r.stderr).not.toContain('kept')
    expect(r.stderr).not.toContain('renamed new')
    expect(r.stderr).not.toContain('|added')
    expect(r.stdout).toBe('')
  })

  test('passes when each removed title has a line added to app/test-removals.txt in the range', () => {
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/src/example.test.ts', baseFile)
    const base = commit(root, 'base')
    write(root, 'app/src/example.test.ts', headFile)
    write(root, 'app/test-removals.txt', [
      '# Declared test removals',
      'node|src/example.test.ts|suite > removed -- covered elsewhere',
      'node|src/example.test.ts|suite > renamed old -- renamed to renamed new, same assertions',
      '',
    ].join('\n'))
    const head = commit(root, 'rename and remove tests, declared')
    const r = removed(root, base, head)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('no undeclared removals in 1 changed test file(s)')
  })

  test('a deleted file uses the project|file line form, and its declaration passes', () => {
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/server/x.test.ts', "test('gone', () => {})\n")
    const base = commit(root, 'base')
    git(root, 'rm', '-q', 'app/server/x.test.ts')
    const undeclared = commit(root, 'delete the file')
    let r = removed(root, base, undeclared)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`server|server/x.test.ts -- ${REASON}`)
    expect(r.stderr).not.toContain('server|server/x.test.ts|gone')

    git(root, 'reset', '--hard', '-q', base)
    git(root, 'rm', '-q', 'app/server/x.test.ts')
    write(root, 'app/test-removals.txt', '# Declared test removals\nserver|server/x.test.ts -- the behaviour moved to y.test.ts\n')
    const declared = commit(root, 'delete the file, declared')
    r = removed(root, base, declared)
    expect(r.status).toBe(0)
  })

  test('leaves unchanged files alone and does not fail when no test file changed', () => {
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/src/example.test.ts', baseFile)
    const base = commit(root, 'base')
    write(root, 'app/src/other.ts', 'export const x = 1\n')
    const head = commit(root, 'change product code only')
    const r = removed(root, base, head)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('in 0 changed test file(s)')
  })
})

describe('a checkout without app/node_modules', () => {
  // The spec is removed whole, so a run that could list it would refuse; without packages only CI may refuse.
  function specRemoved() {
    const root = tempRepo()
    write(root, 'app/e2e/gone.spec.ts', "import { test } from '@playwright/test'\ntest('gone', async () => {})\n")
    const base = commit(root, 'base')
    rmSync(path.join(root, 'app/e2e/gone.spec.ts'))
    const head = commit(root, 'drop the spec')
    return { root, base, head }
  }

  test('outside CI, skips the changed Playwright specs with a warning and passes', () => {
    const { root, base, head } = specRemoved()
    const r = run(root, process.execPath, [SCRIPT, '--removed', base, head], undefined, { CI: '' })
    expect(r.status).toBe(0)
    expect(r.stderr + r.stdout).toContain('skipped 1 changed Playwright spec(s): app/node_modules is missing here')
  })

  test('in CI, a missing install still fails', () => {
    const { root, base, head } = specRemoved()
    const r = run(root, process.execPath, [SCRIPT, '--removed', base, head], undefined, { CI: 'true' })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('app/node_modules is missing')
  })
})
