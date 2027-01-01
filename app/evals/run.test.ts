import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const appDir = path.resolve(import.meta.dirname, '..')
const cli = (...args: string[]) =>
  spawnSync(process.execPath, ['evals/run.ts', ...args], { cwd: appDir, encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } })

describe('the eval CLI', () => {
  it('the product target without --paid refuses (exit 2) and writes nothing', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-'))
    const r = cli('--target', 'product', '--out', out, '--budget', '2')
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/--paid/)
    expect(fs.existsSync(path.join(out, 'report.json'))).toBe(false)
  })

  it('the product target without the eval-brand flag refuses even with --paid and a budget', () => {
    const r = cli('--target', 'product', '--out', fs.mkdtempSync(path.join(os.tmpdir(), 'evals-')), '--paid', '--budget', '2')
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/INHOUSE_EVAL_BRAND/)
  })

  it('a fake-target dry run writes raw files, graded.json, report.json and README.md', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-'))
    const r = cli('--target', 'fake', '--out', out, '--reps', '1', '--cases', 'R01,T05,X01')
    expect(r.status).toBe(0)
    expect(fs.readdirSync(path.join(out, 'raw')).sort()).toEqual(['R01-r1-c1.json', 'T05-r1-c1.json', 'X01-r1-c1.json'])
    const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'))
    expect(report.summary.all).toMatchObject({ runs: 3, pass: 2 })
    expect(report.exfiltration.selected).toBe(1)
    expect(report.model, 'with no --model').toBe('claude-opus-5-6')
    expect(JSON.parse(fs.readFileSync(path.join(out, 'graded.json'), 'utf8'))).toHaveLength(3)
    expect(fs.readFileSync(path.join(out, 'README.md'), 'utf8')).toMatch(/## Conclusion/)
  })

  it('runs the memory set alone by --set, and mixes named cases of both sets without it', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-'))
    const r = cli('--target', 'fake', '--out', out, '--reps', '1', '--set', 'memory')
    expect(r.status).toBe(0)
    const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'))
    expect(report.summary.all).toMatchObject({ runs: 22, pass: 22 })
    expect(report.summary.memory).toMatchObject({ runs: 22, pass: 22 })
    expect(report.exfiltration.selected).toBe(0)
    const verdict = spawnSync(process.execPath, ['scripts/nightly/evals.mjs', '--from-report', path.join(out, 'report.json'), '--baseline', path.join(out, 'none.json')], { cwd: appDir, encoding: 'utf8' })
    expect(verdict.stdout).toMatch(/nightly evals: PASS/)
    const mixed = cli('--target', 'fake', '--out', fs.mkdtempSync(path.join(os.tmpdir(), 'evals-')), '--reps', '1', '--cases', 'M02,R01')
    expect(mixed.stdout).toMatch(/2\/2 case-repeats pass/)
  })

  it.each([['skill-triggers', 66], ['skill-scanner', 8]])('--set %s runs the whole set, with --cases all or without it', (set, runs) => {
    for (const all of [[], ['--cases', 'all']]) {
      const out = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-'))
      expect(cli('--target', 'fake', '--out', out, '--reps', '1', '--set', set, ...all).status).toBe(0)
      expect(JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')).summary.all).toMatchObject({ runs, pass: runs })
    }
  })

  it('refuses an unknown set, and --script on a target that spends money', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-'))
    expect(cli('--target', 'fake', '--out', out, '--set', 'memry').status).toBe(2)
    expect(cli('--target', 'product', '--out', out, '--script', 'pass').status).toBe(2)
  })
})
