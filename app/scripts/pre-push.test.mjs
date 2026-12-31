// The pre-push gate's title parser, test-file classifier, Verified trailer check and changed-file removal check.
// Fixtures are built in real temporary git repositories so the range diff, declarations and printed lines match what
// the hook and CI's changes job see.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { missingTrailers, parseVitestTitles, runPrePush, testFileInfo } from './pre-push.mjs'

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

  test('an options object before or after the callback keeps the describe title', () => {
    const inside = "{ test('x', () => {}) }"
    expect(parseVitestTitles(`describe('d', { timeout: 5, on: () => {} }, () => ${inside})\ntest('after', () => {})`)).toEqual(['d > x', 'after'])
    expect(parseVitestTitles(`describe('d', { timeout: 5 }, function () ${inside})`)).toEqual(['d > x'])
    expect(parseVitestTitles(`describe('d', () => ${inside}, { timeout: 5 })`)).toEqual(['d > x'])
  })

  test('code point escapes read as their characters, in strings and templates', () => {
    expect(parseVitestTitles("test('a\\u2019s \\x41 \\u{1F600}', fn)\ntest(`b\\u2019s`, fn)")).toEqual(['a\u2019s A \u{1F600}', 'b\u2019s'])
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

  test('fails when the base version of a changed test file cannot be read', () => {
    const root = tempRepo()
    write(root, 'app/src/example.test.ts', "it('kept', () => {})\nit('removed', () => {})\n")
    const base = commit(root, 'base')
    write(root, 'app/src/example.test.ts', "it('kept', () => {})\n")
    const head = commit(root, 'head')
    const blob = git(root, 'rev-parse', `${base}:app/src/example.test.ts`)
    rmSync(path.join(root, '.git/objects', blob.slice(0, 2), blob.slice(2)))
    const r = removed(root, base, head)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`git show ${base}:app/src/example.test.ts failed`)
  })

  test("passes when the lines are added in a file of the change's own in app/test-removals/; a line already in the folder excuses nothing", () => {
    const root = tempRepo()
    write(root, 'app/test-removals/earlier.txt', 'node|src/example.test.ts|suite > removed -- an old declaration does not excuse a new removal\n')
    write(root, 'app/src/example.test.ts', baseFile)
    const base = commit(root, 'base')
    write(root, 'app/src/example.test.ts', headFile)
    const undeclared = commit(root, 'rename and remove tests')
    expect(removed(root, base, undeclared).status).toBe(1)
    write(root, 'app/test-removals/my-branch.txt', 'node|src/example.test.ts|suite > removed -- covered elsewhere\nnode|src/example.test.ts|suite > renamed old -- renamed to renamed new, same assertions\n')
    const head = commit(root, 'declared in a file of its own')
    expect(removed(root, base, head).status).toBe(0)
  })

  test("ci.yml's Declared removals step, run as written, reads the same lines: added in the first file or in any file of the folder, and every line of a file moved in", () => {
    const step = /- name: Declared removals\n[^]*?run: \|\n((?: {10}.*\n)+)/.exec(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8'))[1]
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# header\nnode|a.test.ts|old -- history\n')
    write(root, 'app/test-removals/earlier.txt', 'node|b.test.ts|older -- history\n')
    write(root, 'docs/list.txt', 'node|c.test.ts|parked -- was outside the folder\n')
    const base = commit(root, 'base')
    write(root, 'app/test-removals.txt', '# header\nnode|a.test.ts|old -- history\nnode|a.test.ts|first file -- still read\n')
    write(root, 'app/test-removals/my-branch.txt', '# a note\n\nnode|d.test.ts|own -- in a file of its own\n')
    git(root, 'mv', 'docs/list.txt', 'app/test-removals/moved.txt')
    commit(root, 'head')
    const temp = mkdtempSync(path.join(os.tmpdir(), 'inhouse-declared-'))
    dirs.push(temp)
    mkdirSync(path.join(temp, 'ids'))
    const r = run(path.join(root, 'app'), 'bash', ['-c', step], undefined, { BASE: base, RUNNER_TEMP: temp })
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(readFileSync(path.join(temp, 'ids/declared.txt'), 'utf8').split('\n').filter(Boolean).sort()).toEqual([
      '# a note',
      'node|a.test.ts|first file -- still read',
      'node|c.test.ts|parked -- was outside the folder',
      'node|d.test.ts|own -- in a file of its own',
    ])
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

  test('a test registered by a shared function is declared by its real id, group title included', () => {
    const root = tempRepo()
    const file = titles => `const contract = () => { ${titles.map(t => `test('${t}', () => {})`).join('; ')} }\nfor (const n of ['mock', 'http']) describe(\`contract: \${n}\`, contract)\n`
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/src/example.test.ts', file(['kept', 'gone', 'also gone']))
    const base = commit(root, 'base')
    write(root, 'app/src/example.test.ts', file(['kept']))
    write(root, 'app/test-removals.txt', '# Declared test removals\nnode|src/example.test.ts|contract: mock > gone -- why\nnode|src/example.test.ts|contract: http > gone -- why\n')
    const r = removed(root, base, commit(root, 'remove two, declare one'))
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`node|src/example.test.ts|also gone -- ${REASON}`)
    expect(r.stderr).not.toContain('|gone')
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

  // On a PR the base is the target branch's tip, which may have moved on since the head branched off.
  function targetMovedOn(headEdit) {
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/src/example.test.ts', "test('one', () => {})\ntest('two', () => {})\n")
    commit(root, 'branch point')
    git(root, 'checkout', '-q', '-b', 'head')
    write(root, 'app/src/example.test.ts', headEdit)
    const head = commit(root, 'the head edits the file')
    git(root, 'checkout', '-q', '-')
    write(root, 'app/src/example.test.ts', "test('one', () => {})\ntest('two', () => {})\ntest('target added', () => {})\n")
    const target = commit(root, 'the target gains a test in the same file')
    return removed(root, target, head)
  }

  test('a test the target gained after the branch point is not a removal', () => {
    const r = targetMovedOn("test('one', () => {})\ntest('two', () => {})\ntest('head added', () => {})\n")
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
  })

  test('a test the head really removes still fails when the target has moved on', () => {
    const r = targetMovedOn("test('one', () => {})\n")
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`node|src/example.test.ts|two -- ${REASON}`)
    expect(r.stderr).not.toContain('target added')
  })

  test("a test this branch added in an earlier push and renames in this one is no removal against main", () => {
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/src/example.test.ts', "test('one', () => {})\n")
    const main = commit(root, 'main')
    write(root, 'app/src/example.test.ts', "test('one', () => {})\ntest('added on the branch', () => {})\n")
    const pushed = commit(root, 'the first push adds a test')
    write(root, 'app/src/example.test.ts', "test('one', () => {})\ntest('added on the branch, renamed', () => {})\n")
    const head = commit(root, 'the second push renames it')
    expect(removed(root, pushed, head).status).toBe(1)
    const r = removed(root, main, head)
    expect(r.stderr).toBe('')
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

describe('the pre-push hook in hook mode', () => {
  // Runs runPrePush as the git hook does, capturing the hook's own log and error output.
  function hookPush(root, localRef, localSha, remoteSha = '0'.repeat(40)) {
    const lines = []
    const log = vi.spyOn(console, 'log').mockImplementation((...a) => lines.push(a.join(' ')))
    const error = vi.spyOn(console, 'error').mockImplementation((...a) => lines.push(a.join(' ')))
    try {
      const code = runPrePush({ root, stdin: `${localRef} ${localSha} ${localRef} ${remoteSha}\n`, log: (...a) => lines.push(a.join(' ')) })
      return { code, lines: lines.join('\n') }
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  }

  test('refuses a push that deletes a fleet-only test', () => {
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/src/example.test.ts', "test('one', () => {})\n")
    const main = commit(root, 'base\n\nVerified: test')
    git(root, 'update-ref', 'refs/remotes/origin/main', main)
    write(root, 'app/src/example.test.ts', "test('one', () => {})\ntest('fleet only', () => {})\n")
    const fleet = commit(root, 'a fleet PR adds a test\n\nVerified: test')
    git(root, 'update-ref', 'refs/remotes/origin/fleet/topic', fleet)
    write(root, 'app/src/example.test.ts', "test('one', () => {})\n")
    const head = commit(root, 'a branch PR removes it\n\nVerified: test')
    git(root, 'checkout', '-q', '-b', 'feature')
    const r = hookPush(root, 'refs/heads/feature', head)
    expect(r.code).toBe(1)
    expect(r.lines).toContain(`node|src/example.test.ts|fleet only -- ${REASON}`)
  })

  test('a second push that renames a test the branch added is not refused', () => {
    const root = tempRepo()
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/src/example.test.ts', "test('one', () => {})\n")
    const main = commit(root, 'base\n\nVerified: test')
    git(root, 'update-ref', 'refs/remotes/origin/main', main)
    write(root, 'app/src/example.test.ts', "test('one', () => {})\ntest('fleet only', () => {})\n")
    const fleet = commit(root, 'a fleet PR adds a test\n\nVerified: test')
    git(root, 'update-ref', 'refs/remotes/origin/fleet/topic', fleet)
    write(root, 'app/src/example.test.ts', "test('one', () => {})\ntest('fleet only', () => {})\ntest('branch added', () => {})\n")
    const first = commit(root, 'first push adds a test\n\nVerified: test')
    write(root, 'app/src/example.test.ts', "test('one', () => {})\ntest('fleet only', () => {})\ntest('branch added, renamed', () => {})\n")
    const head = commit(root, 'second push renames it\n\nVerified: test')
    git(root, 'checkout', '-q', '-b', 'feature')
    const r = hookPush(root, 'refs/heads/feature', head, first)
    expect(r.code).toBe(0)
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

describe('a Playwright listing error', () => {
  // A stand-in for playwright test --list: it fails the way a missing package does when a spec imports 'dropped-pkg',
  // and otherwise lists each test('...') title under the desktop project.
  const FAKE_PLAYWRIGHT = `#!/usr/bin/env node
const { readFileSync } = require('node:fs')
const specs = process.argv.slice(2).filter(a => !a.startsWith('-') && a !== 'test')
const suites = []
for (const spec of specs) {
  const text = readFileSync(spec, 'utf8')
  if (text.includes("'dropped-pkg'")) {
    console.log(JSON.stringify({ config: {}, suites: [], errors: [{ message: "Error: Cannot find package 'dropped-pkg'" }] }))
    process.exit(1)
  }
  const file = spec.replace(/^e2e\\//, '')
  const titles = [...text.matchAll(/test\\('([^']+)'/g)].map(m => m[1])
  suites.push({ title: file, file, specs: titles.map(title => ({ title, file, tests: [{ projectName: 'desktop', expectedStatus: 'passed' }] })) })
}
console.log(JSON.stringify({ config: {}, suites, errors: [] }))
`
  function withFakePlaywright(root) {
    write(root, 'app/package.json', '{"name":"fixture","private":true}\n')
    write(root, 'app/node_modules/.bin/playwright', FAKE_PLAYWRIGHT)
    chmodSync(path.join(root, 'app/node_modules/.bin/playwright'), 0o755)
    write(root, '.gitignore', 'node_modules\n')
  }
  const spec = (imports, titles) => `${imports}import { test } from '@playwright/test'\n${titles.map(t => `test('${t}', async () => {})`).join('\n')}\n`

  test('on the base side warns, names the spec and passes: the inventory job lists the base with its own packages', () => {
    const root = tempRepo()
    withFakePlaywright(root)
    write(root, 'app/e2e/flow.spec.ts', spec("import 'dropped-pkg'\n", ['kept', 'gone']))
    const base = commit(root, 'base')
    write(root, 'app/e2e/flow.spec.ts', spec('', ['kept']))
    const head = commit(root, 'drop the package')
    const r = run(root, process.execPath, [SCRIPT, '--removed', base, head], undefined, { CI: 'true' })
    expect(r.status).toBe(0)
    expect(r.stderr).toContain('::warning::Test removal check: skipped the base side of e2e/flow.spec.ts')
    expect(r.stderr).toContain("Cannot find package 'dropped-pkg'")
  })

  test('on the head side still fails', () => {
    const root = tempRepo()
    withFakePlaywright(root)
    write(root, 'app/e2e/flow.spec.ts', spec('', ['kept']))
    const base = commit(root, 'base')
    write(root, 'app/e2e/flow.spec.ts', spec("import 'dropped-pkg'\n", ['kept']))
    const head = commit(root, 'import a package the head lacks')
    const r = run(root, process.execPath, [SCRIPT, '--removed', base, head], undefined, { CI: 'true' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain("Cannot find package 'dropped-pkg'")
  })

  test('a listable spec that really loses a test still fails', () => {
    const root = tempRepo()
    withFakePlaywright(root)
    write(root, 'app/test-removals.txt', '# Declared test removals\n')
    write(root, 'app/e2e/flow.spec.ts', spec('', ['kept', 'gone']))
    const base = commit(root, 'base')
    write(root, 'app/e2e/flow.spec.ts', spec('', ['kept']))
    const head = commit(root, 'remove a test')
    const r = run(root, process.execPath, [SCRIPT, '--removed', base, head], undefined, { CI: 'true' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`desktop|flow.spec.ts|gone -- ${REASON}`)
  })
})
