// Part of `npm run lint`: mistakes this repo has made once that pass every test on a laptop and break in production, or
// in CI on a slow day, and that can be told from the shape of the code alone. When you fix one like that, add its rule
// here, with the code that broke and its fix in check-known-traps.test.mjs: the test fails a rule that lets its own bug
// through, or that stops its own fix. A rule that would also stop good code doesn't belong here.
//
// A site that breaks a rule and is right to is in check-known-traps.allow.json with its reason; an entry nothing uses
// fails, so the list only shrinks. Slow regexes and half-done escaping are left to CodeQL, which reads every PR.
// Usage, in app/: node scripts/check-known-traps.mjs [app dir] [allow file]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseAst } from 'rolldown/parseAst'

// ---------- reading the code ----------

const isFunction = n => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression'
/** Calls `visit(node, parents)` on `node` and everything in it, nearest parent last. `visit` returns false to go no deeper. */
const walk = (node, visit, parents = []) => {
  if (visit(node, parents) === false) return
  const inner = [...parents, node]
  for (const v of Object.values(node)) {
    for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c === 'object' && typeof c.type === 'string') walk(c, visit, inner)
  }
}
/** What's in `node` that runs when it does: everything but the functions it only makes. */
const inside = (node, match) => {
  const found = []
  walk(node, n => { if (n !== node && isFunction(n)) return false; if (match(n)) found.push(n) })
  return found
}
/** The expression under `as X`, `!`, `?.` and brackets. */
const bare = n => {
  while (n && ['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'ChainExpression', 'ParenthesizedExpression'].includes(n.type)) n = n.expression
  return n
}
const nameOf = n => (n?.type === 'MemberExpression' && !n.computed ? n.property.name : n?.type === 'Identifier' ? n.name : null)
/** The method a call names (`x.y(...)`: "y"), or the function (`y(...)`). */
const called = n => (n.type === 'CallExpression' ? nameOf(bare(n.callee)) : null)
const calls = (n, object, method) => called(n) === method && bare(n.callee).type === 'MemberExpression' && nameOf(bare(bare(n.callee).object)) === object
const property = (n, key) => (n?.type === 'ObjectExpression' ? n.properties.find(p => p.type === 'Property' && (p.key.name ?? p.key.value) === key) : undefined)
const spreads = n => n?.type === 'ObjectExpression' && n.properties.some(p => p.type === 'SpreadElement')

// ---------- the traps ----------

const TESTS = /\.(?:test|spec)\.|(?:^|\/)(?:testing|test|e2e|fixtures)\/|(?:^|\/)test-[\w-]+\.ts$/
const code = (dirs, tests = false) => rel => /\.(?:tsx?|mjs)$/.test(rel) && (dirs === null || dirs.some(d => rel.startsWith(`${d}/`))) && (tests || !TESTS.test(rel))

/** Each rule: a word its trap can't be made without (a file with none isn't parsed), which files it reads, what it finds there, and what to do instead. */
export const RULES = {
  'remote-bind': {
    word: '.bind',
    files: code(['server', 'hub', 'worker']),
    instead: 'call it in a function: `(...a) => d.rpc.method(...a)`. On a Durable Object stub or a service binding every property is a remote method, `bind` too, so this calls a method the other side has none of',
    find: (node, _parents, hit) => {
      const from = called(node) === 'bind' ? bare(bare(node.callee).object) : null
      if (from?.type === 'MemberExpression' && bare(from.object).type !== 'ThisExpression') hit(node)
    },
  },
  'fetch-without-end': {
    word: 'fetch(',
    files: code(['hub', 'scripts', 'server', 'worker', 'ops', 'runner/src']),
    instead: 'pass `signal: AbortSignal.timeout(ms)`: a connection that hangs otherwise holds a CI job or a Durable Object for ever',
    find: (node, _parents, hit) => {
      if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'fetch' || node.arguments.length === 0) return
      const options = node.arguments[1]
      // A `Request`, or options made elsewhere, may carry the signal.
      if (options === undefined ? node.arguments[0].type === 'TemplateLiteral' || node.arguments[0].type === 'Literal' || node.arguments[0].type === 'BinaryExpression' : options.type === 'ObjectExpression' && !spreads(options) && !property(options, 'signal')) hit(node)
    },
  },
  'clock-read-twice': {
    word: 'now()',
    files: code(null),
    instead: 'read the clock once into a const: the two reads can land on either side of a tick, and one moment gets two times',
    find: (node, _parents, hit) => {
      if (node.type === 'ObjectExpression' && inside(node, n => called(n) === 'now' && n.arguments.length === 0).length > 1) hit(node)
    },
  },
  'promise-kept-by-module': {
    word: 'Promise',
    files: code(['server', 'hub', 'worker']),
    instead: "keep it on the request or the Durable Object: a module's variable is shared by every request and object in the isolate, and one that waits on another's promise fails with \"Cannot perform I/O on behalf of a different request\"",
    find: (node, parents, hit) => {
      if (node.type !== 'VariableDeclaration' || node.kind !== 'let' || !parents.every(p => p.type === 'Program' || p.type === 'ExportNamedDeclaration')) return
      for (const d of node.declarations) {
        let promise = calls(bare(d.init) ?? {}, 'Promise', 'resolve')
        if (d.id.typeAnnotation) walk(d.id.typeAnnotation, n => { if (n.type === 'TSTypeReference' && n.typeName.name === 'Promise') promise = true })
        if (promise) hit(d)
      }
    },
  },
  'proxy-returns-bare-method': {
    word: 'Reflect.get',
    files: code(null, true),
    instead: 'bind a function before returning it (`typeof v === "function" ? v.bind(target) : v`): a D1 or Durable Object method reads private state off `this`, and the proxy has none',
    find: (node, _parents, hit) => {
      if (node.type !== 'NewExpression' || node.callee.name !== 'Proxy') return
      const get = property(node.arguments[1], 'get')?.value
      if (!get || !isFunction(get) || inside(get.body, n => called(n) === 'bind').length > 0) return
      const returned = get.body.type === 'BlockStatement' ? inside(get.body, n => n.type === 'ReturnStatement').map(r => r.argument) : [get.body]
      const branches = e => { const b = bare(e); return b?.type === 'ConditionalExpression' ? [...branches(b.consequent), ...branches(b.alternate)] : [b] }
      if (returned.flatMap(branches).some(e => e && calls(e, 'Reflect', 'get') && nameOf(e.arguments[0]) === nameOf(get.params[0]))) hit(node)
    },
  },
  'body-left-unread': {
    word: '.get(',
    files: code(['server', 'hub', 'worker', 'ops']),
    instead: 'cancel it first (`await o.body.cancel()`): an R2 object or response whose body nobody reads holds one of the six connections a request has',
    find: (node, _parents, hit) => {
      if (!isFunction(node) || node.body.type !== 'BlockStatement') return
      for (const d of inside(node.body, n => n.type === 'VariableDeclarator' && n.id.type === 'Identifier')) {
        const got = d.init?.type === 'AwaitExpression' ? bare(d.init.argument) : null
        if (!got || called(got) !== 'get' || !/bucket|r2|files/i.test(nameOf(bare(bare(got.callee).object)) ?? '')) continue
        const uses = inside(node.body, n => n.type === 'MemberExpression' && nameOf(bare(n.object)) === d.id.name).map(nameOf)
        // It looks at what the object is before it reads it, so it can walk away; walking away has to let go.
        if (['etag', 'size', 'customMetadata', 'httpMetadata', 'uploaded'].includes(uses[0]) && uses.some(u => ['text', 'json', 'arrayBuffer', 'bytes', 'blob'].includes(u)) && !uses.includes('body')) hit(d)
      }
    },
  },
  'blob-picture': {
    word: 'createObjectURL',
    files: rel => code(['src'])(rel) && rel !== 'src/lib/save-file.ts',
    instead: "use a `data:` URL, or save through src/lib/save-file.ts: the page's own policy (`img-src 'self' data:`) blocks a `blob:` picture in production and leaves it blank",
    find: (node, _parents, hit) => { if (calls(node, 'URL', 'createObjectURL')) hit(node) },
  },
  'run-timer-races-start': {
    word: 'runTimeoutMs',
    files: rel => /^runner\/test\/.*\.ts$/.test(rel),
    instead: 'fire the timeout from the test (`heldRunTimeout()`): on a busy CI machine a real one this short goes off before the session has started',
    find: (node, _parents, hit) => {
      const limit = property(node, 'runTimeoutMs')?.value
      if (limit?.type === 'Literal' && limit.value < 10_000 && !property(node, 'timers')) hit(node)
    },
  },
  'secrets-handed-to-child': {
    word: 'child_process',
    files: rel => /^scripts\/sandbox\/.*\.mjs$/.test(rel) && !TESTS.test(rel),
    instead: "pass `env` with only what it needs: these scripts hold the sandbox's keys, and a child without one inherits them all",
    find: (node, _parents, hit) => {
      if (!['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync'].includes(called(node))) return
      const options = node.arguments.at(-1)
      if (options?.type !== 'ObjectExpression' || (!property(options, 'env') && !spreads(options))) hit(node)
    },
  },
  'commits-cut-at-250': {
    word: '/commits',
    files: code(['scripts']),
    instead: "ask the compare API (`compare/{base}...{head}`): GitHub's list of a PR's commits stops at 250 and says nothing about the rest",
    find: (node, _parents, hit) => {
      const text = node.type === 'TemplateLiteral' ? node.quasis.map(q => q.value.raw).join('_') : node.type === 'Literal' ? String(node.value) : ''
      if (/\/pulls\/[^/]+\/commits\b/.test(text)) hit(node)
    },
  },
}

/** A step's shell stops at the first command that fails, so `code=$?` on the next line never runs for a failure. */
export const EXIT_CODE_LOST = {
  instead: 'write `code=0; <command> || code=$?`: GitHub runs a step with `bash -e`, so a command that fails ends the step before the next line reads its code',
  find: (text, hit) => {
    let indent = -1, safe = false
    text.split('\n').forEach((line, i) => {
      const block = /^(\s*)(?:- )?run: [|>]/.exec(line)
      const at = line.search(/\S/)
      if (block) { indent = block[1].length; safe = false } else if (indent >= 0 && at >= 0 && at <= indent) indent = -1
      if (indent < 0 || block) return
      if (/^\s*set \+e\b/.test(line)) safe = true
      else if (/^\s*set -\w*e/.test(line)) safe = false
      else if (!safe && /^\s*\w+=\$\?\s*(?:#.*)?$/.test(line)) hit(i + 1)
    })
  },
}

/** What `source`, the file at `rel` (from app/), falls into: `[rule, line]` each. */
export function trapsIn(rel, source) {
  const hits = []
  if (/^\.\.\/\.github\/workflows\/.*\.ya?ml$/.test(rel)) { EXIT_CODE_LOST.find(source, line => hits.push(['exit-code-lost', line])); return hits }
  const rules = Object.entries(RULES).filter(([, r]) => r.files(rel) && source.includes(r.word))
  if (rules.length === 0) return hits
  const program = parseAst(source, { lang: rel.endsWith('.tsx') ? 'tsx' : rel.endsWith('.ts') ? 'ts' : 'js', sourceType: 'module' }, rel)
  walk(program, (node, parents) => { for (const [name, r] of rules) r.find(node, parents, at => hits.push([name, source.slice(0, at.start).split('\n').length])) })
  return hits
}

/**
 * What to say about `files` (`[rel, source]` each), given the allowed sites: every trap that isn't one of them, every
 * site without a reason and every site nothing uses any more. A site is told by its line of code, so moving it is free
 * and a second trap in the same file isn't covered by the first one's reason.
 */
export function problemsIn(files, allowed) {
  const problems = allowed.filter(a => !a.reason?.trim()).map(a => `check-known-traps.allow.json: ${a.path} (${a.rule}) has no reason`)
  const unused = new Set(allowed)
  for (const [rel, source] of files) {
    for (const [rule, line] of trapsIn(rel, source)) {
      const text = source.split('\n')[line - 1].trim()
      const site = allowed.find(a => a.rule === rule && a.path === rel && a.code === text)
      if (site) unused.delete(site)
      else problems.push(`${rel}:${line}  ${rule}: ${(RULES[rule] ?? EXIT_CODE_LOST).instead}\n    ${text.slice(0, 160)}`)
    }
  }
  for (const a of unused) problems.push(`check-known-traps.allow.json: ${a.path} (${a.rule}) is no longer there; remove it`)
  return problems
}

const SKIP = /^(?:node_modules|dist.*|\..*)$/
const filesUnder = (dir, keep) => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  (SKIP.test(e.name) ? [] : e.isDirectory() ? filesUnder(join(dir, e.name), keep) : keep.test(e.name) ? [join(dir, e.name)] : []))

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url))
  const allowed = JSON.parse(readFileSync(process.argv[3] ?? new URL('./check-known-traps.allow.json', import.meta.url), 'utf8'))
  const workflows = join(app, '../.github/workflows')
  if (!existsSync(workflows)) throw new Error(`check-known-traps: no ${workflows}`)
  const paths = [...filesUnder(app, /(?<!\.d)\.(?:tsx?|mjs)$/), ...filesUnder(workflows, /\.ya?ml$/)].sort()
  const problems = problemsIn(paths.map(p => [relative(app, p).replaceAll('\\', '/'), readFileSync(p, 'utf8')]), allowed)
  if (problems.length > 0) { console.error(`known traps:\n${problems.join('\n')}`); process.exit(1) }
  console.log(`known traps: none in ${paths.length} files`)
}
