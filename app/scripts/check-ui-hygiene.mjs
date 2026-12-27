// Part of `npm run lint`: AST & stylesheet guard for UI focus, z-index tokens, Tailwind source scope,
// client storage management, Zustand init TDZ, constructor dynamic imports, and explicit server timeZone.
// Rules:
//   1. tailwind-source-none: src/index.css must declare `@import "tailwindcss" source(none);` so bracketed
//      strings in server/ or tests never generate CSS rules or break client builds.
//   2. bare-outline-none: bans `outline-none` / `outline-0` in src/ (outside src/components/ui/) unless paired
//      with a `focus-visible:` ring/outline/stroke indicator on the same class string.
//   3. raw-z-index: bans raw Tailwind `z-10`..`z-50` in src/ (outside src/components/ui/); use `--app-z-*` tokens.
//   4. unmanaged-storage: ratchets direct `localStorage` / `sessionStorage` accesses in src/ so new client keys
//      do not silently bypass sign-out cleanup or leak across teammates on a shared browser.
//   5. store-getstate-in-create: flags calling `useX.getState()` synchronously inside `const useX = create(...)`
//      (Zustand TDZ crash during store creation).
//   6. unawaited-import-in-constructor: flags dynamic `import(...)` inside class constructors in src/
//      (triggers unhandled rejections and Vitest teardown errors).
//   7. server-intl-missing-timezone: flags `new Intl.DateTimeFormat(...)` in server/ without an explicit
//      `timeZone` option (prevents implicit host/device timezone drift).
//
// Pre-existing sites live in check-ui-hygiene.allow.json with exact per-file counts that can only shrink.
// Usage, in app/: node scripts/check-ui-hygiene.mjs [root dir] [allow file]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseAst } from 'rolldown/parseAst'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'testing', 'fixtures'])
const TEST_HELPER_FILE = /(?:^|\/)test-(?:support|kit|oracle|fixtures|controls|fakes|issuer)\.ts$/
const RAW_Z_RE = /(?:^|[\s'"`])z-(?:10|20|30|40|50)\b/
const OUTLINE_NONE_RE = /\boutline-(?:none|0)\b/
const FOCUS_INDICATOR_RE = /focus-visible:(?:ring|outline|stroke|border)|\[&:focus-visible/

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

const propName = node =>
  node?.type === 'MemberExpression' && !node.computed && node.property?.type === 'Identifier' ? node.property.name : null

/** Check src/index.css for `@import "tailwindcss" source(none);`. */
export function checkIndexCss(css) {
  if (!/@import\s+['"]tailwindcss['"]\s+source\(none\)\s*;/.test(css)) {
    return [{ rule: 'tailwind-source-none', line: 1, detail: 'src/index.css must declare `@import "tailwindcss" source(none);` so non-client files are never scanned' }]
  }
  return []
}

/** Check one TS/TSX file and return `{ rule, line, detail }[]`. */
export function checkFile(rel, source) {
  const lang = rel.endsWith('.tsx') ? 'tsx' : 'ts'
  const program = parseAst(source, { lang, sourceType: 'module' }, rel)
  const lineOf = offset => source.slice(0, offset).split('\n').length
  const hits = []

  const isAppSrc = rel.startsWith('src/')
  const isBaseUi = rel.startsWith('src/components/ui/')
  const isServer = rel.startsWith('server/')

  const checkClassString = (text, startOffset) => {
    if (OUTLINE_NONE_RE.test(text) && !FOCUS_INDICATOR_RE.test(text)) {
      hits.push({ rule: 'bare-outline-none', line: lineOf(startOffset), detail: '`outline-none`/`outline-0` without a `focus-visible:` indicator suppresses keyboard focus rings' })
    }
    if (RAW_Z_RE.test(text)) {
      hits.push({ rule: 'raw-z-index', line: lineOf(startOffset), detail: 'raw Tailwind `z-10..z-50` outside src/components/ui/; use `--app-z-*` tokens' })
    }
  }

  walk(program, node => {
    // Rules 2 & 3: bare outline-none and raw z-index in class strings under src/ (outside base components/ui).
    if (isAppSrc && !isBaseUi) {
      if (node.type === 'Literal' && typeof node.value === 'string') {
        checkClassString(node.value, node.start)
      } else if (node.type === 'TemplateLiteral') {
        const joined = node.quasis.map(q => q.value.raw).join(' ')
        checkClassString(joined, node.start)
      }
    }

    // Rule 4: direct localStorage / sessionStorage access in src/.
    if (isAppSrc && node.type === 'Identifier' && (node.name === 'localStorage' || node.name === 'sessionStorage')) {
      hits.push({ rule: 'unmanaged-storage', line: lineOf(node.start), detail: `direct \`${node.name}\` access (route keys through centralized session/sign-out storage)` })
    }

    // Rule 5: `const useX = create(...)` calling `useX.getState()` synchronously inside the initializer body.
    if (isAppSrc && node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' &&
      node.init?.type === 'CallExpression' && node.init.callee?.type === 'Identifier' && node.init.callee.name === 'create') {
      const storeName = node.id.name
      const creatorArg = node.init.arguments[0]
      if (creatorArg && (creatorArg.type === 'ArrowFunctionExpression' || creatorArg.type === 'FunctionExpression')) {
        // Walk only synchronous statements inside the creator body (skip nested function/method definitions).
        const visitSync = n => {
          if (!n || typeof n !== 'object') return
          if (n !== creatorArg && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration')) return
          if (n.type === 'CallExpression' && propName(n.callee) === 'getState' &&
            n.callee.object?.type === 'Identifier' && n.callee.object.name === storeName) {
            hits.push({ rule: 'store-getstate-in-create', line: lineOf(n.start), detail: `synchronous \`${storeName}.getState()\` inside its own \`create()\` initializer causes a TDZ crash` })
          }
          for (const c of children(n)) visitSync(c)
        }
        visitSync(creatorArg.body)
      }
    }

    // Rule 6: dynamic `import(...)` inside a class constructor in src/.
    if (isAppSrc && node.type === 'MethodDefinition' && node.kind === 'constructor' && node.value?.body) {
      walk(node.value.body, inner => {
        if (inner.type === 'ArrowFunctionExpression' || inner.type === 'FunctionExpression' || inner.type === 'FunctionDeclaration') return false
        if (inner.type === 'ImportExpression') {
          hits.push({ rule: 'unawaited-import-in-constructor', line: lineOf(inner.start), detail: 'unawaited dynamic `import(...)` inside constructor leaks pending loads across tests' })
        }
      })
    }

    // Rule 7: `new Intl.DateTimeFormat(...)` without explicit `timeZone` in server/.
    if (isServer && node.type === 'NewExpression' && node.callee?.type === 'MemberExpression' &&
      node.callee.object?.type === 'Identifier' && node.callee.object.name === 'Intl' &&
      propName(node.callee) === 'DateTimeFormat') {
      const opts = node.arguments[1]
      const hasTz = opts?.type === 'ObjectExpression' && opts.properties.some(p =>
        p.type === 'SpreadElement' || (p.type === 'Property' && !p.computed && p.key?.type === 'Identifier' && p.key.name === 'timeZone'))
      if (!opts || (opts.type === 'ObjectExpression' && !hasTz)) {
        hits.push({ rule: 'server-intl-missing-timezone', line: lineOf(node.start), detail: '`new Intl.DateTimeFormat` in server/ without explicit `timeZone` option' })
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
    else if (/\.tsx?$/.test(e.name) && !/\.test\.|\.spec\.|\.d\.ts$/.test(e.name) && !TEST_HELPER_FILE.test(p.replaceAll('\\', '/'))) out.push(p)
  }
  return out
}

function main([rootArg, allowArg]) {
  const root = rootArg ?? fileURLToPath(new URL('..', import.meta.url))
  const allowFile = allowArg ?? fileURLToPath(new URL('./check-ui-hygiene.allow.json', import.meta.url))
  const allowed = new Map(Object.entries(JSON.parse(readFileSync(allowFile, 'utf8'))))
  const problems = []
  let totalExisting = 0

  const record = (rel, list) => {
    const byRule = new Map()
    for (const h of list) {
      const key = `${h.rule}:${rel}`
      byRule.set(key, [...(byRule.get(key) ?? []), h])
    }
    for (const [key, group] of byRule) {
      const n = allowed.get(key) ?? 0
      allowed.delete(key)
      totalExisting += group.length
      if (group.length > n) {
        const at = group.map(h => `  ${rel}:${h.line}  [${h.rule}] ${h.detail}`).join('\n')
        problems.push(`${key}: ${group.length} hit(s), ${n} allowed:\n${at}`)
      } else if (group.length < n) {
        problems.push(`${key}: ${group.length} hit(s) left, ${n} in check-ui-hygiene.allow.json: lower it to ${group.length}`)
      }
    }
  }

  const indexCss = join(root, 'src/index.css')
  if (existsSync(indexCss)) record('src/index.css', checkIndexCss(readFileSync(indexCss, 'utf8')))

  for (const dir of ['src', 'server']) {
    for (const file of walkFiles(join(root, dir)).sort()) {
      const rel = relative(root, file).replaceAll('\\', '/')
      record(rel, checkFile(rel, readFileSync(file, 'utf8')))
    }
  }

  for (const [key, n] of allowed) {
    problems.push(`${key}: 0 hits left, ${n} in check-ui-hygiene.allow.json: remove its line`)
  }
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`ui hygiene: no new focus, z-index, Tailwind source, storage, TDZ, or timezone regressions (${totalExisting} grandfathered)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
