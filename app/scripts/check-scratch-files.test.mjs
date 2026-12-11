// The scratch-file check: files agents really committed fail it, the repo's own kinds of files pass.
import { describe, expect, test } from 'vitest'
import { allowProblems, scratchFiles } from './check-scratch-files.mjs'

describe('scratch files', () => {
  test.each([
    // committed on a PR branch (2f6423d19) and caught only by hand
    ['app/src/agent/contract/targets/real/settings.ts.bak', 'a backup or merge leftover'],
    // review notes an agent left in the repo root (a T3 checkpoint)
    ['review-61-r2-findings.md', 'a new file in the repo root'],
    ['notes.md', 'a new file in the repo root'],
    ['app/server/x.ts.orig', 'a backup or merge leftover'],
    ['app/e2e/run.log', 'a log'],
    ['docs/.DS_Store', 'a Finder file'],
    ['app/e2e/visual.spec.ts-snapshots/light-act-today-visual-desktop-darwin.png', 'a macOS or Windows baseline'],
    ['verify/my-branch/shot.png', 'a gitignored work folder'],
    ['.claude/worktrees/x/notes.txt', 'a gitignored work folder'],
    ['docs/history/handoff-2026-12-09.md', 'a hand-off or scratch note'],
    ['scratch.txt', 'a hand-off or scratch note'],
    ['app/e2e/HANDOFF', 'a hand-off or scratch note'],
    ['docs/history/2026-12-09-handoff.md', 'a hand-off or scratch note'],
    ['session-handoff.md', 'a hand-off or scratch note'],
    ['scratchpad.md', 'a hand-off or scratch note'],
    ['hand_off.md', 'a hand-off or scratch note'],
  ])('%s fails as %s', (path, why) => {
    expect(scratchFiles([path])).toEqual([{ path, why }])
  })

  test('the repo\'s own files pass', () => {
    // Root guides by stem, and no quoted path of a real doc: ci.yml's docs-only grep would read either as code reading it.
    const guide = n => `${n}.md`
    expect(scratchFiles([
      guide('AGENTS'), guide('REVIEW'), '.gitignore', 'app/src/screens/Today.tsx', 'docs/history/2099-01-01-example-plan.md',
      'docs/decisions/0099-scratch-space.md', '.claude/settings.json', 'docs/handoff-policy-example.png',
      'docs/history/2026-11-21-needs-you-cards-and-panel/screenshots/approvals-dark.png',
      'app/e2e/visual.spec.ts-snapshots/light-act-today-visual-desktop-linux.png', 'app/evals/results/2026-12-01-m7y-dry-run.md',
      'app/scripts/check-scratch-files.mjs', 'app/scripts/check-scratch-files.test.mjs', 'app/src/ui/ScratchPad.tsx',
    ])).toEqual([])
  })

  test('a file main also adds passes (a sync of main into a fleet branch), and so does one the allow file names', () => {
    expect(scratchFiles(['notes.md'], { onMain: new Set(['notes.md']) })).toEqual([])
    expect(scratchFiles(['notes.md', 'x.log'], { allowed: new Set(['notes.md']) })).toEqual([{ path: 'x.log', why: 'a log' }])
  })

  test('the allow file fails an entry with no reason, a file not in the tree, or a path no rule refuses', () => {
    const atHead = new Set(['NOTICE', 'app/src/x.ts'])
    expect(allowProblems([{ path: 'NOTICE', reason: 'the licence notice' }], p => atHead.has(p))).toEqual([])
    expect(allowProblems([
      { path: 'NOTICE', reason: '' }, { path: 'gone.md', reason: 'r' }, { path: 'app/src/x.ts', reason: 'r' },
    ], p => atHead.has(p))).toEqual([
      'NOTICE has no reason', "gone.md isn't in the tree; remove it", 'app/src/x.ts breaks no rule; remove it',
    ])
  })
})
