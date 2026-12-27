// Part of `npm run lint`: AST guard for Cloudflare Workers and Durable Object runtime traps.
// Each rule catches a platform failure mode that passes single-isolate unit tests and breaks in production:
//   1. unconsumed-body: early return/continue/break after `await bucket.get(...)` or `await fetch(...)` without
//      reading or cancelling the body (leaks one of the 6 Workers simultaneous connections).
//   2. rpc-bind: `.bind(...)` on a non-SQL receiver in Worker/DO code (on a DurableObjectStub/RpcStub Proxy,
//      reading `.bind` invokes a remote RPC method named "bind" and throws at runtime).
//   3. stream-concat-search: `buf += chunk` paired with `.indexOf`/`.match`/`.includes`/`.search` on `buf` inside
//      a `while` or `for await` loop (triggers O(N^2) V8 ConsString flattening in single-threaded DOs).
//   4. mutable-module-state: top-level `let` or mutated top-level `Map`/`Set`/array in Worker/DO/upstream code
//      (silently dropped when Cloudflare swaps isolates, or leaks memory across requests).
//   5. double-clock-read: calling `Date.now()` or `this.now()` twice inside one object literal (produces skewed
//      timestamps when the millisecond ticks between reads).
//   6. fetch-no-signal: calling `fetch(url)` without an AbortSignal in hub/ or scripts/ (a stalled upstream can
//      hang a DO or CI job indefinitely).
//
// Pre-existing sites live in check-workers-safety.allow.json with exact per-file counts that can only shrink.
// Usage, in app/: node scripts/check-workers-safety.mjs [root dir] [allow file]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseAst } from 'rolldown/parseAst'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-hub', 'dist-hub-test', 'testing', 'fixtures'])
const TEST_HELPER_FILE = /(?:^|\/)test-(?:support|kit|oracle|fixtures|controls|fakes|issuer)\.ts$/
const MUTATION_METHODS = new Set(['set', 'add', 'delete', 'clear', 'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse'])
const SEARCH_METHODS = new Set(['indexOf', 'lastIndexOf', 'match', 'matchAll', 'includes', 'search'])
const BODY_CONSUMERS = new Set(['text', 'json', 'arrayBuffer', 'bytes', 'blob', 'formData', 'clone'])
const SQL_RE = /\b(?:prepare|stmt|sql|db|query)\b/i
const BUCKET_RE = /\b(?:bucket|files|r2)\b/i
const REQ_IDENT_RE = /^req(?:uest)?$/i

const children = node => {
  if (!node || typeof node !== 'object') return []
  const out = []
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) {
      for (const item of v) if (item && typeof item === 'object' && typeof item.type === 'string') out.push(item)
    } else if (v && typeof v === 'object' && typeof v.type === 'string') out.push(v)
  }
  return out
}

const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return
  if (fn(node) === false) return
  for (const c of children(node)) walk(c, fn)
}

const propName = node => {
  if (!node || node.type !== 'MemberExpression') return null
  if (!node.computed && node.property?.type === 'Identifier') return node.property.name
  return null
}

const isClockCall = node => {
  if (node?.type !== 'CallExpression' || node.arguments.length !== 0) return false
  const c = node.callee
  if (c.type !== 'MemberExpression' || c.computed || c.property?.type !== 'Identifier' || c.property.name !== 'now') return false
  return (c.object.type === 'Identifier' && c.object.name === 'Date') || c.object.type === 'ThisExpression'
}

const isFetchCall = node =>
  node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'fetch'

const isBucketGetCall = node => {
  if (node?.type !== 'CallExpression' || propName(node.callee) !== 'get') return false
  const obj = node.callee.object
  if (obj.type === 'Identifier') return BUCKET_RE.test(obj.name)
  if (obj.type === 'MemberExpression') {
    const p = propName(obj)
    return p !== null && BUCKET_RE.test(p)
  }
  return false
}

