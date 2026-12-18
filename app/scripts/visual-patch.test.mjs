import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { applyCommand, main, planPatch } from './visual-patch.mjs'

const ROOT = '/__w/inhouse/inhouse'
const SNAPS = `${ROOT}/app/e2e/visual.spec.ts-snapshots`
const RESULTS = `${ROOT}/app/e2e-artifacts/visual/results`
// As a real failed shot reports it (a fleet push run's visual-desktop failure, colours and all).
const changedError = name => `Error: \u001b[2mexpect(\u001b[22m\u001b[31mpage\u001b[39m\u001b[2m).\u001b[22mtoHaveScreenshot\u001b[2m(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m failed\n\n  9532 pixels (ratio 0.01 of all image pixels) are different.\n\n  Snapshot: ${name}.png`
const shotAttachments = (name, dir = RESULTS) => [
  { name: `${name}-expected.png`, contentType: 'image/png', path: `${SNAPS}/${name}-visual-desktop-linux.png` },
  { name: `${name}-actual.png`, contentType: 'image/png', path: `${dir}/${name}/${name}-actual.png` },
  { name: `${name}-diff.png`, contentType: 'image/png', path: `${dir}/${name}/${name}-diff.png` },
  { name: 'trace', contentType: 'application/zip', path: `${dir}/${name}/trace.zip` },
]
const result = (status, errors = [], attachments = []) => ({ status, errors: errors.map(message => ({ message })), attachments })
const spec = (title, r) => ({ title, file: 'visual.spec.ts', tests: [{ projectName: 'visual-desktop', results: [r] }] })
const report = (...specs) => ({ config: {}, errors: [], suites: [{ title: 'visual.spec.ts', file: 'visual.spec.ts', specs }] })

