// Part of `npm run lint`: AST guard closing E2E, property-test, and unit-test flake holes.
// Rules:
//   1. hook-in-property: registering beforeEach/afterEach/beforeAll/afterAll/onTestFinished inside
//      fc.property, fc.asyncProperty, or a loop leaks thousands of hooks and can OOM Vitest.
//   2. unseeded-random: Math.random(), crypto.randomUUID(), or crypto.getRandomValues() inside
//      *.property.test.ts breaks deterministic PROP_SEED replay.
//   3. float-layout-equality: asserting exact .toBe()/.toEqual() on unrounded boundingBox() or
//      getBoundingClientRect() values in e2e/ flakes on sub-pixel rendering; round or use toBeCloseTo.
//   4. non-retrying-visibility: branching on `if (await loc.isVisible()|isHidden()|isEnabled()|isDisabled())`
//      in e2e/ checks one frame without retrying and races async UI renders.
//   5. wall-clock-extra: closes remaining wall-clock holes in unit tests (new Date().getTime(),
//      Date.now() - this.*, and Date.now() < deadline comparisons).
//   6. proxy-unbound-method: a Proxy get trap returning Reflect.get(...) directly without binding
//      functions breaks native workerd host objects that check private internal slots.
//
// Pre-existing sites live in check-test-hygiene.allow.json with exact per-file counts that can only shrink.
// Usage, in app/: node scripts/check-test-hygiene.mjs [root dir] [allow file]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseAst } from 'rolldown/parseAst'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-hub', 'dist-hub-test', 'check-app-rules-probes'])
const TEST_HOOKS = new Set(['beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'onTestFinished'])
const LOOPS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement'])
const LAYOUT_METHODS = new Set(['boundingBox', 'getBoundingClientRect', 'getClientRects'])
const ROUNDERS = new Set(['round', 'floor', 'ceil', 'trunc'])
const VIS_METHODS = new Set(['isVisible', 'isHidden', 'isEnabled', 'isDisabled'])
const SCAN_DIRS = ['shared', 'server', 'hub', 'src', 'runner', 'evals', 'ops', 'scripts', 'build-support', 'e2e', 'test']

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

const some = (node, pred) => {
  let found = false
  walk(node, n => {
    if (found) return false
    if (pred(n)) { found = true; return false }
  })
  return found
}

const propName = node =>
  node?.type === 'MemberExpression' && !node.computed && node.property?.type === 'Identifier' ? node.property.name : null

const isDateNow = node =>
  node?.type === 'CallExpression' && node.arguments.length === 0 &&
  propName(node.callee) === 'now' && node.callee.object?.type === 'Identifier' && node.callee.object.name === 'Date'

const isFcProperty = node =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  node.callee.object?.type === 'Identifier' && node.callee.object.name === 'fc' &&
  (propName(node.callee) === 'property' || propName(node.callee) === 'asyncProperty')

const isRoundedExpr = node => {
  if (!node) return false
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' &&
    node.callee.object?.type === 'Identifier' && node.callee.object.name === 'Math' &&
    ROUNDERS.has(propName(node.callee))) return true
  return false
}

const hasUnroundedLayoutRead = node => {
  if ((node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression') && node.body?.type === 'BlockStatement') {
    const returns = []
    walk(node.body, n => {
      if (n !== node && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration')) return false
      if (n.type === 'ReturnStatement') returns.push(n.argument)
    })
    if (returns.length > 0 && returns.every(r => isRoundedExpr(r) || isNullishLiteral(r) || (r && some(r, isRoundedExpr)))) return false
  }
  let bad = false
  const visit = n => {
    if (bad || !n || typeof n !== 'object') return
    if (isRoundedExpr(n)) return
    if (n.type === 'CallExpression' && LAYOUT_METHODS.has(propName(n.callee))) {
      bad = true; return
    }
    for (const c of children(n)) visit(c)
  }
  visit(node)
  return bad
}

const isNullishLiteral = node =>
  (node?.type === 'Literal' && node.value === null) ||
  (node?.type === 'Identifier' && node.name === 'undefined')

/** Check one file and return `{ rule, line, detail }[]`. */
export function checkFile(rel, source) {
  const lang = rel.endsWith('.tsx') ? 'tsx' : rel.endsWith('.ts') ? 'ts' : 'js'
  const program = parseAst(source, { lang, sourceType: 'module' }, rel)
  const lineOf = offset => source.slice(0, offset).split('\n').length
  const hits = []

  const isPropTest = /\.property\.test\.tsx?$/.test(rel)
  const isE2eSpec = rel.startsWith('e2e/') && rel.endsWith('.spec.ts')
  const isUnitTest = !rel.startsWith('e2e/') && (/\.test\.(?:tsx?|mjs)$/.test(rel) || /(?:^|\/)testing\//.test(rel))
  const isWallClockHelper = rel === 'shared/testing/wall-clock.ts'

  // Rule 1: test hook registered inside fc.property / fc.asyncProperty or a loop.
  if (isUnitTest || isE2eSpec) {
    const checkHookScope = (node, inside) => {
      if (!node || typeof node !== 'object') return
      const nowInside = inside || isFcProperty(node) || LOOPS.has(node.type)
      if (nowInside && node.type === 'CallExpression' && node.callee.type === 'Identifier' && TEST_HOOKS.has(node.callee.name)) {
        hits.push({ rule: 'hook-in-property', line: lineOf(node.start), detail: `\`${node.callee.name}()\` registered inside a property or loop` })
      }
      for (const c of children(node)) checkHookScope(c, nowInside)
    }
    checkHookScope(program, false)
  }

  // Rule 2: unseeded randomness inside *.property.test.ts.
  if (isPropTest) {
    walk(program, node => {
      if (node.type !== 'CallExpression') return
      const p = propName(node.callee)
      const obj = node.callee.type === 'MemberExpression' ? node.callee.object : null
      if (obj?.type === 'Identifier' && obj.name === 'Math' && p === 'random') {
        hits.push({ rule: 'unseeded-random', line: lineOf(node.start), detail: '`Math.random()` inside a property test breaks PROP_SEED replay' })
      }
      if (obj?.type === 'Identifier' && obj.name === 'crypto' && (p === 'randomUUID' || p === 'getRandomValues')) {
        hits.push({ rule: 'unseeded-random', line: lineOf(node.start), detail: `\`crypto.${p}()\` inside a property test breaks PROP_SEED replay` })
      }
    })
  }

  // Rule 3 & Rule 4: E2E float layout equality and non-retrying visibility branches.
  if (isE2eSpec) {
    walk(program, node => {
      // Rule 3: expect(...boundingBox()...).toBe(x) / toEqual(x) where x is not null/undefined and value is unrounded.
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
        const matcher = propName(node.callee)
        if ((matcher === 'toBe' || matcher === 'toEqual') && !isNullishLiteral(node.arguments[0])) {
          let base = node.callee.object
          if (base.type === 'MemberExpression' && propName(base) === 'not') base = base.object
          if (base.type === 'CallExpression') {
            const isExp = (base.callee.type === 'Identifier' && base.callee.name === 'expect') ||
              (base.callee.type === 'MemberExpression' && base.callee.object?.type === 'Identifier' && base.callee.object.name === 'expect' &&
                (propName(base.callee) === 'poll' || propName(base.callee) === 'soft'))
            if (isExp && base.arguments[0] && hasUnroundedLayoutRead(base.arguments[0])) {
              hits.push({ rule: 'float-layout-equality', line: lineOf(node.start), detail: `exact \`.${matcher}()\` on unrounded layout coordinates (round with Math.round or use toBeCloseTo)` })
            }
          }
        }
      }

      // Rule 4: `if (await loc.isVisible()|isHidden()|isEnabled()|isDisabled())`.
      if (node.type === 'IfStatement') {
        const hasVis = some(node.test, n =>
          n.type === 'AwaitExpression' && n.argument?.type === 'CallExpression' && VIS_METHODS.has(propName(n.argument.callee)))
        if (hasVis) {
          hits.push({ rule: 'non-retrying-visibility', line: lineOf(node.start), detail: 'non-retrying `if (await loc.isVisible/isHidden/isEnabled/isDisabled())` races async UI state' })
        }
      }
    })
  }

  // Rule 5: wall-clock gaps in unit tests (`new Date().getTime()`, `Date.now() - this.*`, `Date.now() < deadline`).
  if (isUnitTest && !isWallClockHelper) {
    walk(program, node => {
      if (node.type === 'CallExpression' && propName(node.callee) === 'getTime' &&
        node.callee.object?.type === 'NewExpression' && node.callee.object.callee?.type === 'Identifier' &&
        node.callee.object.callee.name === 'Date' && node.callee.object.arguments.length === 0) {
        hits.push({ rule: 'wall-clock-extra', line: lineOf(node.start), detail: '`new Date().getTime()` in unit test' })
      }
      if (node.type === 'BinaryExpression' && node.operator === '-' && isDateNow(node.left) &&
        node.right?.type === 'MemberExpression' && node.right.object?.type === 'ThisExpression') {
        hits.push({ rule: 'wall-clock-extra', line: lineOf(node.start), detail: '`Date.now() - this.*` elapsed-time read in unit test' })
      }
      if (node.type === 'BinaryExpression' && (node.operator === '<' || node.operator === '<=' || node.operator === '>' || node.operator === '>=') &&
        (isDateNow(node.left) || isDateNow(node.right))) {
        hits.push({ rule: 'wall-clock-extra', line: lineOf(node.start), detail: '`Date.now()` deadline comparison in unit test' })
      }
    })
  }

  // Rule 6: Proxy `get` trap returning `Reflect.get(...)` directly without binding functions.
  if (rel.startsWith('server/') || isUnitTest) {
    walk(program, node => {
      if (node.type !== 'NewExpression' || node.callee?.type !== 'Identifier' || node.callee.name !== 'Proxy') return
      const handler = node.arguments[1]
      if (!handler || handler.type !== 'ObjectExpression') return
      const getProp = handler.properties.find(p => p.type === 'Property' && !p.computed && p.key?.type === 'Identifier' && p.key.name === 'get')
      if (!getProp?.value) return
      const returnsRawReflect = some(getProp.value, n =>
        n.type === 'ReturnStatement' && n.argument?.type === 'CallExpression' &&
        n.argument.callee.type === 'MemberExpression' && n.argument.callee.object?.type === 'Identifier' &&
        n.argument.callee.object.name === 'Reflect' && propName(n.argument.callee) === 'get')
      if (returnsRawReflect) {
        hits.push({ rule: 'proxy-unbound-method', line: lineOf(getProp.start), detail: 'Proxy `get` trap returns raw `Reflect.get(...)` without binding function values' })
      }
    })
  }

  return hits
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, out)
    else if (/\.(?:tsx?|mjs)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

function main([rootArg, allowArg]) {
  const root = rootArg ?? fileURLToPath(new URL('..', import.meta.url))
  const allowFile = allowArg ?? fileURLToPath(new URL('./check-test-hygiene.allow.json', import.meta.url))
  const allowed = new Map(Object.entries(JSON.parse(readFileSync(allowFile, 'utf8'))))
  const problems = []
  let totalExisting = 0

  for (const dir of SCAN_DIRS) {
    for (const file of walkFiles(join(root, dir)).sort()) {
      const rel = relative(root, file).replaceAll('\\', '/')
      if (rel === 'scripts/check-test-hygiene.test.mjs') continue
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
          problems.push(`${key}: ${list.length} hit(s) left, ${n} in check-test-hygiene.allow.json: lower it to ${list.length}`)
        }
      }
    }
  }
  for (const [key, n] of allowed) {
    problems.push(`${key}: 0 hits left, ${n} in check-test-hygiene.allow.json: remove its line`)
  }
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`test hygiene: no new flake patterns (${totalExisting} grandfathered in allowlist)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
