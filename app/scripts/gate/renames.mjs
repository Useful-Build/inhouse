// Declared test renames: which added lines of app/test-removals.txt name a test that the change only renamed. Pure: no
// I/O. run.mjs reads each test file those lines name, at the PR's merge base and at its head, through the API (as text,
// never run), and lanes.mjs asks renameVerdicts for a verdict per line: a paired rename isn't Lane 4, anything else is.
//
// The inventory job still needs the line (it runs the head's own code, so it can't be the one to say "only a rename").
// This module only decides whether the line weakens anything, from source text alone:
//   - the line names one test by its exact title (`project|file|title`; a whole file or a title stem is never a rename);
//   - exactly one test call in the base file can make that title, and no test call in the head file can;
//   - the head file has a test call with a title the base file never had and the same body: the call's source with its
//     title left out (the test function and its modifiers, a `.each`/`.for` table, options, the callback), read as tokens
//     so whitespace and comments don't count. Each such call pairs with one removed test (the rows of one `.each` pair
//     with one call);
//   - both calls are plain: a statement directly in the file or in a plain describe's callback, never in a loop, a
//     condition, a helper or a describe.each, and a `.each`/`.for` table is an array written inline with no spread. A
//     test made in a loop or from a table kept elsewhere can lose an id with no change to its call.
// Anything the reader can't be sure of (a string, comment, template or regex that doesn't close, brackets that don't
// match) makes the line Lane 4, as before.

/** Vitest's titles join a test's describes with ' > ', Playwright's with ' › '. */
const SEPARATOR = '(?: > | › )'
const TEST_FILE = /\.(test|spec)\.[^/]+$/
/** Vitest's projects (app's node and server, the hub's and the runner's) name files from app/; Playwright's from app/e2e/. */
const VITEST_PROJECT = /^(?:node|server|hub\/.+|runner\/.+)$/

class Unsure extends Error {}

// ---- Tokens ---------------------------------------------------------------------------------------------------------

