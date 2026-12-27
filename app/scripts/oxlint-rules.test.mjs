// Probes for the lint rules in .oxlintrc.json that stop a kind of bug: each case is the shape of real code that went
// wrong here, run through the real config in a scratch folder. It must fail, and its fixed version must pass.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const app = fileURLToPath(new URL('..', import.meta.url))
const bin = join(app, 'node_modules', '.bin')
const config = JSON.parse(readFileSync(join(app, '.oxlintrc.json'), 'utf8'))

/** The rules that `files` (path to text) break, in order. */
function broken(files) {
  const root = mkdtempSync(join(tmpdir(), 'oxlint-rules-'))
  try {
    const { $schema: _, ...rules } = config
    writeFileSync(join(root, '.oxlintrc.json'), JSON.stringify(rules))
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'es2023', lib: ['ES2023', 'DOM'], jsx: 'preserve', module: 'esnext', moduleResolution: 'bundler', types: [] } }))
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    const run = spawnSync(join(bin, 'oxlint'), ['--quiet', '--format', 'json'], { cwd: root, encoding: 'utf8', env: { ...process.env, OXLINT_TSGOLINT_PATH: join(bin, 'tsgolint') } })
    if (run.status !== 0 && run.status !== 1) throw new Error(`oxlint did not run: ${run.stdout}${run.stderr}`)
    return JSON.parse(run.stdout).diagnostics.map(d => d.code)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const AGENT = 'declare const agent: { save(on: boolean): Promise<void> }\ndeclare const toast: (text: string) => void\n'
const PDF = 'declare function Document(p: { onLoad: (pdf: { page(): Promise<number> }) => void }): null\ndeclare const show: (n: number) => void\ndeclare const failed: () => void\n'
const REFUSED = "declare const refused: 'exhausted' | 'parked' | 'run_live'\nexport function next(): string {\n"

const CASES = [
  ['a write nobody waits for, with a toast that says it worked', 'typescript(no-floating-promises)',
    { 'src/a.ts': `${AGENT}export const off = () => { agent.save(false); toast('It is off') }\n` },
    { 'src/a.ts': `${AGENT}export const off = () => { agent.save(false).then(() => toast('It is off'), () => {}) }\n` }],
  ['an async callback whose failure nobody hears', 'typescript(no-misused-promises)',
    { 'src/a.tsx': `${PDF}export const A = () => <Document onLoad={async pdf => { show(await pdf.page()) }} />\n` },
    { 'src/a.tsx': `${PDF}export const A = () => <Document onLoad={pdf => { pdf.page().then(show, failed) }} />\n` }],
  ['a switch that skips a case and has no default', 'typescript(switch-exhaustiveness-check)',
    { 'server/a.ts': `${REFUSED}  switch (refused) {\n    case 'exhausted': return 'next'\n    case 'parked': return 'files'\n  }\n  return ''\n}\n` },
    { 'server/a.ts': `${REFUSED}  switch (refused) {\n    case 'exhausted': return 'next'\n    default: return 'files'\n  }\n}\n` }],
  ['an await on something that is no promise', 'typescript(await-thenable)',
    { 'server/a.ts': 'declare const read: () => Promise<number>\nexport const f = async () => { await read }\n' },
    { 'server/a.ts': 'declare const read: () => Promise<number>\nexport const f = async () => { await read() }\n' }],
  ['an optional value read as if it were always there', 'eslint(no-unsafe-optional-chaining)',
    { 'shared/a.ts': 'export const f = (x?: { a?: { b: number } }) => (x?.a as { b: number }).b\n' },
    { 'shared/a.ts': 'export const f = (x?: { a?: { b: number } }) => x?.a?.b\n' }],
  ['a screen that takes the tooltip from under our own', 'eslint(no-restricted-imports)',
    { 'src/screens/a.ts': "export { Tooltip } from '@/components/ui/tooltip'\n" },
    { 'src/screens/a.ts': "export { Tooltip } from '../ui/tooltip'\n", 'src/ui/tooltip.ts': "export { Tooltip } from '@/components/ui/tooltip'\n", 'src/main.ts': "export { TooltipProvider } from '@/components/ui/tooltip'\n" }],
  ['a screen that takes the sheet from under our own', 'eslint(no-restricted-imports)',
    { 'src/screens/a.ts': "export { SheetContent } from '@/components/ui/sheet'\n" },
    { 'src/screens/a.ts': "export { SheetContent } from '../ui/sheet'\n", 'src/ui/sheet.ts': "export { SheetContent } from '@/components/ui/sheet'\n" }],
]

