// scripts/check-layout-reads.mjs: the one-shot layout reads that failed real runs, as the specs held them, are refused;
// what they became, and the other retrying forms, pass; and the allow file's counts only go down.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, test } from 'vitest'
import { layoutReads } from './check-layout-reads.mjs'

describe('refused: each failed a real run before it was polled', () => {
  test.each([
    ['today-ring: the field a pixel down while the composer opens', 'expect(await field(page).evaluate(el => el.scrollTop)).toBe(0)', [1]],
    ['skill-references: late text moves the trigger', 'const before = await t.boundingBox()\nexpect((await t.boundingBox())!.y).toBe(before!.y)', [2]],
    ['conversation: the read is in a helper of the file', [
      'const scrollState = (page: Page) => page.evaluate(() => { const el = document.querySelector("main")!; return { fromBottom: el.scrollHeight - el.scrollTop } })',
      'expect((await scrollState(page)).fromBottom).toBeLessThanOrEqual(1)',
    ].join('\n'), [2]],
  ])('%s', (_, source, lines) => expect(layoutReads(source)).toEqual(lines))
})

test('refused: expect.soft, arithmetic on a read, a helper through a helper, a destructured property', () => {
  expect(layoutReads([
    'async function top(l: Locator) { return (await l.boundingBox())!.y }',
    'const gap = async (l: Locator) => 10 - await top(l)',
    'expect.soft(await gap(row)).toBe(0)',
    'expect(Math.abs(await top(row) - 4), "stays").toBeLessThan(1)',
    'expect(await row.evaluate(({ offsetHeight }) => offsetHeight)).toBe(28)',
  ].join('\n'))).toEqual([3, 4, 5])
})

test('passes: a poll, a toPass block, a read that is no layout, the names in a string or a comment', () => {
  expect(layoutReads([
    'await expect.poll(() => field(page).evaluate(el => el.scrollTop)).toBe(0)',
    'await expect(async () => { expect((await row.boundingBox())!.y).toBe(0) }).toPass()',
    'expect(await row.evaluate(el => el.textContent)).toBe("scrollTop")',
    '// expect(await row.boundingBox()).toBeNull()',
    'const at = (await row.boundingBox())!.y',
    'expect(at).toBe(0)',
    'await expect(row).toHaveCSS("height", "28px")',
  ].join('\n'))).toEqual([])
})

describe('the allow file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-reads-'))
  afterAll(() => rmSync(dir, { recursive: true }))
  mkdirSync(join(dir, 'e2e/real'), { recursive: true })
  writeFileSync(join(dir, 'e2e/real/a.spec.ts'), 'expect(await a.boundingBox()).toBeNull()\nexpect(await b.boundingBox()).toBeNull()\n')
  const run = allowed => {
    writeFileSync(join(dir, 'allow.json'), JSON.stringify(allowed))
    return spawnSync(process.execPath, [fileURLToPath(new URL('./check-layout-reads.mjs', import.meta.url)), join(dir, 'e2e'), join(dir, 'allow.json')], { encoding: 'utf8' })
  }
  test('the exact count passes', () => expect(run({ 'e2e/real/a.spec.ts': 2 })).toMatchObject({ status: 0, stderr: '' }))
  test('one more than allowed fails, with each line and the fix', () => {
    const r = run({ 'e2e/real/a.spec.ts': 1 })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('await expect.poll(')
    expect(r.stderr).toContain('e2e/real/a.spec.ts:2  expect(await b.boundingBox()).toBeNull()')
  })
  test('one fewer than allowed fails until the number is lowered', () => {
    const r = run({ 'e2e/real/a.spec.ts': 3 })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('lower it to 2')
  })
  test('a spec that is gone fails until its line is', () => {
    const r = run({ 'e2e/real/a.spec.ts': 2, 'e2e/gone.spec.ts': 1 })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('e2e/gone.spec.ts: in check-layout-reads.allow.json, but there is no such spec')
  })
})
