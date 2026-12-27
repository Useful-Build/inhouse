// Part of `npm run lint`: mistakes this repo has made once that pass every test on a laptop and break in production, or
// in CI on a slow day, and that can be told from the shape of the code alone. When you fix one like that, add its rule
// here, with the code that broke and its fix in check-known-traps.test.mjs: the test fails a rule that lets its own bug
// through, or that stops its own fix. A rule that would also stop good code doesn't belong here, and one whose trap is
// gone (the platform changed) goes too.
//
// A site that breaks a rule and is right to is in check-known-traps.allow.json with its reason; an entry nothing uses
// fails, so the list only shrinks. Slow regexes and half-done escaping are left to CodeQL, which reads every PR.
// Usage, in app/: node scripts/check-known-traps.mjs [app dir] [allow file]
import { readdirSync, readFileSync } from 'node:fs'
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
/** `a.b.c` as it's written, or null for anything that isn't a plain path. */
const pathOf = n => {
  const b = bare(n)
  if (b?.type === 'ThisExpression') return 'this'
  if (b?.type === 'Identifier') return b.name
  const on = b?.type === 'MemberExpression' && !b.computed ? pathOf(b.object) : null
  return on === null ? null : `${on}.${b.property.name}`
}
const calls = (n, object, method) => called(n) === method && bare(n.callee).type === 'MemberExpression' && nameOf(bare(bare(n.callee).object)) === object
const property = (n, key) => (n?.type === 'ObjectExpression' ? n.properties.find(p => p.type === 'Property' && (p.key.name ?? p.key.value) === key) : undefined)
const spreads = n => n?.type === 'ObjectExpression' && n.properties.some(p => p.type === 'SpreadElement')

// ---------- the traps ----------

/** Whether nothing after `n` hears that this `agent.change(...)` failed: it isn't awaited, or a `.catch` took the failure first. A read changes nothing. */
const unheard = n => {
  if (n.type === 'LogicalExpression') return unheard(bare(n.right))
  if (n.type === 'ConditionalExpression') return unheard(bare(n.consequent)) || unheard(bare(n.alternate))
  if (n.type === 'UnaryExpression') return unheard(bare(n.argument))
  let call = bare(n.type === 'AwaitExpression' ? n.argument : n)
  let caught = n.type !== 'AwaitExpression'
  for (let name = called(call); ['then', 'catch', 'finally'].includes(name); name = called(call)) {
    const [taken, refused] = call.arguments
    if (name === 'then' && nameOf(taken) !== 'undefined') return false
    caught ||= name === 'catch' || refused !== undefined
    call = bare(bare(call.callee).object)
  }
  return caught && call.type === 'CallExpression' && /(?:^|\.)agent\.(?!retry$|refresh$)\w+$/.test(pathOf(call.callee) ?? '')
}
/** The changes a step sends without hearing back, on its way to the next step: not in a function it makes, nor in a branch that returns. */
const unheardIn = step => {
  const found = []
  walk(step, n => {
    if (isFunction(n) || (n.type === 'BlockStatement' && ['ReturnStatement', 'ThrowStatement'].includes(n.body.at(-1)?.type))) return false
    if (n.type === 'ExpressionStatement' && unheard(bare(n.expression))) found.push(n)
  })
  return found
}

const TESTS = /\.(?:test|spec)\.|(?:^|\/)(?:testing|test|e2e|fixtures)\/|(?:^|\/)test-[\w-]+\.ts$/
/** Whether a rule reads the file at `rel`: in one of its folders (every one, unless it names some), and no test unless it asks for them. */
const reads = (r, rel) => (r.name ?? /\.(?:tsx?|mjs)$/).test(rel) && (r.in ?? ['']).some(d => rel.startsWith(d)) && !(r.but ?? []).some(d => rel.startsWith(d)) && (r.tests || !TESTS.test(rel))

/**
 * Each rule: the folders it reads (`in`, less `but`), words its trap can't be made without (a file with none isn't
 * parsed), what it finds there (in the code, or line by line in `text`), and what to do instead.
 */
