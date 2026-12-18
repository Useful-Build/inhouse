// Declared test renames (renames.mjs): a removal is only a rename when the same file has the same test body under a new
// title. Each rule has a case that pairs and a near miss that doesn't; the properties rename, edit and delete tests in
// generated files.
import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { declaredTest, lex, renameVerdicts, testCalls } from './renames.mjs'

const PATH = 'app/x.test.ts'
const line = (title, file = 'x.test.ts', project = 'node') => `${project}|${file}|${title} -- renamed, same assertions`
/** Each line's verdict: the head title it pairs with, or why not. */
const verdicts = (before, after, titles, { path = PATH, file, project } = {}) =>
  renameVerdicts(titles.map((t, i) => ({ line: i + 1, text: line(t, file, project) })), { [path]: { before, after } }).map(v => v.renamed ?? `NO: ${v.why}`)

const file = (...tests) => `import { describe, expect, test } from 'vitest'\nimport { f } from './f'\n\n${tests.join('\n\n')}\n`
const t = (title, body = 'expect(f(1)).toBe(1)', fn = 'test') => `${fn}('${title}', () => {\n  ${body}\n})`
const suite = (title, ...tests) => `describe('${title}', () => {\n${tests.join('\n\n')}\n})`

describe('a rename in its own file', () => {
  test('the same body under a new title pairs, whatever the whitespace and comments', () => {
    const after = file(`test('adds again', () => {\n      // a note\n  expect( f(1) )\n    .toBe(1)\n})`)
    expect(verdicts(file(t('adds')), after, ['adds'])).toEqual(["'adds again'"])
  })
  test('a changed body does not', () => {
    expect(verdicts(file(t('adds')), file(t('adds again', 'expect(f(1)).toBe(2)')), ['adds'])).toEqual(['NO: no new plain test at the head has the same body (one new test pairs with one removed test)'])
  })
  test('a deleted test does not, even beside an unrelated new one', () => {
    const before = file(t('adds'), t('keeps', 'expect(f(2)).toBe(2)'))
    expect(verdicts(before, file(t('keeps', 'expect(f(2)).toBe(2)')), ['adds'])).toEqual(['NO: no new plain test at the head has the same body (one new test pairs with one removed test)'])
    expect(verdicts(before, file(t('keeps', 'expect(f(2)).toBe(2)'), t('new', 'expect(f(3)).toBe(3)')), ['adds'])).toEqual(['NO: no new plain test at the head has the same body (one new test pairs with one removed test)'])
  })
  test('a rename that also skips it, or changes its options or its function, does not', () => {
    for (const after of [t('adds again', undefined, 'test.skip'), t('adds again', undefined, 'it'), `test('adds again', { retry: 3 }, () => {\n  expect(f(1)).toBe(1)\n})`]) {
      expect(verdicts(file(t('adds')), file(after), ['adds'])).toEqual(['NO: no new plain test at the head has the same body (one new test pairs with one removed test)'])
    }
  })
  test('a test moved into a new describe is a rename; its describe renamed too', () => {
    expect(verdicts(file(suite('sums', t('adds'))), file(suite('totals', t('adds'))), ['sums > adds'])).toEqual(["'totals' > 'adds'"])
    expect(verdicts(file(t('adds')), file(suite('sums', t('adds'))), ['adds'])).toEqual(["'sums' > 'adds'"])
  })
  test("a Playwright title joins its describes with ' › '", () => {
    const before = `test.describe('page', () => {\n  test('shows it', async ({ page }) => {\n    await page.goto('/')\n  })\n})\n`
    const after = before.replace("'shows it'", "'shows the page'")
    expect(verdicts(before, after, ['page › shows it'], { path: 'app/e2e/x.spec.ts', file: 'x.spec.ts', project: 'desktop' })).toEqual(["'page' > 'shows the page'"])
  })
  test('a title with a value in it, an escape, a wrapped callback and fast-check props pair too', () => {
    expect(verdicts(file('const MAX = 5', t('${MAX}').replace(/'/g, '`')), file('const MAX = 5', t('${MAX} at most').replace(/'/g, '`')), ['5'])).toEqual(['`${MAX} at most`'])
    expect(verdicts(file(t("it\\'s one")), file(t("it\\'s still one")), ["it's one"])).toEqual(["'it\\'s still one'"])
    expect(verdicts(file("test('wraps', t(async s => {\n  expect(s).toBe(1)\n}))"), file("test('wraps it', t(async s => {\n  expect(s).toBe(1)\n}))"), ['wraps'])).toEqual(["'wraps it'"])
    expect(verdicts(file("test('waits', async () => {\n  expect(1).toBe(1)\n}, 120_000)"), file("test('waits long', async () => {\n  expect(1).toBe(1)\n}, 120_000)"), ['waits'])).toEqual(["'waits long'"])
    expect(verdicts(file("test('waits', async () => {\n  expect(1).toBe(1)\n}, 120_000)"), file("test('waits long', async () => {\n  expect(1).toBe(1)\n}, 5_000)"), ['waits'])).toEqual(['NO: no new plain test at the head has the same body (one new test pairs with one removed test)'])
    const prop = name => `test.prop([fc.nat()])('${name}', n => {\n  expect(n).toBeGreaterThanOrEqual(0)\n})`
    expect(verdicts(file(prop('naturals')), file(prop('naturals are never negative')), ['naturals'])).toEqual(["'naturals are never negative'"])
  })
})

describe('two tests, swapped or chained', () => {
  const A = 'expect(f(1)).toBe(1)'
  const B = 'expect(f(2)).toBe(2)'
  test('titles swapped between two bodies remove no id; a line naming one still finds it at the head', () => {
    expect(verdicts(file(t('one', A), t('two', B)), file(t('one', B), t('two', A)), ['one'])).toEqual(['NO: a test at the head can still make this title'])
  })
  test('both renamed, crosswise in the file, each pairs with its own body', () => {
    expect(verdicts(file(t('one', A), t('two', B)), file(t('second', B), t('first', A)), ['one', 'two'])).toEqual(["'first'", "'second'"])
  })
  test('a chain (two becomes three, one becomes two) is not paired: two is no new title', () => {
    expect(verdicts(file(t('one', A), t('two', B)), file(t('two', A), t('three', B)), ['one'])).toEqual(['NO: no new plain test at the head has the same body (one new test pairs with one removed test)'])
  })
  test('one new test pairs with one removed test, even when two had the same body', () => {
    expect(verdicts(file(t('one', A), t('also one', A)), file(t('first', A)), ['one', 'also one'])).toEqual(["'first'", 'NO: no new plain test at the head has the same body (one new test pairs with one removed test)'])
    expect(verdicts(file(t('one', A), t('kept', A)), file(t('first', A), t('kept', A)), ['one'])).toEqual(["'first'"])
  })
})

describe('.each rows', () => {
  const each = (table, title) => `test.each(${table})('${title}', (a, b) => {\n  expect(f(a)).toBe(b)\n})`
  const ROWS = '[[1, 1], [2, 2]]'
  test('every row of a renamed call pairs with the one new call', () => {
    expect(verdicts(file(each(ROWS, 'maps %i')), file(each(ROWS, 'f maps %i to itself')), ['maps 1', 'maps 2'])).toEqual(["'f maps %i to itself'", "'f maps %i to itself'"])
    const named = (title) => `test.for([{ n: 1 }])('${title}', ({ n }) => {\n  expect(f(n)).toBe(n)\n})`
    expect(verdicts(file(named('n is $n')), file(named('f keeps $n')), ['n is 1'])).toEqual(["'f keeps $n'"])
  })
  test('a row dropped with the rename does not pair', () => {
    expect(verdicts(file(each(ROWS, 'maps %i')), file(each('[[1, 1]]', 'f maps %i to itself')), ['maps 1', 'maps 2'])).toEqual(Array(2).fill('NO: no new plain test at the head has the same body (one new test pairs with one removed test)'))
  })
  test('a row dropped under the same title still finds the call at the head', () => {
    expect(verdicts(file(each(ROWS, 'maps %i')), file(each('[[1, 1]]', 'maps %i')), ['maps 2'])).toEqual(['NO: a test at the head can still make this title'])
  })
  test("a table kept elsewhere, spread or tagged can lose a row with no change to the call: never paired", () => {
    for (const table of ['ROWS', '[...ROWS]', '[[1, 1], ...more]']) {
      expect(verdicts(file(`const ROWS = ${ROWS}`, each(table, 'maps %i')), file(`const ROWS = [[1, 1]]`, each(table, 'f maps %i')), ['maps 1'])).toEqual(['NO: its test at the base is not plain: its .each or .for table is not an array written inline'])
    }
    const tagged = title => `test.each\`\n  a | b\n  \${1} | \${1}\n\`('${title}', ({ a, b }) => {\n  expect(f(a)).toBe(b)\n})`
    expect(verdicts(file(tagged('maps $a')), file(tagged('f maps $a')), ['maps 1'])).toEqual(['NO: its test at the base is not plain: its .each or .for table is not an array written inline'])
  })
  test('a test inside describe.each is never paired', () => {
    const before = `describe.each([1, 2])('n %i', n => {\n${t('adds')}\n})`
    expect(verdicts(file(before), file(before.replace("'adds'", "'adds again'")), ['n 1 > adds'])).toEqual(['NO: its test at the base is not plain: it is inside a describe.each'])
  })
})

describe('only plain tests pair', () => {
  test('a test in a loop, a condition, a helper or after an else is not plain', () => {
    const cases = [
      [`for (const n of [1, 2]) test(\`n \${n}\`, () => {\n  expect(f(n)).toBe(n)\n})`, 'n 1', 'it is not a statement of its own (after an if, a loop head or an arrow)'],
      [`for (const n of [1, 2]) {\n  test(\`n \${n}\`, () => {\n    expect(f(n)).toBe(n)\n  })\n}`, 'n 1', 'it is inside a function, a loop, a condition or an object'],
      [`if (process.env.X) test('adds', () => {\n  expect(f(1)).toBe(1)\n})`, 'adds', 'it is not a statement of its own (after an if, a loop head or an arrow)'],
      [`const make = () => test('adds', () => {\n  expect(f(1)).toBe(1)\n})`, 'adds', 'it is not a statement of its own (after an if, a loop head or an arrow)'],
      [`if (process.env.X) {\n} else\n  test('adds', () => {\n    expect(f(1)).toBe(1)\n  })`, 'adds', 'it is not a statement of its own (after an if, a loop head or an arrow)'],
      [`async function rows() { return [] }\nfor await (const n of rows()) test('adds', () => {\n  expect(f(1)).toBe(1)\n})`, 'adds', 'it is not a statement of its own (after an if, a loop head or an arrow)'],
    ]
    for (const [src, title, why] of cases) {
      expect(verdicts(file(src), file(src.replace(/`n |'adds'/, m => (m === "'adds'" ? "'adds again'" : '`n again '))), [title])).toEqual([`NO: its test at the base is not plain: ${why}`])
    }
  })
  test('a test after a return or a throw that can end its describe first is not plain', () => {
    const WHY = 'NO: its test at the base is not plain: it comes after a return or a throw that can end its body first'
    const bodies = [
      'return',
      "throw new Error('x')",
      'if (!process.env.X) return',
      'if (!process.env.X) {\n    return\n  }',
      'if (process.env.X) {\n  } else {\n    return\n  }',
      'for (const n of [1]) {\n    if (n) throw new Error(String(n))\n  }',
      'while (process.env.X) {\n    return\n  }',
      "try {\n    f(1)\n  } catch {\n    return\n  }",
    ]
    for (const stop of bodies) {
      const before = file(suite('sums', t('first', 'expect(f(2)).toBe(2)'), `  ${stop}`, t('adds')))
      expect(verdicts(before, before.replace("'adds'", "'adds again'"), ['sums > adds'])).toEqual([WHY])
      // The test before the stop still runs every time, so it still pairs.
      expect(verdicts(before, before.replace("'first'", "'first again'"), ['sums > first'])).toEqual(["'sums' > 'first again'"])
    }
    // A return inside a helper function's own body ends only the helper.
    const helper = file(suite('sums', 'const one = () => {\n    return 1\n  }', t('adds')))
    expect(verdicts(helper, helper.replace("'adds'", "'adds again'"), ['sums > adds'])).toEqual(["'sums' > 'adds again'"])
  })
  test('the repo leaves semicolons out: a test after a value on the line before is plain', () => {
    for (const head of ["const X = 'x'", 'const n = rows.length', 'const ok = (v: unknown) => v as Record<string, unknown>', 'const one = rows.find(r => r.id === 1)!', 'const re = /a\\/b/g']) {
      expect(verdicts(file(head, t('adds')), file(head, t('adds again')), ['adds'])).toEqual(["'adds again'"])
    }
  })
  test('a test the reader cannot see (a custom test function) leaves the line Lane 4', () => {
    const custom = title => `const it2 = test.extend({})\nit2('${title}', () => {\n  expect(f(1)).toBe(1)\n})`
    expect(verdicts(file(custom('adds')), file(custom('adds again')), ['adds'])).toEqual(['NO: no test at the base makes this title'])
  })
  test('a title that more than one call could make is not paired', () => {
    const dyn = 'test(name, () => {\n  expect(f(1)).toBe(1)\n})'
    expect(verdicts(file(t('adds'), dyn), file(t('adds again'), dyn), ['adds'])).toEqual(['NO: 2 tests at the base could make this title'])
  })
})

describe('lines that are never a rename', () => {
  const lines = texts => renameVerdicts(texts.map((text, i) => ({ line: i + 1, text })), { [PATH]: { before: file(t('adds')), after: file(t('adds again')) } }).map(v => v.why)
  test('a whole file, a title stem, a project, no reason or a path out of app/', () => {
    expect(lines(['node|x.test.ts -- gone', 'node|x.test.ts|add* -- varies', 'node -- all', 'node|x.test.ts|adds', 'node|../x.test.ts|adds -- up', 'node|x.ts|adds -- not a test', 'node|/x.test.ts|adds -- absolute'])).toEqual([
      "it doesn't name one test (project|file|title -- why)",
      'a title stem names a test whose title varies, so it is never paired',
      "it doesn't name one test (project|file|title -- why)",
      "it doesn't name one test (project|file|title -- why)",
      'its file is not a test file under app/',
      'its file is not a test file under app/',
      'its file is not a test file under app/',
    ])
  })
  test('a file not read at both ends (deleted, moved, or not in the change)', () => {
    for (const s of [{}, { [PATH]: { before: file(t('adds')), after: null } }, { [PATH]: { before: null, after: file(t('adds again')) } }]) {
      expect(renameVerdicts([{ line: 1, text: line('adds') }], s)[0].why).toBe('its test file was not read at both the base and the head (gone, moved or unchanged)')
    }
  })
  test('text the reader cannot be sure of', () => {
    for (const [bad, why] of [["const s = 'open", 'a string that never closes (line 7)'], ['const r = /open', 'a regex that never closes (line 7)'], ['/* open', 'a comment that never closes (line 7)'], ['const t = `open', 'a template that never closes'], ['f(()', "a bracket that never closes"], ['f(]', "brackets that don't match"]]) {
      expect(verdicts(file(t('adds')), file(t('adds again')) + bad, ['adds'])).toEqual([`NO: its test file can't be read for sure (${why})`])
    }
  })
  test("declaredTest maps a Vitest id's file from app/ and a Playwright id's from app/e2e/", () => {
    expect(declaredTest('hub/node|hub/a/b.test.ts|x > y -- z')).toEqual({ path: 'app/hub/a/b.test.ts', title: 'x > y' })
    expect(declaredTest('runner/node|runner/test/a.test.ts|x -- z')).toEqual({ path: 'app/runner/test/a.test.ts', title: 'x' })
    expect(declaredTest('server|server/a.test.ts|x -- z')).toEqual({ path: 'app/server/a.test.ts', title: 'x' })
    expect(declaredTest('api|api/library.spec.ts|x › y -- z')).toEqual({ path: 'app/e2e/api/library.spec.ts', title: 'x › y' })
    expect(declaredTest('desktop|chat.spec.ts|x -- z')).toEqual({ path: 'app/e2e/chat.spec.ts', title: 'x' })
  })
})

describe('the reader', () => {
  test('a regex, a string or a template with brackets in it, and a non-null mark before a division', () => {
    const src = "const a = /[)\\]'}]/.test(s) ? `${n! / 2}(` : ')' + \"{\"\nconst b = !/x/.test(s)"
    expect(lex(src).map(x => x.k)).toEqual(['id', 'id', 'p', 're', 'p', 'id', 'p', 'id', 'p', 'p', 'tpl', 'p', 'str', 'p', 'str', 'id', 'id', 'p', 'p', 're', 'p', 'id', 'p', 'id', 'p'])
  })
  test('finds every test in a file with hooks, skips, steps and options around them', () => {
    const src = [
      "test.describe('page', () => {",
      "  test.use({ viewport: { width: 1, height: 1 } })",
      "  test.skip(({ browserName }) => browserName === 'webkit', 'no webkit')",
      "  test.beforeEach(async ({ page }) => { await page.goto('/') })",
      "  test('one', { tag: '@x' }, async ({ page }) => {",
      "    await test.step('inner', async () => {})",
      '  })',
      "  test.fixme('two', async () => {})",
      "  test.describe.serial('more', () => {",
      "    it.todo('three')",
      '  })',
      '})',
    ].join('\n')
    expect(testCalls(src).map(c => [c.title, c.notPlain])).toEqual([["'page' > 'one'", null], ["'page' > 'two'", null], ["'page' > 'more' > 'three'", null]])
  })
})

// Generated files: tests with titles from a small alphabet and bodies from a few lines (so some bodies repeat), some
// renamed (a new title no old one can be), the order shuffled and the bodies reindented.
const title = fc.stringMatching(/^[a-z][a-z ]{0,10}[a-z]$/)
const body = fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 3 }).map(ks => ks.map(k => `expect(f(${k})).toBe(${k})`))
const tests = fc.uniqueArray(fc.record({ title, body }), { minLength: 1, maxLength: 8, selector: x => x.title })
const render = (list, indent = '  ') => file(...list.map(x => `test('${x.title}', () => {\n${x.body.map(l => indent + l).join('\n')}\n})`))
const plan = tests.chain(list => fc.record({
  list: fc.constant(list),
  renamed: fc.subarray(list.map((_, i) => i), { minLength: 1 }),
  order: fc.shuffledSubarray(list.map((_, i) => i), { minLength: list.length, maxLength: list.length }),
  indent: fc.constantFrom('  ', '    ', '\t'),
}))
const run = ({ list, renamed, order, indent }, change = x => x) => {
  const head = order.map(i => (renamed.includes(i) ? { ...list[i], title: `R${i} ${list[i].title}` } : list[i]))
  return renameVerdicts(renamed.map(i => ({ line: i, text: line(list[i].title) })), { [PATH]: { before: render(list), after: render(change(head, renamed.map(i => `R${i} ${list[i].title}`)), indent) } })
}

describe('generated files', () => {
  test('pure renames all pair, whatever the order and the indent', () => {
    fc.assert(fc.property(plan, p => {
      expect(run(p).filter(v => v.why)).toEqual([])
    }))
  })
  test('a renamed test whose body changed leaves at least one line unpaired', () => {
    fc.assert(fc.property(plan, fc.nat(), (p, n) => {
      const verdicts = run(p, (head, fresh) => {
        const target = fresh[n % fresh.length]
        return head.map(x => (x.title === target ? { ...x, body: [...x.body, 'expect(f(9)).toBe(9)'] } : x))
      })
      expect(verdicts.filter(v => v.why).length).toBeGreaterThanOrEqual(1)
    }))
  })
  test('a deleted test among renamed ones leaves at least one line unpaired', () => {
    fc.assert(fc.property(plan, fc.nat(), (p, n) => {
      const verdicts = run(p, (head, fresh) => head.filter(x => x.title !== fresh[n % fresh.length]))
      expect(verdicts.filter(v => v.why).length).toBeGreaterThanOrEqual(1)
    }))
  })
})
