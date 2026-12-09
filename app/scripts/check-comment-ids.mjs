// pr-gates (AGENTS.md §6, the comments rule): a code or test comment a PR adds may not carry a PR or issue number, the
// number of a round of review, a plan item id or an audit section reference; those belong in the commit message. Only added lines
// count, so the comment lines already in the tree (about 1,300) don't fail anyone, and their number can only go down (the
// ratchet). Not counted: a line the same diff removes elsewhere (a move), a line main's side of the merge base also
// adds (a PR that brings main into a fleet/<topic> branch carries main's lines again; they passed in their own PR), and
// files .gitattributes (as on the base) marks generated. An exception goes in check-comment-ids.allow.json: the file,
// the line's exact text (trimmed) and a reason; an entry whose line is gone or carries no id fails. Same command
// locally and in CI, from anywhere in the repo:
//   node app/scripts/check-comment-ids.mjs <base> [head]     (head defaults to HEAD; needs origin/main)
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { makeClassifier } from './size/classify.mjs'

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/
const MAIN = 'origin/main'

// Each pattern names what it catches, for the error line. Kept narrow on purpose: a false hit blocks a PR, so a
// standard's name (UTF-8, SHA-256, RS-232), a hex colour (#333), a quoted or backticked example id ("#844-75",
// `#1042`), an HTML or Mermaid entity code (`#123;`), a store's order number ("Order #4821"), an eval case id (RS-KW1,
// CAP-05), rounding ("round 0.5 up") and a loop's rounds ("retry round 2 times") must never match.
// (The forms below use N for a digit, so this file passes its own check.)
// - PR or issue numbers: `PR N`, `PR-N`, or `#` and 4 or 5 digits (PR numbers passed 1000 in 2026-12; a 3-digit `#NNN`
//   is as often a colour).
// - Rounds of review: the two words "review" and "round" in a row, or a round number with review context after it:
//   `round N of review`, `round N fix`, `round-N re-check`, `Round N (GPT, High)`, `round N low`, or a round number
//   followed by `'s`, a colon, a comma, a closing bracket or an opening bracket (`Round N: ...`, `(round N, GPT)`).
// - Plan item ids: the forms the audit plans and trackers use, with at least 2 digits: `CH-NN`, `S-NN`, `U-NN`,
//   `S-NNb`, `NS-SNN`, `FS-SNN`, `OC-WN-N`, and milestone work packages (`MN-X`, `MN-PN`).
export const ID_PATTERNS = [
  // Read with quoted and backticked spans taken out (see idsIn).
  ['a PR or issue number', /\bPR[ -]?#?\d+\b|(?<![\w&/#'])(?<![Oo][Rr][Dd][Ee][Rr][Ss]? )#\d{4,5}\b(?![-\d;])/],
  ['a review round', /\breview rounds?\b|\bround[ -]?\d+(?:\s+and\s+\d+)?(?:'s)?\s*(?:of\s+(?:the\s+)?review|reviews?\b|fix(?:es)?\b|re-?checks?\b|findings?\b|\((?:GPT|Fable|Opus|Sonnet|Neon|Gemini|Codex|Astra)\b|(?:critical|high|medium|low)\b)|\bround[ -]?\d+(?:'s\b|(?=[:,)]|\s+\())/i],
  ['a plan item id', /\b(?:CH|S|U)-\d{2,3}[a-z]?\b|\b(?:NS|FS)-S\d{2,3}\b|\bM\d{1,2}-[A-Z]{1,2}\d*\b|\bOC-W\d+-\d+\b/],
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

// A number in quotes or backticks is an example a comment shows ("Order #4821", "No. #12", `#1042`), not a reference,
// so the number pattern reads the comment without those spans. The other patterns read it whole.
export function idsIn(comment) {
  const unquoted = comment.replace(/"[^"]*"|`[^`]*`/g, '""')
  return ID_PATTERNS.filter(([what, re]) => re.test(what === ID_PATTERNS[0][0] ? unquoted : comment)).map(([what]) => what)
}

// `git diff --unified=0` text in: the added lines of code files, each { file, line, text }, and the removed lines'
// trimmed texts as a count map.
export function parseDiff(diff) {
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
  return { added, removed }
}

const take = (counts, key) => {
  const n = counts.get(key) ?? 0
  if (n > 0) counts.set(key, n - 1)
  return n > 0
}

// The PR's diff in, the added comment lines that carry an id out. `mainDiff` is main's side of the merge base (its
// added lines pass, once each, in the same file); `generated(path)` says .gitattributes marks a file generated;
// `allowed` holds `${file}\n${trimmed text}` keys from the allow file.
export function findAddedIds(diff, { mainDiff = '', generated = () => false, allowed = new Set() } = {}) {
  const { added, removed } = parseDiff(diff)
  const onMain = new Map()
  for (const a of parseDiff(mainDiff).added) {
    const key = `${a.file}\n${a.text.trim()}`
    onMain.set(key, (onMain.get(key) ?? 0) + 1)
  }
  const hits = []
  for (const a of added) {
    if (generated(a.file)) continue
    const comment = commentOf(a.text)
    if (comment === null) continue
    const what = idsIn(comment)
    if (what.length === 0) continue
    const key = a.text.trim()
    if (take(removed, key) || take(onMain, `${a.file}\n${key}`) || allowed.has(`${a.file}\n${key}`)) continue
    hits.push({ ...a, what })
  }
  return hits
}

// The allow file's problems: an entry with no reason, whose line isn't in its file at head, or whose line carries no
// id (it allows nothing). `fileAt(path)` is the file's text at head, or null when it doesn't exist there.
export function allowProblems(entries, fileAt) {
  const problems = []
  for (const e of entries) {
    const at = `${e.path}: ${JSON.stringify(e.line)}`
    if (!e.reason?.trim()) { problems.push(`${at} has no reason`); continue }
    const text = fileAt(e.path)
    if (text === null || !text.split('\n').some(l => l.trim() === e.line)) problems.push(`${at} isn't in that file; remove it`)
    else if (idsIn(commentOf(e.line) ?? '').length === 0) problems.push(`${at} carries no id; remove it`)
  }
  return problems
}

function main() {
  const [base, head = 'HEAD'] = process.argv.slice(2)
  if (!base) {
    console.error('usage: node app/scripts/check-comment-ids.mjs <base> [head]')
    process.exit(2)
  }
  const git = (args, opts = {}) => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts })
  // A missing main would let every line of a sync PR through unchecked, or fail it whole: say so instead.
  git(['rev-parse', '--verify', '-q', `${MAIN}^{commit}`])
  // :(top) so the pathspec means the repo's app/ from any folder (a bare `app` from inside app/ matches nothing).
  const diffOf = range => git(['diff', '--no-color', '--no-renames', '--unified=0', range, '--', ':(top)app'])
  const fileAt = path => {
    try { return git(['show', `${head}:${path}`], { stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
  }
  const entries = JSON.parse(readFileSync(new URL('./check-comment-ids.allow.json', import.meta.url), 'utf8'))
  const problems = allowProblems(entries, fileAt)
  // The base's .gitattributes, so a PR can't mark its own lines generated; an old base without one marks nothing.
  const hasAttributes = git(['ls-tree', '--full-tree', '--name-only', base, '--', '.gitattributes']).trim() === '.gitattributes'
  const classify = makeClassifier(hasAttributes ? git(['show', `${base}:.gitattributes`]) : '')
  const hits = findAddedIds(diffOf(`${base}...${head}`), {
    mainDiff: diffOf(`${base}...${MAIN}`),
    generated: path => classify(path).reason === 'attributes',
    allowed: new Set(entries.map(e => `${e.path}\n${e.line}`)),
  })
  if (problems.length) {
    console.error(`comment ids: ${problems.length} problem(s) in check-comment-ids.allow.json:`)
    for (const p of problems) console.error(`  ${p}`)
  }
  if (hits.length) {
    console.error(`comment ids: ${hits.length} added comment line(s) carry an id that belongs in the commit message (AGENTS.md §6):`)
    for (const h of hits) console.error(`  ${h.file}:${h.line}: ${h.what.join(', ')}: ${h.text.trim().slice(0, 160)}`)
  }
  if (problems.length || hits.length) process.exit(1)
  console.log('comment ids: no added comment carries a PR or issue number, review round, plan id or audit reference')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