describe('planPatch: the baselines a visual run asks for', () => {
  test('a changed shot becomes its actual at the baseline\'s repo path; a passed test adds nothing', () => {
    const r = report(
      spec('dark · act-settings-spend', result('failed', [changedError('dark-act-settings-spend')], shotAttachments('dark-act-settings-spend'))),
      spec('light · today', result('passed')),
    )
    expect(planPatch(r, ROOT)).toEqual({
      files: [{ from: `${RESULTS}/dark-act-settings-spend/dark-act-settings-spend-actual.png`, to: 'app/e2e/visual.spec.ts-snapshots/dark-act-settings-spend-visual-desktop-linux.png', added: false }],
      problems: [],
    })
  })

  test('a missing baseline (Playwright wrote it at the baseline path, then failed) is a new file', () => {
    const name = 'light-new-screen'
    const r = report(spec('light · new-screen', result('failed', [`A snapshot doesn't exist at ${SNAPS}/${name}-visual-desktop-linux.png, writing actual.`], shotAttachments(name).slice(0, 2))))
    expect(planPatch(r, ROOT).files).toEqual([{ from: `${RESULTS}/${name}/${name}-actual.png`, to: `app/e2e/visual.spec.ts-snapshots/${name}-visual-desktop-linux.png`, added: true }])
  })

  test('a test that failed for another reason is named and patches nothing, even beside a changed shot', () => {
    const timeout = result('timedOut', ['Test timeout of 60000ms exceeded.'], [])
    const mixed = result('failed', [changedError('dark-a'), 'Error: locator.click: Target page, context or browser has been closed'], shotAttachments('dark-a'))
    const { files, problems } = planPatch(report(spec('light · b', timeout), spec('dark · a', mixed)), ROOT)
    expect(files).toEqual([])
    expect(problems).toEqual([
      '[visual-desktop] visual.spec.ts › light · b failed for another reason than a changed screenshot: Test timeout of 60000ms exceeded.',
      '[visual-desktop] visual.spec.ts › dark · a failed for another reason than a changed screenshot: Error: locator.click: Target page, context or browser has been closed',
    ])
  })

  test('an actual without its expected, or a baseline outside app/e2e, is a problem, not a guess', () => {
    const lone = shotAttachments('dark-c').filter(a => !a.name.endsWith('-expected.png'))
    const outside = shotAttachments('dark-d').map(a => (a.name.endsWith('-expected.png') ? { ...a, path: `${ROOT}/app/src/dark-d.png` } : a))
    const { files, problems } = planPatch(report(
      spec('dark · c', result('failed', [changedError('dark-c')], lone)),
      spec('dark · d', result('failed', [changedError('dark-d')], outside)),
    ), ROOT)
    expect(files).toEqual([])
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(/dark-c-actual\.png has no matching -expected\.png/)
    expect(problems[1]).toMatch(/isn't a snapshot file under/)
  })

  test('a retried test is judged by its last result', () => {
    const t = { title: 'light · e', file: 'visual.spec.ts', tests: [{ projectName: 'visual-desktop', results: [result('failed', [changedError('light-e')], shotAttachments('light-e')), result('passed')] }] }
    expect(planPatch(report(t), ROOT)).toEqual({ files: [], problems: [] })
  })
})

describe('main: the files, the summary and the exit code', () => {
  const setup = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'visual-patch-'))
    const results = path.join(root, 'app/e2e-artifacts/visual/results')
    const snaps = path.join(root, 'app/e2e/visual.spec.ts-snapshots')
    mkdirSync(path.join(results, 'x'), { recursive: true })
    writeFileSync(path.join(results, 'x/dark-x-actual.png'), 'new pixels')
    const attachments = [
      { name: 'dark-x-expected.png', path: path.join(snaps, 'dark-x-visual-desktop-linux.png') },
      { name: 'dark-x-actual.png', path: path.join(results, 'x/dark-x-actual.png') },
    ]
    const file = path.join(root, 'report.json')
    return { root, file, attachments }
  }

  test('writes the patch at repo paths, prints the apply command for this run, and exits 0', () => {
    const { root, file, attachments } = setup()
    writeFileSync(file, JSON.stringify(report(spec('dark · x', result('failed', [changedError('dark-x')], attachments)))))
    const out = path.join(root, 'patch')
    const summaryFile = path.join(root, 'summary.md')
    const outputFile = path.join(root, 'output.txt')
    const logs = []
    const code = main([file, '--root', root, '--out', out], { GITHUB_RUN_ID: '42', GITHUB_REPOSITORY: 'o/r', GITHUB_STEP_SUMMARY: summaryFile, GITHUB_OUTPUT: outputFile }, l => logs.push(l))
    expect(code).toBe(0)
    expect(readFileSync(path.join(out, 'app/e2e/visual.spec.ts-snapshots/dark-x-visual-desktop-linux.png'), 'utf8')).toBe('new pixels')
    expect(readFileSync(outputFile, 'utf8')).toBe('files=1\n')
    const summary = readFileSync(summaryFile, 'utf8')
    expect(summary).toContain('d=$(mktemp -d) && gh run download 42 -R o/r -n visual-baseline-patch -D "$d" && cp -R "$d"/. . && git add app/e2e/visual.spec.ts-snapshots')
    expect(summary).toContain('- `app/e2e/visual.spec.ts-snapshots/dark-x-visual-desktop-linux.png`')
    expect(logs.some(l => l.startsWith('::warning::1 visual baseline(s) differ'))).toBe(true)
  })

  test('a clean run writes nothing and says so; a problem exits 1 after writing what it can', () => {
    const { root, file, attachments } = setup()
    writeFileSync(file, JSON.stringify(report(spec('light · ok', result('passed')))))
    const outputFile = path.join(root, 'clean.txt')
    expect(main([file, '--root', root, '--out', path.join(root, 'none')], { GITHUB_OUTPUT: outputFile }, () => {})).toBe(0)
    expect(readFileSync(outputFile, 'utf8')).toBe('files=0\n')

    writeFileSync(file, JSON.stringify(report(spec('dark · x', result('failed', [changedError('dark-x')], attachments)), spec('light · y', result('failed', ['Error: boom'], [])))))
    const logs = []
    expect(main([file, '--root', root, '--out', path.join(root, 'mixed')], {}, l => logs.push(l))).toBe(1)
    expect(readFileSync(path.join(root, 'mixed/app/e2e/visual.spec.ts-snapshots/dark-x-visual-desktop-linux.png'), 'utf8')).toBe('new pixels')
    expect(logs).toContain('::error::[visual-desktop] visual.spec.ts › light · y failed for another reason than a changed screenshot: Error: boom')
  })

  test('an actual the report names but the disk lacks, or a report that isn\'t one, is a usage error', () => {
    const { root, file, attachments } = setup()
    writeFileSync(file, JSON.stringify(report(spec('dark · x', result('failed', [changedError('dark-x')], [attachments[0], { ...attachments[1], path: path.join(root, 'gone.png') }])))))
    expect(() => main([file, '--root', root, '--out', path.join(root, 'p')], {}, () => {})).toThrow(/isn't on disk/)
    writeFileSync(file, '{"nope":1}')
    expect(() => main([file, '--root', root, '--out', path.join(root, 'p')], {}, () => {})).toThrow(/not a Playwright JSON report/)
    expect(() => main([file], {}, () => {})).toThrow(/usage/)
  })

  test('the apply command adds each snapshot folder the patch touches', () => {
    expect(applyCommand([{ to: 'app/e2e/a.spec.ts-snapshots/x.png' }, { to: 'app/e2e/visual.spec.ts-snapshots/y.png' }, { to: 'app/e2e/visual.spec.ts-snapshots/z.png' }]))
      .toMatch(/git add app\/e2e\/a\.spec\.ts-snapshots app\/e2e\/visual\.spec\.ts-snapshots$/)
  })
})
