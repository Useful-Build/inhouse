// pr-gates (AGENTS.md §5.3, clean before review): a PR may not add a file that only served the work on its branch:
// backups and merge leftovers, logs, editor swap files, macOS screenshots of baselines, anything under the gitignored
// verify/ or .claude/worktrees/ folders, a hand-off or scratch note anywhere, or a new file in the repo root that isn't
// one of its guides (AGENTS.md §2: no extra guide files there). Only added files count, and not one main's side of the merge
// base also adds (a PR that brings main into a fleet/<topic> branch carries main's files again; they passed in their
// own PR). An exception goes in check-scratch-files.allow.json: the path and a reason; an entry whose file is gone at
// head or that no rule refuses fails. Same command locally and in CI, from anywhere in the repo:
//   node app/scripts/check-scratch-files.mjs <base> [head]     (head defaults to HEAD; needs origin/main)
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const MAIN = 'origin/main'

// The files a root may hold. A new one is a rules change (Lane 4), so it edits this list in the same PR. The guides are
// built from their stems: ci.yml's changes job reads a quoted `<name>.md` anywhere in app/ code as code that reads that
// doc, which would take the docs-only fast path away from every PR that edits a guide.
const GUIDES = ['AGENTS', 'REVIEW', 'VERIFY', 'DESIGN', 'FEATURE_MAP', 'ROADMAP', 'README', 'SECURITY', 'CONTRIBUTING']
export const ROOT_FILES = new Set([...GUIDES.map(n => `${n}.md`), 'LICENSE', '.gitignore', '.gitattributes'])

const RULES = [
  ['a backup or merge leftover', p => /\.(bak|orig|rej|tmp|swp|swo)$|~$/.test(p)],
  ['a log', p => /\.log$/.test(p)],
  ['a Finder file', p => /(^|\/)\.DS_Store$/.test(p)],
  ['a macOS or Windows baseline', p => /-(darwin|win32)\.png$/.test(p)],
  // As .gitignore has them: a deliberately committed .claude/settings.json is fine.
  ['a gitignored work folder', p => /^(verify|\.claude\/worktrees)\//.test(p)],
  // A note (.md, .txt or no extension) whose name starts or ends with the word: `handoff-2026-12-09.md`, `HANDOFF`,
  // `scratch.txt`, `2026-12-09-handoff.md`, `scratchpad.md`. Not code (this check's own files), and not a doc that only
  // mentions it mid-name (`0033-scratch-space.md`).
  ['a hand-off or scratch note', p => /(^|\/)(hand[-_]?off|scratch(pad)?)([-_][^/.]*)?(\.(md|txt))?$|[-_](hand[-_]?off|scratch(pad)?)(\.(md|txt))?$/i.test(p)],
  ['a new file in the repo root', p => !p.includes('/') && !ROOT_FILES.has(p)],
]

// The added paths that break a rule, minus those main also adds and those the allow file names.
export function scratchFiles(paths, { onMain = new Set(), allowed = new Set() } = {}) {
  const hits = []
  for (const p of paths) {
    const why = RULES.find(([, test]) => test(p))
    if (why && !onMain.has(p) && !allowed.has(p)) hits.push({ path: p, why: why[0] })
  }
  return hits
}

// The allow file's problems: an entry with no reason, whose file isn't there at head, or that no rule refuses.
// `existsAtHead(path)` says whether head has the file.
export function allowProblems(entries, existsAtHead) {
  const problems = []
  for (const e of entries) {
    if (!e.reason?.trim()) problems.push(`${e.path} has no reason`)
    else if (!existsAtHead(e.path)) problems.push(`${e.path} isn't in the tree; remove it`)
    else if (!RULES.some(([, test]) => test(e.path))) problems.push(`${e.path} breaks no rule; remove it`)
  }
  return problems
}

function main() {
  const [base, head = 'HEAD'] = process.argv.slice(2)
  if (!base) {
    console.error('usage: node app/scripts/check-scratch-files.mjs <base> [head]')
    process.exit(2)
  }
  const git = args => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  // A missing main would fail a sync PR whole: say so instead.
  git(['rev-parse', '--verify', '-q', `${MAIN}^{commit}`])
  // Paths come out from the repo root wherever this runs (no pathspec, and git's default is not --relative).
  const addedIn = range => git(['diff', '--name-only', '--diff-filter=A', '--no-renames', range]).split('\n').filter(Boolean)
  const atHead = new Set(git(['ls-tree', '-r', '--name-only', head]).split('\n').filter(Boolean))
  const entries = JSON.parse(readFileSync(new URL('./check-scratch-files.allow.json', import.meta.url), 'utf8'))
  const problems = allowProblems(entries, p => atHead.has(p))
  const hits = scratchFiles(addedIn(`${base}...${head}`), { onMain: new Set(addedIn(`${base}...${MAIN}`)), allowed: new Set(entries.map(e => e.path)) })
  if (problems.length) {
    console.error(`scratch files: ${problems.length} problem(s) in check-scratch-files.allow.json:`)
    for (const p of problems) console.error(`  ${p}`)
  }
  if (hits.length) {
    console.error(`scratch files: the PR adds ${hits.length} file(s) that belong in gitignored verify/<branch>/ or outside the repo (AGENTS.md §5.3):`)
    for (const h of hits) console.error(`  ${h.path}: ${h.why}`)
  }
  if (problems.length || hits.length) process.exit(1)
  console.log('scratch files: the PR adds none')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
