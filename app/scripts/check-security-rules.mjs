// Part of `npm run lint`: AST guard for static security, ReDoS, CSP blob:, and sanitizer invariants.
// Rules:
//   1. redos-regex: flags regex literals with nested quantifiers (exponential backtracking) or unanchored
//      end-anchored character-class/literal repetition like `/=+$/` (quadratic O(n^2) on long trailing runs).
//   2. zod-record-refine: bans `.refine()` / `.superRefine()` chained directly on `z.record(...)` because Zod
//      strips own `__proto__` keys before `.refine` executes.
//   3. csp-blob-url: bans `URL.createObjectURL` in src/ outside the single download helper (src/lib/save-file.ts),
//      preventing `blob:` URLs in images/previews that violate production CSP `img-src 'self' data:`.
//   4. raw-secret-marker-regex: bans inline `/\[secret:/` regexes outside canonical scrub-marker modules.
//   5. substring-host-check: flags raw `.includes('...com')` / `.endsWith('...com')` hostname checks on URLs
//      outside parsed-URL host boundary helpers.
//   6. hardcoded-pack-display-name: bans checking connector/account sets against the display literal `'Shopify'`
//      in server/egress/ and server/outbox/ (use canonical account/pack ids).
//
// Pre-existing sites live in check-security-rules.allow.json with exact per-file counts that can only shrink.
// Usage, in app/: node scripts/check-security-rules.mjs [root dir] [allow file]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseAst } from 'rolldown/parseAst'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-hub', 'dist-hub-test', 'testing', 'fixtures'])
const TEST_HELPER_FILE = /(?:^|\/)test-(?:support|kit|oracle|fixtures|controls|fakes|issuer)\.ts$/
const BLOB_ALLOW = new Set(['src/lib/save-file.ts'])
const SCRUB_MARKER_ALLOW = /(?:^|\/)(?:scrub[^/]*|trace\/scrub[^/]*)\.ts$/
const SCAN_DIRS = ['shared', 'server', 'hub', 'src', 'runner/src']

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

/**
 * Detect high-confidence super-linear backtracking regex shapes:
 * - Nested unbounded quantifiers: a group containing `+`, `*`, or `{n,}` followed by `+`, `*`, or `{n,}`.
 * - Unanchored end-anchored unbounded repetition: pattern without leading `^` ending in `<atom>+$` or `<atom>*$`
 *   where the atom is a character class or single character (quadratic O(n^2) on long non-matching runs).
 */
export function redosReason(pattern) {
  // Strip character classes (preserving their raw contents so we can test separator disjointness) and escaped chars.
  const classes = []
  let stripped = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\') {
      const next = pattern[i + 1] ?? ''
      stripped += next === 's' || next === 'w' || next === 'd' ? `\\${next}` : `\\${next}`
      i++
      continue
    }
    if (c === '[') {
      let j = i + 1
      for (; j < pattern.length; j++) {
        if (pattern[j] === '\\') { j++; continue }
        if (pattern[j] === ']') break
      }
      classes.push(pattern.slice(i + 1, j))
      stripped += `\x01${classes.length - 1}\x02`
      i = j
      continue
    }
    stripped += c
  }

  // Normalize character class placeholders to `C` for structural scanning, keeping the raw group slice.
  const flat = stripped.replace(/\x01\d+\x02/g, 'C')

  // 1. Nested unbounded quantifiers: `( ... + ... )+` / `( ... * ... )+` where the group is NOT guarded by a
  //    leading non-overlapping literal separator like `(?:-C+)*`, `(?:\.C+)+`, `(?:_C+)+`, `(?:&C+=C+)*`.
  const stack = []
  for (let i = 0; i < flat.length; i++) {
    const c = flat[i]
    if (c === '(') {
      stack.push({ start: i, hasUnbounded: false })
    } else if (c === ')' && stack.length > 0) {
      const top = stack.pop()
      const next = flat[i + 1]
      const isQuantified = next === '+' || next === '*' || (next === '{' && /^\{\d+,\}/.test(flat.slice(i + 1)))
      if (top.hasUnbounded && isQuantified) {
        const inner = flat.slice(top.start + 1, i).replace(/^\?:/, '')
        // A group prefixed by a single fixed delimiter character (not whitespace wildcard `\s` or class `C`)
        // followed by a single quantified atom without alternation is deterministic (e.g. `(?:\.[a-z0-9-]+)*`).
        const hasFixedSep = /^(?:[-_.:,&/;=]|\\[.n/\\-])C[+*](?:\{\d+,\d*\})?$/.test(inner) ||
          /^(?:[-_.:,&/;=]|\\[.n/\\-])\\d[+*]$/.test(inner)
        if (!hasFixedSep) return 'nested unbounded quantifier (exponential backtracking risk)'
      }
      if (top.hasUnbounded && stack.length > 0) stack[stack.length - 1].hasUnbounded = true
    } else if ((c === '+' || c === '*') && flat[i - 1] !== '?' && stack.length > 0) {
      const prev = flat[i - 1]
      if (prev && prev !== '(' && prev !== '?') stack[stack.length - 1].hasUnbounded = true
    } else if (c === '{' && stack.length > 0 && /^\{\d+,\}/.test(flat.slice(i))) {
      stack[stack.length - 1].hasUnbounded = true
    }
  }

  // 2. Unanchored trailing `<single-atom>+$` (quadratic O(n^2) on repeated characters when not `^`-anchored).
  if (!flat.startsWith('^') && !flat.includes('|') && /^(?:[a-zA-Z0-9C=._-]|\\[/\\-])\+\$$/.test(flat)) {
    return 'unanchored trailing unbounded quantifier (quadratic O(n^2) on long input; trim from end in a loop)'
  }
  return null
}