const isSqlBindTarget = obj => {
  if (!obj) return false
  if (obj.type === 'CallExpression') {
    const p = propName(obj.callee)
    if (p === 'prepare' || p === 'stmt' || p === 'sql') return true
    if (obj.callee.type === 'Identifier' && SQL_RE.test(obj.callee.name)) return true
  }
  if (obj.type === 'Identifier') return SQL_RE.test(obj.name)
  if (obj.type === 'MemberExpression') {
    const p = propName(obj)
    return p !== null && SQL_RE.test(p)
  }
  return false
}

const consumesIdent = (node, name) => {
  let used = false
  walk(node, n => {
    if (used) return false
    if (n.type === 'CallExpression') {
      const p = propName(n.callee)
      if (p && BODY_CONSUMERS.has(p) && n.callee.object?.type === 'Identifier' && n.callee.object.name === name) {
        used = true; return false
      }
      if (n.callee.type === 'MemberExpression' && n.callee.object?.type === 'MemberExpression' &&
        propName(n.callee.object) === 'body' && n.callee.object.object?.type === 'Identifier' &&
        n.callee.object.object.name === name && (p === 'cancel' || p === 'pipeTo' || p === 'getReader' || p === 'pipeThrough')) {
        used = true; return false
      }
      if (n.arguments.some(a => a.type === 'Identifier' && a.name === name)) {
        used = true; return false
      }
    }
    if (n.type === 'ReturnStatement' && n.argument?.type === 'Identifier' && n.argument.name === name) {
      used = true; return false
    }
    if (n.type === 'ObjectExpression' && n.properties.some(p => p.type === 'Property' && p.value?.type === 'Identifier' && p.value.name === name)) {
      used = true; return false
    }
  })
  return used
}

const hasEarlyExitWithoutConsume = (stmt, name) => {
  if (!stmt) return false
  let bad = false
  walk(stmt, n => {
    if (bad) return false
    if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') return false
    if (n.type === 'ReturnStatement' || n.type === 'ContinueStatement' || n.type === 'BreakStatement') {
      if (n.type === 'ReturnStatement' && n.argument && consumesIdent(n.argument, name)) return false
      if (n.type === 'ReturnStatement' && n.argument?.type === 'Identifier' && n.argument.name === name) return false
      bad = true
      return false
    }
  })
  if (!bad) return false
  return !consumesIdent(stmt, name)
}