export const RULES = {
  'remote-bind': {
    in: ['server/', 'hub/', 'worker/'],
    word: /\.bind\b/,
    instead: 'call it in a function: `(...a) => d.rpc.method(...a)`. On a Durable Object stub or a service binding every property is a remote method, `bind` too, so this calls a method the other side has none of',
    find: (node, _parents, hit) => {
      const from = called(node) === 'bind' ? bare(bare(node.callee).object) : null
      const on = from?.type === 'MemberExpression' ? pathOf(from.object) : null
      // `x.y.bind(x)`. What the runtime itself hands us (the context, its storage, the console) isn't remote.
      if (on !== null && on !== 'this' && on === pathOf(node.arguments[0]) && !/(?:^|\.)(?:ctx|storage|console|crypto)(?:\.|$)/.test(on)) hit(node)
    },
  },
  'fetch-without-end': {
    // A page's own reads end with the page, and an eval's kept results aren't edited.
    but: ['src/', 'evals/results/'],
    word: /\bfetch\(/,
    instead: 'pass `signal: AbortSignal.timeout(ms)`: a connection that hangs otherwise holds a CI job or a Durable Object for ever',
    find: (node, _parents, hit) => {
      if (node.type !== 'CallExpression' || !['fetch', 'globalThis.fetch'].includes(pathOf(node.callee)) || node.arguments.length === 0) return
      const [to, options] = node.arguments.map(bare)
      // A `Request`, or options made elsewhere, may carry the signal.
      const address = ['TemplateLiteral', 'Literal', 'BinaryExpression'].includes(to.type) || (to.type === 'NewExpression' && to.callee.name === 'URL') || /(?:ur[il]|href)$/i.test(nameOf(to) ?? '')
      if (options === undefined ? address : options.type === 'ObjectExpression' && !spreads(options) && !property(options, 'signal')) hit(node)
    },
  },
  'clock-read-twice': {
    word: /\bnow\(\)|new Date\(\)/,
    instead: 'read the clock once into a const: the two reads can land on either side of a tick, and one moment gets two times',
    find: (node, _parents, hit) => {
      const clock = n => (n.type === 'NewExpression' && n.callee.name === 'Date' && n.arguments.length === 0 ? 'Date.now' : called(n) === 'now' && n.arguments.length === 0 ? pathOf(n.callee) : null)
      // A start and an end with a wait between them are two moments, and two clocks (`performance.now`) are two reads.
      const twice = object => {
        const read = inside(object, n => clock(n) !== null).map(clock)
        return new Set(read).size < read.length && inside(object, n => n.type === 'AwaitExpression').length === 0
      }
      if (node.type === 'ObjectExpression' && twice(node) && !inside(node, n => n !== node && n.type === 'ObjectExpression' && twice(n)).length) hit(node)
    },
  },
  'promise-kept-by-module': {
    in: ['server/', 'hub/', 'worker/'],
    word: /\bPromise\b/,
    instead: "keep it on the request or the Durable Object: a module's variable is shared by every request and object in the isolate, and one that waits on another's promise fails with \"Cannot perform I/O on behalf of a different request\"",
    find: (node, parents, hit) => {
      // A `const` map of promises passes: ours keep keys and digests, which wait on nobody's request.
      if (node.type !== 'VariableDeclaration' || node.kind !== 'let' || !parents.every(p => p.type === 'Program' || p.type === 'ExportNamedDeclaration')) return
      for (const d of node.declarations) {
        let promise = calls(bare(d.init) ?? {}, 'Promise', 'resolve')
        if (d.id.typeAnnotation) walk(d.id.typeAnnotation, n => { if (n.type === 'TSFunctionType' || n.type === 'TSMethodSignature') return false; if (n.type === 'TSTypeReference' && n.typeName.name === 'Promise') promise = true })
        if (promise) hit(d)
      }
    },
  },
  'proxy-returns-bare-method': {
    tests: true,
    word: /new Proxy\b/,
    instead: 'bind a function before returning it (`typeof v === "function" ? v.bind(target) : v`): a D1 or Durable Object method reads private state off `this`, and the proxy has none',
    find: (node, _parents, hit) => {
      if (node.type !== 'NewExpression' || node.callee.name !== 'Proxy') return
      const get = property(node.arguments[1], 'get')?.value
      if (!get || !isFunction(get) || inside(get.body, n => called(n) === 'bind').length > 0) return
      const returned = get.body.type === 'BlockStatement' ? inside(get.body, n => n.type === 'ReturnStatement').map(r => r.argument) : [get.body]
      const branches = e => { const b = bare(e); return b?.type === 'ConditionalExpression' ? [...branches(b.consequent), ...branches(b.alternate)] : [b] }
      const [target, key] = get.params.map(p => nameOf(p))
      const asIs = e => (calls(e, 'Reflect', 'get') ? nameOf(bare(e.arguments[0])) === target : e.type === 'MemberExpression' && e.computed && nameOf(bare(e.object)) === target && nameOf(bare(e.property)) === key)
      if (returned.flatMap(branches).some(e => e && asIs(e))) hit(node)
    },
  },
  'done-before-the-answer': {
    in: ['src/'],
    word: /\bshowToast\(/,
    instead: "say it once the server took the change: `agent.change(...).then(() => showToast(...), refused)`. A refused change goes back on screen, and a message that didn't wait still says it's done",
    find: (node, _parents, hit) => {
      const steps = node.type === 'BlockStatement' ? node.body : node.type === 'SwitchCase' ? node.consequent : []
      const says = n => called(n) === 'showToast'
      steps.forEach((step, i) => {
        // The message comes after the change, or right before it. One in a branch before it (`if (offline) { ...; return }`) is about something else.
        const said = steps.slice(i + 1).some(s => inside(s, says).length > 0) || steps.slice(0, i).some(s => s.type === 'ExpressionStatement' && says(bare(s.expression)))
        if (said) for (const change of unheardIn(step)) hit(change)
      })
    },
  },
  'blob-picture': {
    in: ['src/'],
    but: ['src/lib/save-file.ts'],
    word: /\bcreateObjectURL\b/,
    instead: "use a `data:` URL, or save through src/lib/save-file.ts: the page's own policy (`img-src 'self' data:`) blocks a `blob:` picture in production and leaves it blank",
    find: (node, _parents, hit) => { if (calls(node, 'URL', 'createObjectURL')) hit(node) },
  },
  'run-timer-races-start': {
    in: ['runner/test/'],
    tests: true,
    word: /\brunTimeoutMs\b/,
    instead: 'fire the timeout from the test (`heldRunTimeout()`): on a busy CI machine a real one this short goes off before the session has started',
    find: (node, _parents, hit) => {
      const limit = property(node, 'runTimeoutMs')?.value
      if (limit?.type === 'Literal' && limit.value < 10_000 && !property(node, 'timers')) hit(node)
    },
  },
  'secrets-handed-to-child': {
    in: ['scripts/sandbox/'],
    word: /\bchild_process\b/,
    instead: "pass `env` with only what it needs: these scripts hold the sandbox's keys, and a child without one inherits them all",
    find: (node, _parents, hit) => {
      const name = called(node)
      // `exec` and `fork` alone are these; as somebody's method (`/x/.exec(s)`) they aren't.
      if (!['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync'].includes(name) && !(['exec', 'fork'].includes(name) && bare(node.callee).type === 'Identifier')) return
      const given = node.arguments.map(bare).filter(a => !isFunction(a))
      const options = given.find(a => a.type === 'ObjectExpression')
      // Options made elsewhere may carry it. Without any, what's left is the command and its arguments.
      if (options === undefined) { if (given.length <= (/^exec(?:Sync)?$/.test(name) ? 1 : 2)) hit(node); return }
      const env = bare(property(options, 'env')?.value)
      const all = n => pathOf(n) === 'process.env'
      if (env ? all(env) || (env.type === 'ObjectExpression' && env.properties.some(p => p.type === 'SpreadElement' && all(p.argument))) : !spreads(options)) hit(node)
    },
  },
  'commits-cut-at-250': {
    in: ['scripts/'],
    word: /\/commits\b/,
    instead: "ask the compare API (`compare/{base}...{head}`): GitHub's list of a PR's commits stops at 250 and says nothing about the rest",
    find: (node, _parents, hit) => {
      const text = node.type === 'TemplateLiteral' ? node.quasis.map(q => q.value.raw).join('_') : node.type === 'Literal' ? String(node.value) : ''
      if (/\/pulls\/[^/]+\/commits\b/.test(text)) hit(node)
    },
  },
  'exit-code-lost': {
    in: ['../.github/workflows/'],
    name: /\.ya?ml$/,
    word: /=["']?\$\?/,
    instead: 'write `code=0; <command> || code=$?`: GitHub runs a step with `bash -e`, so a command that fails ends the step before the next line reads its code',
    text: (text, hit) => {
      let indent = -1, safe = false, before = ''
      text.split('\n').forEach((line, i) => {
        const block = /^(\s*)(?:- )?run: [|>]/.exec(line)
        const at = line.search(/\S/)
        if (block) { indent = block[1].length; safe = false; before = '' } else if (indent >= 0 && at >= 0 && at <= indent) indent = -1
        const says = line.replace(/(?:^|\s)#.*$/, '').trim()
        if (indent < 0 || block || says === '') return
        const mode = [...says.matchAll(/\bset ([+-])(?:o errexit|\w*e\w*)\b/g)].at(-1)
        if (mode) safe = mode[1] === '+'
        // An `else` and a function start with the code they came in with.
        else if (!safe && /(?:^|;)\s*\w+=(["']?)\$\?\1\s*(?:;|$)/.test(says) && !(/^\w+=/.test(says) && /(?:\belse|\{)$/.test(before))) hit(i + 1)
        before = says
      })
    },
  },
}

/** What `source`, the file at `rel` (from app/), falls into: `[rule, line]` each. */
export function trapsIn(rel, source) {
  const hits = []
  const rules = Object.entries(RULES).filter(([, r]) => reads(r, rel) && r.word.test(source))
  for (const [name, r] of rules) r.text?.(source, line => hits.push([name, line]))
  const inCode = rules.filter(([, r]) => r.find)
  if (inCode.length === 0) return hits
  const program = parseAst(source, { lang: rel.endsWith('.tsx') ? 'tsx' : rel.endsWith('.ts') ? 'ts' : 'js', sourceType: 'module' }, rel)
  const found = new Set()
  walk(program, (node, parents) => { for (const [name, r] of inCode) r.find(node, parents, at => found.add(`${name} ${at.start}`)) })
  return [...hits, ...[...found].map(f => f.split(' ')).map(([name, at]) => [name, source.slice(0, at).split('\n').length])]
}

/** The folders and files a rule names that `paths` has none of: moved or renamed, the rule would read nothing and pass for ever. */
export const goneFrom = paths => Object.entries(RULES).flatMap(([name, r]) =>
  [...(r.in ?? ['']).filter(d => !paths.some(p => p.startsWith(d) && reads(r, p))), ...(r.but ?? []).filter(d => !paths.some(p => p.startsWith(d)))]
    .map(d => `check-known-traps.mjs: ${name} names ${d || 'the app'}, and there's nothing there. Point it at where that code went`))

/**
 * What to say about `files` (`[rel, source]` each), given the allowed sites: every trap that isn't one of them, every
 * site without a reason and every site nothing uses any more. A site is told by its line of code, so moving it is free,
 * and covers one trap: a second, on the same line written again, needs its own.
 */
export function problemsIn(files, allowed) {
  const problems = allowed.filter(a => !a.reason?.trim()).map(a => `check-known-traps.allow.json: ${a.path} (${a.rule}) has no reason`)
  const unused = new Set(allowed)
  for (const [rel, source] of files) {
    for (const [rule, line] of trapsIn(rel, source)) {
      const text = source.split('\n')[line - 1].trim()
      const site = [...unused].find(a => a.rule === rule && a.path === rel && a.code === text)
      if (site) unused.delete(site)
      else problems.push(`${rel}:${line}  ${rule}: ${RULES[rule].instead}\n    ${text.slice(0, 160)}`)
    }
  }
  for (const a of unused) problems.push(`check-known-traps.allow.json: ${a.path} (${a.rule}) is no longer there; remove it`)
  return problems
}

const SKIP = /^(?:node_modules|dist.*|\..*)$/
const filesUnder = (dir, keep) => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  (e.isDirectory() ? (SKIP.test(e.name) ? [] : filesUnder(join(dir, e.name), keep)) : keep.test(e.name) ? [join(dir, e.name)] : []))

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url))
  const allowed = JSON.parse(readFileSync(process.argv[3] ?? new URL('./check-known-traps.allow.json', import.meta.url), 'utf8'))
  const paths = [...filesUnder(app, /(?<!\.d)\.(?:tsx?|mjs)$/), ...filesUnder(join(app, '../.github/workflows'), /\.ya?ml$/)].sort()
  const files = paths.map(p => [relative(app, p).replaceAll('\\', '/'), readFileSync(p, 'utf8')])
  const problems = [...goneFrom(files.map(([rel]) => rel)), ...problemsIn(files, allowed)]
  if (problems.length > 0) { console.error(`known traps:\n${problems.join('\n')}`); process.exit(1) }
  console.log(`known traps: none in ${paths.length} files`)
}
