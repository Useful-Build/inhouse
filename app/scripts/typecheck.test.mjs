import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'

const SCRIPT = fileURLToPath(new URL('./typecheck.mjs', import.meta.url))
let root = ''

const write = (file, text) => writeFileSync(path.join(root, file), text)
function typecheck() {
  const r = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' })
  return { code: r.status, output: r.stdout + r.stderr }
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'typecheck-'))
  for (const project of ['one', 'two']) {
    mkdirSync(path.join(root, project))
    write(`tsconfig.${project}.json`, JSON.stringify({ compilerOptions: { noEmit: true, strict: true, types: [], lib: ['ES2023'] }, include: [project] }))
    write(`${project}/a.ts`, 'export const a: number = 1\n')
  }
  write('tsconfig.json', JSON.stringify({ files: [], references: [{ path: './tsconfig.one.json' }, { path: './tsconfig.two.json' }] }))
})
afterEach(() => rmSync(root, { recursive: true }))

test('an error in any project fails the run, and fails it again when nothing changed', () => {
  expect(typecheck()).toEqual({ code: 0, output: '' })
  write('two/a.ts', "export const a: number = 'x'\n")
  for (let run = 0; run < 2; run++) {
    const { code, output } = typecheck()
    expect(code).toBe(1)
    expect(output).toContain('two/a.ts(1,14): error TS2322')
  }
  write('two/a.ts', 'export const a: number = 2\n')
  expect(typecheck()).toEqual({ code: 0, output: '' })
})

test('a changed file older than the last run is still checked', () => {
  expect(typecheck().code).toBe(0)
  write('one/a.ts', "export const a: number = 'x'\n")
  utimesSync(path.join(root, 'one/a.ts'), 1, 1)
  expect(typecheck().code).toBe(1)
})

test('a tightened option applies to files that did not change', () => {
  write('one/a.ts', 'export function f(unused: number) { return 1 }\n')
  expect(typecheck().code).toBe(0)
  const config = JSON.parse(readFileSync(path.join(root, 'tsconfig.one.json'), 'utf8'))
  config.compilerOptions.noUnusedParameters = true
  write('tsconfig.one.json', JSON.stringify(config))
  expect(typecheck().output).toContain('error TS6133')
})
