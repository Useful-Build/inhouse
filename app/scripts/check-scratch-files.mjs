// pr-gates (AGENTS.md §5.3, clean before review): a PR may not add a file that only served the work on its branch:
// backups and merge leftovers, logs, editor swap files, macOS screenshots of baselines, anything under the gitignored
// verify/ or .claude/ folders, a hand-off or scratch note anywhere, or a new file in the repo root that isn't one of
// its guides (AGENTS.md §2: no extra guide files there). Only added files count. Same command locally and in CI:
//   node app/scripts/check-scratch-files.mjs <base> [head]     (head defaults to HEAD; run from anywhere in the repo)
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// The files a root may hold. A new one is a rules change (Lane 4), so it edits this list in the same PR.
export const ROOT_FILES = new Set([
  'AGENTS.md', 'REVIEW.md', 'VERIFY.md', 'DESIGN.md', 'FEATURE_MAP.md', 'ROADMAP.md', 'README.md', 'SECURITY.md',
  'CONTRIBUTING.md', 'LICENSE', '.gitignore', '.gitattributes',
])

const RULES = [
  ['a backup or merge leftover', p => /\.(bak|orig|rej|tmp|swp|swo)$|~$/.test(p)],
  ['a log', p => /\.log$/.test(p)],
  ['a Finder file', p => /(^|\/)\.DS_Store$/.test(p)],
  ['a macOS or Windows baseline', p => /-(darwin|win32)\.png$/.test(p)],
  ['a gitignored work folder', p => /^(verify|\.claude)\//.test(p)],
  // A note (.md, .txt or no extension), not code: this check's own files are named for scratch files.
  ['a hand-off or scratch note', p => /(^|\/)[^/.]*(hand-?off|scratch)[^/.]*(\.(md|txt))?$/i.test(p)],
  ['a new file in the repo root', p => !p.includes('/') && !ROOT_FILES.has(p)],
]

export function scratchFiles(paths) {
  const hits = []
  for (const p of paths) {
    const why = RULES.find(([, test]) => test(p))
    if (why) hits.push({ path: p, why: why[0] })
  }
  return hits
}

function main() {
  const [base, head = 'HEAD'] = process.argv.slice(2)
  if (!base) {
    console.error('usage: node app/scripts/check-scratch-files.mjs <base> [head]')
    process.exit(2)
  }
  const out = execFileSync('git', ['-c', 'core.quotepath=off', 'diff', '--name-only', '--diff-filter=A', '--no-renames', `${base}...${head}`], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  })
  const hits = scratchFiles(out.split('\n').filter(Boolean))
  if (hits.length === 0) {
    console.log('scratch files: the PR adds none')
    return
  }
  console.error(`scratch files: the PR adds ${hits.length} file(s) that belong in gitignored verify/<branch>/ or outside the repo (AGENTS.md §5.3):`)
  for (const h of hits) console.error(`  ${h.path}: ${h.why}`)
  process.exit(1)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