describe('the lint rules that stop a kind of bug', () => {
  test.each(CASES)('%s fails (%s), and its fix passes', (_what, rule, bad, good) => {
    expect(broken(bad)).toEqual([rule])
    expect(broken(good)).toEqual([])
  })

  // CI's lint jobs install only app/'s packages. A rule that reads types would see less there than on a laptop that has
  // the hub's and the runner's too, and the two would disagree.
  test('rules that read types leave out the packages whose types CI does not have', () => {
    const { 'src/a.ts': floating } = CASES[0][2]
    expect(broken({ 'hub/a.ts': floating, 'runner/a.ts': floating })).toEqual([])
  })
})

// The rules of oxlint's `correctness` group (and the ones it flags by default) this repo turns off, by why.
const OFF = {
  'advice for the React Compiler, which the app does not use':
    ['react/refs', 'react/set-state-in-effect', 'react/immutability', 'react/globals', 'react/preserve-manual-memoization', 'react/purity'],
  'its hits are effects that leave a value out on purpose, and it matches no past bug':
    ['react-hooks/exhaustive-deps'],
  'the code that cleans text names invisible and control characters on purpose':
    ['eslint/no-misleading-character-class', 'eslint/no-control-regex'],
  'style, or a shape Playwright, React tests and generators need; the type check already refuses unused names':
    ['eslint/no-unused-vars', 'eslint/no-empty-pattern', 'eslint/require-yield', 'eslint/no-unused-expressions', 'eslint/no-useless-escape', 'react/no-children-prop'],
  'reads types, and none of its hits here is a bug':
    ['typescript/unbound-method', 'typescript/no-base-to-string', 'typescript/no-misused-spread', 'typescript/restrict-template-expressions', 'typescript/require-array-sort-compare', 'typescript/no-meaningless-void-operator', 'typescript/no-redundant-type-constituents', 'typescript/no-useless-default-assignment'],
}

// And the rules it turns off for some files only.
const OFF_IN = {
  'a base-owned file holds a component and its variants':
    [['src/components/ui/**'], ['react/only-export-components']],
  'a registry is what reaches into the packs':
    [['server/packs/*', 'hub/packs/*', 'shared/packs/*'], ['no-restricted-imports']],
  'a test imports whatever it tests':
    [['**/*.test.*', '**/testing/**'], ['no-restricted-imports']],
  'files from before the limit, each named':
    [expect.any(Array), ['max-lines']],
  'a build that must fail its check has a dead branch':
    [['scripts/check-hub-build-fixtures/**'], ['eslint/no-constant-condition']],
  'a hole in a list is what it tests':
    [['hub/codemode/api.test.ts'], ['eslint/no-sparse-arrays']],
  'a test awaits what may answer at once, and runs code from a string':
    [['**/*.test.*', '**/testing/**', 'e2e/**', 'evals/**'], ['typescript/await-thenable', 'typescript/no-implied-eval']],
  'read types that CI does not install for these folders':
    [['hub/**', 'runner/**', 'test/**', 'connector-kit/**', 'scripts/**', '**/*.{js,mjs}'],
      ['typescript/await-thenable', 'typescript/no-array-delete', 'typescript/no-duplicate-type-constituents', 'typescript/no-floating-promises', 'typescript/no-for-in-array', 'typescript/no-implied-eval', 'typescript/no-misused-promises', 'typescript/no-unsafe-unary-minus', 'typescript/switch-exhaustiveness-check']],
}
const offIn = rules => Object.keys(rules).filter(rule => rules[rule] === 'off')

test('every rule turned off has its reason here, for the whole app or for some files', () => {
  expect(offIn(config.rules).sort()).toEqual(Object.values(OFF).flat().sort())
  expect(config.overrides.map(o => [o.files, offIn(o.rules)]).filter(([, off]) => off.length > 0)).toEqual(Object.values(OFF_IN))
})
