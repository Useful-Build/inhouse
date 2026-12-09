// The scratch-file check: files agents really committed fail it, the repo's own kinds of files pass.
import { describe, expect, test } from 'vitest'
import { scratchFiles } from './check-scratch-files.mjs'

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
    ['.claude/worktrees/x/AGENTS.md', 'a gitignored work folder'],
    ['docs/plans/handoff-2026-12-09.md', 'a hand-off or scratch note'],
    ['scratch.txt', 'a hand-off or scratch note'],
    ['app/e2e/HANDOFF', 'a hand-off or scratch note'],
  ])('%s fails as %s', (path, why) => {
    expect(scratchFiles([path])).toEqual([{ path, why }])
  })

  test('the repo\'s own files pass', () => {
    expect(scratchFiles([
      'AGENTS.md', 'ROADMAP.md', '.gitignore', 'app/src/screens/Today.tsx', 'docs/plans/2026-12-07-open-tools-and-chat-fixes.md',
      'docs/plans/2026-11-21-needs-you-cards-and-panel/screenshots/approvals-dark.png',
      'app/e2e/visual.spec.ts-snapshots/light-act-today-visual-desktop-linux.png', 'app/evals/results/2026-12-01-m7y-dry-run.md',
      'app/scripts/check-scratch-files.mjs', 'app/scripts/check-scratch-files.test.mjs', 'app/src/ui/ScratchPad.tsx',
    ])).toEqual([])
  })
})
