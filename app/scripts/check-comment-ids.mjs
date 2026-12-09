// pr-gates (AGENTS.md §6, the comments rule): a code or test comment a PR adds may not carry a PR number, a review
// round, a plan item id or an audit section reference; those belong in the commit message. Only added lines count, so
// the 1,000-odd comments already in the tree don't fail anyone, and their number can only go down (the ratchet). A
// line the same diff removes elsewhere is a move, not an addition. Same command locally and in CI:
//   node app/scripts/check-comment-ids.mjs <base> [head]     (head defaults to HEAD; run from anywhere in the repo)
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/

// Each pattern names what it catches, for the error line. Kept narrow on purpose: a false hit blocks a PR, so a
// standard's name (UTF-8, SHA-256), a hex colour, a quoted example id ("#844-75") or a store's order number
// ("order #1001") must never match.
export const ID_PATTERNS = [
  ['a PR number', /\bPR[ -]?#?\d+\b|(?<![\w&/#"'])(?<!order )#\d{2,5}\b(?![-\d])/],
  ['a review round', /\bround[ -]?\d+\b|\breview round\b/i],
  ['a plan item id', /\b(?:CH|S|U|CAP|NS|FS|RS|OC|HX)-[A-Z]{0,3}\d+[a-z]?\b|\bM\d{1,2}-[A-Z]{1,2}\d*\b/],
  ['an audit section reference', /\b[FAO]-(?:S|Q|P|§)\d+/],
]

// The comment part of one source line, or null. A line that starts a comment (`//`, `/*`, `*`) is all comment; else the
// text after the first `// ` that follows a space and isn't inside a string (an even count of each quote before it).
export function commentOf(line) {
  const t = line.trim()
  if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) return t
  for (const m of line.matchAll(/\s\/\/(?=\s|$)/g)) {
    const before = line.slice(0, m.index)
    if (["'", '"', '`'].every(q => before.split(q).length % 2 === 1)) return line.slice(m.index + 3)
  }
  return null
}

export function idsIn(comment) {
  return ID_PATTERNS.filter(([, re]) => re.test(comment)).map(([what]) => what)
}

// `git diff --unified=0` text in, the added comment lines that carry an id out (minus moves).
export function findAddedIds(diff) {
  const added = []
  const removed = new Map()
  let file = null
  let line = 0
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) { file = raw === '+++ /dev/null' ? null : raw.replace(/^\+\+\+ b\//, ''); continue }
    if (raw.startsWith('--- ')) continue
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) { line = Number(hunk[1]); continue }
    if (raw.startsWith('-')) {
      const key = raw.slice(1).trim()
      removed.set(key, (removed.get(key) ?? 0) + 1)
    } else if (raw.startsWith('+')) {
      if (file && CODE.test(file)) added.push({ file, line, text: raw.slice(1) })
      line += 1
    }
  }
  const hits = []
  for (const a of added) {
    const comment = commentOf(a.text)
    if (comment === null) continue
    const what = idsIn(comment)
    if (what.length === 0) continue
    const key = a.text.trim()
    const left = removed.get(key) ?? 0
    if (left > 0) { removed.set(key, left - 1); continue }
    hits.push({ ...a, what })
  }
  return hits
}

function main() {
  const [base, head = 'HEAD'] = process.argv.slice(2)
  if (!base) {
    console.error('usage: node app/scripts/check-comment-ids.mjs <base> [head]')
    process.exit(2)
  }
  const diff = execFileSync('git', ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-renames', '--unified=0', `${base}...${head}`, '--', 'app'], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  })
  const hits = findAddedIds(diff)
  if (hits.length === 0) {
    console.log('comment ids: no added comment carries a PR number, review round, plan id or audit reference')
    return
  }
  console.error(`comment ids: ${hits.length} added comment line(s) carry an id that belongs in the commit message (AGENTS.md §6):`)
  for (const h of hits) console.error(`  ${h.file}:${h.line}: ${h.what.join(', ')}: ${h.text.trim().slice(0, 160)}`)
  process.exit(1)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