const isZRecordCall = node => {
  if (!node || node.type !== 'CallExpression') return false
  if (node.callee.type === 'MemberExpression' && node.callee.object?.type === 'Identifier' &&
    node.callee.object.name === 'z' && propName(node.callee) === 'record') return true
  if (node.callee.type === 'MemberExpression' && isZRecordCall(node.callee.object)) {
    const p = propName(node.callee)
    if (p === 'optional' || p === 'nullable' || p === 'default' || p === 'describe') return true
  }
  return false
}

/** Check one file and return `{ rule, line, detail }[]`. */
export function checkFile(rel, source) {
  const lang = rel.endsWith('.tsx') ? 'tsx' : rel.endsWith('.ts') ? 'ts' : 'js'
  const program = parseAst(source, { lang, sourceType: 'module' }, rel)
  const lineOf = offset => source.slice(0, offset).split('\n').length
  const hits = []

  walk(program, node => {
    // Rule 1 & Rule 4: RegExp literals.
    if (node.type === 'Literal' && node.regex) {
      const pattern = node.regex.pattern
      const why = redosReason(pattern)
      if (why) hits.push({ rule: 'redos-regex', line: lineOf(node.start), detail: `/${pattern}/: ${why}` })
      if (!SCRUB_MARKER_ALLOW.test(rel) && /\\\[secret:/i.test(pattern)) {
        hits.push({ rule: 'raw-secret-marker-regex', line: lineOf(node.start), detail: 'inline `[secret:` regex outside canonical scrub-marker module' })
      }
    }

    // Rule 2: `z.record(...).refine(...)` / `.superRefine(...)`.
    if ((rel.startsWith('shared/') || rel.startsWith('server/') || rel.startsWith('hub/')) &&
      node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const m = propName(node.callee)
      if ((m === 'refine' || m === 'superRefine') && isZRecordCall(node.callee.object)) {
        hits.push({ rule: 'zod-record-refine', line: lineOf(node.start), detail: '`z.record().refine()` runs after Zod strips own `__proto__` keys; validate raw input via preprocess' })
      }
    }

    // Rule 3: `URL.createObjectURL` in src/ outside download helper.
    if (rel.startsWith('src/') && !BLOB_ALLOW.has(rel) && node.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' && propName(node.callee) === 'createObjectURL') {
      hits.push({ rule: 'csp-blob-url', line: lineOf(node.start), detail: '`URL.createObjectURL` outside src/lib/save-file.ts risks violating production CSP img-src' })
    }

    // Rule 5: substring/suffix host checks against vendor domains.
    if ((rel.startsWith('server/') || rel.startsWith('hub/') || rel.startsWith('shared/')) &&
      node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const m = propName(node.callee)
      const arg = node.arguments[0]
      if ((m === 'includes' || m === 'endsWith') && arg?.type === 'Literal' && typeof arg.value === 'string' &&
        /^(?:\.?|[a-z0-9-]+\.)(?:myshopify\.com|shopify\.com|slack\.com|klaviyo\.com|stripe\.com|googleapis\.com)$/i.test(arg.value)) {
        hits.push({ rule: 'substring-host-check', line: lineOf(node.start), detail: `\`.${m}(${JSON.stringify(arg.value)})\` host check; use parsed URL host boundary helper` })
      }
    }

    // Rule 6: hardcoded `'Shopify'` display-name comparison in server/egress/ or server/outbox/.
    if ((rel.startsWith('server/egress/') || rel.startsWith('server/outbox/')) &&
      ((node.type === 'BinaryExpression' && (node.operator === '===' || node.operator === '!==') &&
        ((node.left?.type === 'Literal' && node.left.value === 'Shopify') || (node.right?.type === 'Literal' && node.right.value === 'Shopify'))) ||
       (node.type === 'CallExpression' && propName(node.callee) === 'includes' &&
        node.arguments[0]?.type === 'Literal' && node.arguments[0].value === 'Shopify'))) {
      hits.push({ rule: 'hardcoded-pack-display-name', line: lineOf(node.start), detail: 'comparing against display string `\'Shopify\'` in egress/outbox; use canonical account/pack id' })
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

function main([rootArg, allowArg]) {
  const root = rootArg ?? fileURLToPath(new URL('..', import.meta.url))
  const allowFile = allowArg ?? fileURLToPath(new URL('./check-security-rules.allow.json', import.meta.url))
  const allowed = new Map(Object.entries(JSON.parse(readFileSync(allowFile, 'utf8'))))
  const problems = []
  let totalExisting = 0

  for (const dir of SCAN_DIRS) {
    for (const file of walkFiles(join(root, dir)).sort()) {
      const rel = relative(root, file).replaceAll('\\', '/')
      const byRule = new Map()
      for (const h of checkFile(rel, readFileSync(file, 'utf8'))) {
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
          problems.push(`${key}: ${list.length} hit(s) left, ${n} in check-security-rules.allow.json: lower it to ${list.length}`)
        }
      }
    }
  }
  for (const [key, n] of allowed) {
    problems.push(`${key}: 0 hits left, ${n} in check-security-rules.allow.json: remove its line`)
  }
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`security rules: no new ReDoS, Zod record refine, CSP blob:, marker regex, or host-substring issues (${totalExisting} grandfathered)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