/** Check one source file and return `{ rule, line, detail }[]`. */
export function checkFile(rel, source) {
  const lang = rel.endsWith('.tsx') ? 'tsx' : rel.endsWith('.ts') ? 'ts' : 'js'
  const program = parseAst(source, { lang, sourceType: 'module' }, rel)
  const lineOf = offset => source.slice(0, offset).split('\n').length
  const hits = []
  const isWorkerOrHub = rel.startsWith('server/') || rel.startsWith('hub/')
  const isRuntime = isWorkerOrHub || rel.startsWith('worker/') || rel.startsWith('test/upstreams/')
  const isClockScope = isWorkerOrHub || rel.startsWith('runner/src/')
  const isFetchScope = rel.startsWith('hub/') || rel.startsWith('scripts/')

  // Rule 4: mutable module-level state in Workers/DOs/upstreams.
  if (isRuntime) {
    const topLets = new Map()
    const topContainers = new Map()
    for (const stmt of program.body) {
      const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt
      if (!decl || decl.type !== 'VariableDeclaration') continue
      for (const d of decl.declarations) {
        if (d.id?.type !== 'Identifier') continue
        if (decl.kind === 'let') topLets.set(d.id.name, d.start)
        else if (decl.kind === 'const' && d.init) {
          const init = d.init
          const isNewMapSet = init.type === 'NewExpression' && init.callee?.type === 'Identifier' && (init.callee.name === 'Map' || init.callee.name === 'Set')
          const isArr = init.type === 'ArrayExpression'
          if (isNewMapSet || isArr) topContainers.set(d.id.name, d.start)
        }
      }
    }
    const mutated = new Set()
    if (topContainers.size > 0) {
      walk(program, n => {
        if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object?.type === 'Identifier') {
          const p = propName(n.callee)
          if (p && MUTATION_METHODS.has(p) && topContainers.has(n.callee.object.name)) mutated.add(n.callee.object.name)
        }
      })
    }
    for (const [name, start] of topLets) hits.push({ rule: 'mutable-module-state', line: lineOf(start), detail: `top-level \`let ${name}\`` })
    for (const name of mutated) hits.push({ rule: 'mutable-module-state', line: lineOf(topContainers.get(name)), detail: `mutated top-level container \`${name}\`` })
  }

  walk(program, node => {
    // Rule 1: unconsumed R2 or fetch body on early exit in Worker/hub blocks.
    if (isWorkerOrHub && node.type === 'BlockStatement') {
      const stmts = node.body
      for (let i = 0; i < stmts.length; i++) {
        const s = stmts[i]
        if (s.type !== 'VariableDeclaration') continue
        for (const d of s.declarations) {
          if (d.id?.type !== 'Identifier' || d.init?.type !== 'AwaitExpression') continue
          const arg = d.init.argument
          if (!isFetchCall(arg) && !isBucketGetCall(arg)) continue
          const name = d.id.name
          // Scan subsequent statements until `name` is consumed; flag an early-exit branch before consumption.
          for (let j = i + 1; j < stmts.length; j++) {
            const next = stmts[j]
            if (next.type === 'IfStatement') {
              // Skip null/falsy guard (`if (!obj) return` or `if (obj === null) return` has no body to leak).
              const test = next.test
              const isNullGuard =
                (test.type === 'UnaryExpression' && test.operator === '!' && test.argument?.type === 'Identifier' && test.argument.name === name) ||
                (test.type === 'BinaryExpression' && (test.operator === '===' || test.operator === '==') &&
                  ((test.left?.type === 'Identifier' && test.left.name === name && (test.right?.value === null || test.right?.name === 'undefined')) ||
                   (test.right?.type === 'Identifier' && test.right.name === name && (test.left?.value === null || test.left?.name === 'undefined'))))
              if (!isNullGuard && hasEarlyExitWithoutConsume(next.consequent, name)) {
                hits.push({ rule: 'unconsumed-body', line: lineOf(next.start), detail: `early exit before consuming or cancelling \`${name}\`` })
              }
            }
            if (consumesIdent(next, name)) break
          }
        }
      }
    }

    // Rule 2: `.bind(...)` on non-SQL receivers in server/ and hub/ (Proxy `.bind(target)` stays allowed).
    if (isWorkerOrHub && node.type === 'CallExpression' && propName(node.callee) === 'bind') {
      const bindsProxyTarget = node.arguments.length === 1 && node.arguments[0]?.type === 'Identifier' && node.arguments[0].name === 'target'
      if (!bindsProxyTarget && !isSqlBindTarget(node.callee.object)) {
        hits.push({ rule: 'rpc-bind', line: lineOf(node.start), detail: '`.bind(...)` outside SQL statement (crashes on DurableObjectStub/RpcStub proxies)' })
      }
    }

    // Rule 3: O(N^2) string concat + search inside while / for-await loops.
    if (isWorkerOrHub && (node.type === 'WhileStatement' || (node.type === 'ForOfStatement' && node.await))) {
      const appended = new Set()
      const searched = new Set()
      walk(node.body, inner => {
        if (inner.type === 'FunctionDeclaration' || inner.type === 'FunctionExpression' || inner.type === 'ArrowFunctionExpression') return false
        if (inner.type === 'AssignmentExpression' && inner.operator === '+=' && inner.left?.type === 'Identifier') appended.add(inner.left.name)
        if (inner.type === 'CallExpression' && inner.callee.type === 'MemberExpression' && inner.callee.object?.type === 'Identifier') {
          const p = propName(inner.callee)
          if (p && SEARCH_METHODS.has(p)) searched.add(inner.callee.object.name)
        }
      })
      for (const name of appended) {
        if (searched.has(name)) {
          hits.push({ rule: 'stream-concat-search', line: lineOf(node.start), detail: `\`${name} += ...\` searched in loop (O(N^2) ConsString flattening)` })
        }
      }
    }

    // Rule 5: multiple synchronous clock reads inside one object literal.
    if (isClockScope && node.type === 'ObjectExpression') {
      let clocks = 0
      walk(node, inner => {
        if (inner !== node && (inner.type === 'FunctionDeclaration' || inner.type === 'FunctionExpression' || inner.type === 'ArrowFunctionExpression')) return false
        if (isClockCall(inner)) clocks++
      })
      if (clocks >= 2) {
        hits.push({ rule: 'double-clock-read', line: lineOf(node.start), detail: `${clocks} clock reads in one object literal (capture once into a local const)` })
      }
    }

    // Rule 6: `fetch(url)` without `signal` in hub/ and scripts/ (a pre-built `Request` variable carries its own signal).
    if (isFetchScope && isFetchCall(node)) {
      const first = node.arguments[0]
      const opts = node.arguments[1]
      const isRequestObj = first?.type === 'Identifier' && REQ_IDENT_RE.test(first.name)
      if (!opts && !isRequestObj) {
        hits.push({ rule: 'fetch-no-signal', line: lineOf(node.start), detail: '`fetch()` without an AbortSignal deadline' })
      } else if (opts?.type === 'ObjectExpression') {
        const hasSignalOrSpread = opts.properties.some(p =>
          p.type === 'SpreadElement' || (p.type === 'Property' && !p.computed && p.key?.type === 'Identifier' && p.key.name === 'signal'))
        if (!hasSignalOrSpread) {
          hits.push({ rule: 'fetch-no-signal', line: lineOf(node.start), detail: '`fetch()` options object missing `signal`' })
        }
      }
    }
  })

  return hits
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, out)
    else if (/\.(?:tsx?|mjs)$/.test(e.name) && !/\.test\.|\.spec\.|\.d\.ts$/.test(e.name) && !TEST_HELPER_FILE.test(p.replaceAll('\\', '/'))) out.push(p)
  }
  return out
}