const PUNCTUATORS = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>']
/** After these words a `/` starts a regex, not a division. */
const BEFORE_EXPRESSION = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)n?/y
const IDENT = /[\p{ID_Start}$_#][\p{ID_Continue}$\u200c\u200d]*/uy
const SPACE = /\s/

const isP = (t, v) => t?.k === 'p' && t.v === v
const lineAt = (text, i) => text.slice(0, i).split('\n').length

/**
 * A JavaScript or TypeScript source as tokens ({ k: id|num|str|tpl|re|p, v, nl }), comments and whitespace left out; `nl`
 * says a line break came before the token.
 */
export function lex(text) {
  const tokens = []
  // A hashbang line is a comment.
  lexFrom(text.startsWith('#!') ? text.replace(/^#![^\n]*/, '') : text, 0, tokens, false)
  return tokens
}

/** Lexes text from i into tokens; inside a template's `${`, stops at its closing brace and returns that index. */
function lexFrom(text, i, tokens, inTemplate) {
  let braces = 0
  let nl = false
  const push = t => { tokens.push({ ...t, nl }); nl = false }
  const regexAllowed = () => {
    const p = tokens.at(-1)
    if (!p) return true
    // A `!` right after a value is TypeScript's non-null mark (`n! / 4`); anywhere else it's a not (`!/re/.test(s)`).
    const before = tokens.at(-2)
    if (p.v === '!' && (isP(before, ')') || isP(before, ']') || (before?.k === 'id' && !BEFORE_EXPRESSION.has(before.v)))) return false
    if (p.k === 'p') return p.v !== ')' && p.v !== ']' && p.v !== '}'
    return p.k === 'id' && BEFORE_EXPRESSION.has(p.v)
  }
  while (i < text.length) {
    const c = text[i]
    if (SPACE.test(c)) { nl ||= c === '\n'; i++; continue }
    if (c === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      if (close < 0) throw new Unsure(`a comment that never closes (line ${lineAt(text, i)})`)
      nl ||= text.slice(i, close).includes('\n')
      i = close + 2
      continue
    }
    if (c === "'" || c === '"') {
      const end = stringEnd(text, i)
      push({ k: 'str', v: text.slice(i, end + 1) })
      i = end + 1
      continue
    }
    if (c === '`') { i = template(text, i, push); continue }
    if (c === '/' && regexAllowed()) { i = regex(text, i, push); continue }
    NUMBER.lastIndex = i
    if (/\d/.test(c) || (c === '.' && /\d/.test(text[i + 1] ?? ''))) {
      NUMBER.exec(text)
      push({ k: 'num', v: text.slice(i, NUMBER.lastIndex) })
      i = NUMBER.lastIndex
      continue
    }
    IDENT.lastIndex = i
    if (IDENT.exec(text)) {
      push({ k: 'id', v: text.slice(i, IDENT.lastIndex) })
      i = IDENT.lastIndex
      continue
    }
    if (inTemplate && c === '}' && braces === 0) return i
    if (c === '{') braces++
    if (c === '}') braces--
    const p = PUNCTUATORS.find(q => text.startsWith(q, i)) ?? c
    push({ k: 'p', v: p })
    i += p.length
  }
  if (inTemplate) throw new Unsure('a template that never closes')
  return i
}

function stringEnd(text, i) {
  const q = text[i]
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') { j++; continue }
    if (text[j] === q) return j
    if (text[j] === '\n') break
  }
  throw new Unsure(`a string that never closes (line ${lineAt(text, i)})`)
}

/** A template literal as one token, its text parts (raw) beside it; `${...}` parts are lexed to find their end. */
function template(text, i, push) {
  const parts = []
  let part = i + 1
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') { j++; continue }
    if (text[j] === '`') {
      parts.push(text.slice(part, j))
      push({ k: 'tpl', v: text.slice(i, j + 1), parts })
      return j + 1
    }
    if (text[j] === '$' && text[j + 1] === '{') {
      parts.push(text.slice(part, j))
      j = lexFrom(text, j + 2, [], true)
      part = j + 1
    }
  }
  throw new Unsure('a template that never closes')
}

function regex(text, i, push) {
  let inClass = false
  let j = i + 1
  for (; ; j++) {
    if (j >= text.length || text[j] === '\n') throw new Unsure(`a regex that never closes (line ${lineAt(text, i)})`)
    if (text[j] === '\\') { j++; continue }
    if (text[j] === '[') inClass = true
    else if (text[j] === ']') inClass = false
    else if (text[j] === '/' && !inClass) break
  }
  j++
  while (j < text.length && /[a-z]/i.test(text[j])) j++
  push({ k: 're', v: text.slice(i, j) })
  return j
}

const CLOSER = { '(': ')', '[': ']', '{': '}' }

/** Each bracket token's partner's index. Throws when they don't match. */
function brackets(tokens) {
  const match = new Array(tokens.length)
  const open = []
  tokens.forEach((t, i) => {
    if (t.k !== 'p') return
    if (CLOSER[t.v]) open.push(i)
    else if (t.v === ')' || t.v === ']' || t.v === '}') {
      const o = open.pop()
      if (o === undefined || CLOSER[tokens[o].v] !== t.v) throw new Unsure("brackets that don't match")
      match[o] = i
      match[i] = o
    }
  })
  if (open.length) throw new Unsure('a bracket that never closes')
  return match
}

// ---- Test calls -----------------------------------------------------------------------------------------------------

const TEST_FNS = new Set(['test', 'it'])
const DESCRIBE_FNS = new Set(['describe', 'suite'])
const MODIFIERS = new Set(['only', 'skip', 'todo', 'fails', 'fail', 'fixme', 'concurrent', 'sequential', 'shuffle', 'serial', 'parallel', 'each', 'for', 'skipIf', 'runIf', 'prop'])
/** Modifiers called with their own arguments first: a table, a condition, or fast-check's arbitraries (`it.prop`). */
const CALLED = new Set(['each', 'for', 'skipIf', 'runIf', 'prop'])
const TABLES = new Set(['each', 'for'])
/** A `)` that closes one of these heads makes the next statement conditional or repeated. */
const CONTROL = new Set(['for', 'while', 'if', 'with', 'switch'])
/** Words after which a call on the next line still belongs to them (no semicolon is inserted, or it's unreachable). */
const LEADING_WORDS = new Set(['else', 'do', 'return', 'throw', 'yield', 'await', 'typeof', 'void', 'delete', 'new', 'in', 'of', 'instanceof', 'case', 'default', 'export', 'extends', 'async', 'static', 'get', 'set'])

/** The top-level arguments of the call whose `(` is tokens[open], as [from, to] index pairs (inclusive). */
function argsOf(tokens, match, open) {
  const args = []
  let from = open + 1
  for (let j = open + 1; j < match[open]; j++) {
    if (CLOSER[tokens[j].v] && tokens[j].k === 'p') j = match[j]
    else if (isP(tokens[j], ',')) { if (j > from) args.push([from, j - 1]); from = j + 1 }
  }
  if (match[open] > from) args.push([from, match[open] - 1])
  return args
}

/** The index of a top-level token with value v in [from, to], or -1. */
function topLevel(tokens, match, [from, to], v) {
  for (let j = from; j <= to; j++) {
    if (isP(tokens[j], v)) return j
    if (tokens[j].k === 'p' && CLOSER[tokens[j].v]) j = match[j]
  }
  return -1
}

const isFunction = (tokens, match, arg) => tokens[arg[0]].v === 'function' || (tokens[arg[0]].v === 'async' && tokens[arg[0] + 1]?.v === 'function') || topLevel(tokens, match, arg, '=>') >= 0
/** A test's last argument: a function, or a call that makes one (`t(async state => ...)`); never a skip's reason. */
const isCallback = (tokens, match, arg) => isFunction(tokens, match, arg) || isP(tokens[arg[1]], ')')

/**
 * A `test(...)`/`it(...)`/`describe(...)` call starting at tokens[i] (with Vitest and Playwright modifiers, `.each`
 * tables and `test.describe`), or null. Other members (`test.step`, `test.use`, `test.extend`) aren't test calls.
 */
function readCall(tokens, match, i) {
  const t = tokens[i]
  if (t.k !== 'id' || !(TEST_FNS.has(t.v) || DESCRIBE_FNS.has(t.v))) return null
  if (isP(tokens[i - 1], '.') || isP(tokens[i - 1], '?.')) return null
  let kind = DESCRIBE_FNS.has(t.v) ? 'describe' : 'test'
  let j = i + 1
  let table = null
  let todo = false
  while (isP(tokens[j], '.') && tokens[j + 1]?.k === 'id') {
    const name = tokens[j + 1].v
    if (name === 'describe' && kind === 'test' && j === i + 1) kind = 'describe'
    else if (!MODIFIERS.has(name)) return null
    if (name === 'todo') todo = true
    j += 2
    if (!CALLED.has(name)) continue
    if (TABLES.has(name) && tokens[j]?.k === 'tpl') { table = { tagged: true }; j++; continue }
    if (!isP(tokens[j], '(')) return null
    if (TABLES.has(name)) table = { open: j }
    j = match[j] + 1
  }
  if (!isP(tokens[j], '(')) return null
  const args = argsOf(tokens, match, j)
  const last = args.at(-1)
  // Vitest also takes a timeout after the callback: `test(title, fn, 600_000)`.
  const testCallback = args.length >= 2 && (isCallback(tokens, match, last) || (args.length >= 3 && isCallback(tokens, match, args.at(-2))))
  if (kind === 'test' ? !testCallback && !(todo && args.length >= 1) : !(last && isFunction(tokens, match, last))) return null
  return { kind, start: i, open: j, close: match[j], args, table, titled: !(kind === 'describe' && args.length === 1) }
}

/** Whether the `)` at tokens[close] ends a control head: `if (...)`, `for (...)`, `for await (...)`, `while (...)`... */
function controlHead(tokens, match, close) {
  const head = tokens[match[close] - 1]
  if (head?.k !== 'id') return false
  return CONTROL.has(head.v) || (head.v === 'await' && tokens[match[close] - 2]?.v === 'for')
}

const isExit = (tokens, j) => tokens[j].k === 'id' && (tokens[j].v === 'return' || tokens[j].v === 'throw') && !isP(tokens[j - 1], '.') && !isP(tokens[j - 1], '?.')

/** Whether the `{` at tokens[open] opens a block that runs or not by a condition, a loop or a try. */
function conditionalBlock(tokens, match, open) {
  const prev = tokens[open - 1]
  if (prev?.k === 'id') return ['else', 'try', 'catch', 'finally', 'do'].includes(prev.v)
  return isP(prev, ')') && (controlHead(tokens, match, open - 1) || tokens[match[open - 1] - 1]?.v === 'catch')
}

/**
 * Whether the call at tokens[i] is a statement of its own, run once where it stands (not after `if (...)`, `else`, `=>`,
 * ...). The repo leaves semicolons out, so a line break after a value ends the statement before it.
 */
function ownStatement(tokens, match, i) {
  const prev = tokens[i - 1]
  if (!prev) return true
  if (isP(prev, ';') || isP(prev, '{') || isP(prev, '}')) return true
  if (isP(prev, ')')) return !controlHead(tokens, match, i - 1)
  if (!tokens[i].nl) return false
  // A type's closing `>` and a non-null `!` end a TypeScript line too; read as operators, they'd still run the call once.
  return isP(prev, ']') || isP(prev, '>') || isP(prev, '!') || ['str', 'num', 'tpl', 're'].includes(prev.k) || (prev.k === 'id' && !LEADING_WORDS.has(prev.v))
}

/** A table written inline: one array literal, with no spread in it. */
function inlineTable(tokens, match, table) {
  if (!table || table.tagged) return false
  const args = argsOf(tokens, match, table.open)
  if (args.length !== 1) return false
  const [from, to] = args[0]
  if (!isP(tokens[from], '[') || match[from] !== to) return false
  return !tokens.slice(from, to + 1).some(t => isP(t, '...'))
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const WILD = '[^]*'

/** A string or template literal's text with its escapes read. */
const cook = raw => raw.replace(/\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|(\r?\n)|([^]))/g, (m, u1, u2, x, nl, c) => {
  if (u1 || u2 || x) return String.fromCodePoint(parseInt(u1 || u2 || x, 16))
  if (nl) return ''
  return { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' }[c] ?? c
})

/** `.each`/`.for` titles: printf marks and `$name` read as any text, `%%` as a percent sign. */
const eachPattern = text => text.split('%%').map(s => s.split(/%[sdifjoOc#$]|\$[\w$.]+/).map(escape).join(WILD)).join('%')

/** A title argument as a regex source (any text where it can't be read) and as a key (its tokens). */
function titleOf(tokens, [from, to], each) {
  const key = tokens.slice(from, to + 1).map(t => t.v).join(' ')
  const t = tokens[from]
  const literal = text => (each ? eachPattern(text) : escape(text))
  if (from === to && t.k === 'str') return { source: literal(cook(t.v.slice(1, -1))), key }
  if (from === to && t.k === 'tpl') return { source: t.parts.map(p => literal(cook(p))).join(WILD), key }
  return { source: WILD, key }
}

/**
 * Every test call in a file: { pattern (the full titles it can make), key (its title and its describes'), title (for
 * the report), body, plain (why not, when not) }. Throws Unsure when the text can't be read for sure.
 */
export function testCalls(text) {
  const tokens = lex(text)
  const match = brackets(tokens)
  const calls = []
  const walk = (from, to, ctx) => {
    // A return or a throw at this level, or one in a block that may run, can end the body before a later call runs.
    let exited = null
    const EXITED = 'it comes after a return or a throw that can end its body first'
    for (let k = from; k < to; k++) {
      const call = readCall(tokens, match, k)
      if (!call) {
        if (isExit(tokens, k)) exited = EXITED
        if (isP(tokens[k], '{') && conditionalBlock(tokens, match, k)) {
          for (let j = k + 1; j < match[k]; j++) if (isExit(tokens, j)) exited = EXITED
        }
        if (tokens[k].k === 'p' && CLOSER[tokens[k].v]) {
          walk(k + 1, match[k], { ...ctx, notPlain: ctx.notPlain ?? 'it is inside a function, a loop, a condition or an object' })
          k = match[k]
        }
        continue
      }
      const each = Boolean(call.table)
      const title = call.titled ? titleOf(tokens, call.args[0], each) : null
      const sources = title ? [...ctx.sources, title.source] : ctx.sources
      const keys = title ? [...ctx.keys, title.key] : ctx.keys
      let notPlain = ctx.notPlain ?? exited ?? (ownStatement(tokens, match, k) ? null : 'it is not a statement of its own (after an if, a loop head or an arrow)')
      if (call.kind === 'describe') {
        const fn = call.args.at(-1)
        const brace = topLevel(tokens, match, fn, '{')
        const inner = { sources, keys, notPlain: notPlain ?? (each ? 'it is inside a describe.each' : null) }
        if (brace >= 0 && match[brace] === fn[1]) walk(brace + 1, match[brace], inner)
        else walk(fn[0], fn[1] + 1, { ...inner, notPlain: inner.notPlain ?? "its describe's callback has no plain body" })
      } else {
        if (!notPlain && each && !inlineTable(tokens, match, call.table)) notPlain = 'its .each or .for table is not an array written inline'
        const titleEnd = call.titled ? call.args[0][1] : call.open
        const body = [...tokens.slice(call.start, call.open + 1), ...tokens.slice(titleEnd + 1, call.close + 1)].map(t => t.v).join(' ')
        calls.push({ pattern: new RegExp(`^${sources.join(SEPARATOR)}$`), key: keys.join('\u0000'), title: keys.join(' > '), body, notPlain })
      }
      k = call.close
    }
  }
  walk(0, tokens.length, { sources: [], keys: [], notPlain: null })
  return calls
}

// ---- Declarations ---------------------------------------------------------------------------------------------------

/** An added line's test: { path (from the repo root), title }, or { why } it can't name a renamed test. */
export function declaredTest(text) {
  const at = text.indexOf(' -- ')
  const selector = (at < 0 ? text : text.slice(0, at)).trim()
  const parts = selector.split('|')
  if (at < 0 || parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return { why: "it doesn't name one test (project|file|title -- why)" }
  if (parts[2].endsWith('*')) return { why: 'a title stem names a test whose title varies, so it is never paired' }
  const file = parts[1]
  if (!TEST_FILE.test(file) || file.startsWith('/') || file.split('/').some(s => s === '..' || s === '.' || s === '')) return { why: 'its file is not a test file under app/' }
  return { path: `app/${VITEST_PROJECT.test(parts[0]) ? '' : 'e2e/'}${file}`, title: parts[2] }
}

/**
 * Each added line's verdict: { line, renamed } when its test is only renamed (the head's title in `renamed`), else
 * { line, why }.
 * - lines: [{ line, text }], the added declaration lines.
 * - sources: { [path from the repo root]: { before, after } }, each named test file's text at the PR's merge base and
 *   its head (null where it doesn't exist).
 */
export function renameVerdicts(lines, sources = {}) {
  const read = new Map()
  const callsOf = path => {
    if (!read.has(path)) {
      const s = sources[path]
      let r
      if (typeof s?.before !== 'string' || typeof s?.after !== 'string') r = { why: 'its test file was not read at both the base and the head (gone, moved or unchanged)' }
      else {
        try {
          r = { base: testCalls(s.before), head: testCalls(s.after) }
        } catch (e) {
          if (!(e instanceof Unsure)) throw e
          r = { why: `its test file can't be read for sure (${e.message})` }
        }
        if (r.base) r.baseKeys = new Set(r.base.map(c => c.key))
        if (r.base) r.paired = new Map()
      }
      read.set(path, r)
    }
    return read.get(path)
  }
  return lines.map(({ line, text }) => {
    const d = declaredTest(text)
    if (d.why) return { line, why: d.why }
    const f = callsOf(d.path)
    if (f.why) return { line, why: f.why }
    const at = f.base.filter(c => c.pattern.test(d.title))
    if (at.length !== 1) return { line, why: at.length ? `${at.length} tests at the base could make this title` : 'no test at the base makes this title' }
    const b = at[0]
    if (b.notPlain) return { line, why: `its test at the base is not plain: ${b.notPlain}` }
    if (f.head.some(c => c.pattern.test(d.title))) return { line, why: 'a test at the head can still make this title' }
    if (!f.paired.has(b)) {
      const taken = new Set(f.paired.values())
      f.paired.set(b, f.head.find(h => !h.notPlain && h.body === b.body && !f.baseKeys.has(h.key) && !taken.has(h)) ?? null)
    }
    const h = f.paired.get(b)
    if (!h) return { line, why: 'no new plain test at the head has the same body (one new test pairs with one removed test)' }
    return { line, renamed: h.title }
  })
}