const SCAN_DIRS = ['server', 'hub', 'worker', 'test/upstreams', 'runner/src', 'scripts']

function main([rootArg, allowArg]) {
  const root = rootArg ?? fileURLToPath(new URL('..', import.meta.url))
  const allowFile = allowArg ?? fileURLToPath(new URL('./check-workers-safety.allow.json', import.meta.url))
  const allowed = new Map(Object.entries(JSON.parse(readFileSync(allowFile, 'utf8'))))
  const problems = []
  let totalExisting = 0

  for (const dir of SCAN_DIRS) {
    for (const file of walkFiles(join(root, dir)).sort()) {
      const rel = relative(root, file).replaceAll('\\', '/')
      const source = readFileSync(file, 'utf8')
      const byRule = new Map()
      for (const h of checkFile(rel, source)) {
        const key = `${h.rule}:${rel}`
        byRule.set(key, [...(byRule.get(key) ?? []), h])
      }
      for (const [key, list] of byRule) {
        const n = allowed.get(key) ?? 0
        allowed.delete(key)
        totalExisting += list.length
        if (list.length > n) {
          const at = list.map(h => `  ${rel}:${h.line}  [${h.rule}] ${h.detail}`).join('\n')
          problems.push(`${key}: ${list.length} hit(s), ${n} allowed:\n${at}`)
        } else if (list.length < n) {
          problems.push(`${key}: ${list.length} hit(s) left, ${n} in check-workers-safety.allow.json: lower it to ${list.length}`)
        }
      }
    }
  }
  for (const [key, n] of allowed) {
    problems.push(`${key}: 0 hits left, ${n} in check-workers-safety.allow.json: remove its line`)
  }
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`workers safety: no new Cloudflare Workers/DO runtime traps (${totalExisting} grandfathered in allowlist)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
