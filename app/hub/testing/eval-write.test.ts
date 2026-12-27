// EvalWriteGateway's source rules: it holds no credential and makes no outside request, and only the
// test build's main module exports it. Ways it could fail, written down first:
//  1. the gateway's module reaches the network (`fetch(`, a socket) or reads any binding but its log's D1 (a token key,
//     a client secret, a SignIn object);
//  2. it imports a connector, the SignIn objects or the test upstreams (a path to a real or fake store);
//  3. the deployable main module exports it, or the test build's main module stops exporting it (or anything the
//     deployable one exports).
import { existsSync, readFileSync } from 'node:fs'
import { posix, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (rel: string): string => readFileSync(join(import.meta.dirname, rel), 'utf8')

/** Strip `//` and block comments without touching strings, so a URL or comment marker inside a string stays code. */
function stripComments(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (c === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i = Math.min(i + 2, text.length)
      out += ' '
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      out += c
      i++
      while (i < text.length) {
        const ch = text[i]!
        out += ch
        i++
        if (ch === '\\' && i < text.length) {
          out += text[i]!
          i++
        } else if (ch === c) break
      }
      continue
    }
    out += c
    i++
  }
  return out
}

/** Every static import or re-export specifier: single or double quoted, and side-effect imports too. */
function importSpecifiers(code: string): string[] {
  const specs: string[] = []
  for (const m of code.matchAll(/(?:^|\n)\s*import(?:\s+type)?\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g)) specs.push(m[1]!)
  for (const m of code.matchAll(/(?:^|\n)\s*export(?:\s+type)?\s+(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g)) specs.push(m[1]!)
  return specs
}

const BANNED_WORDS = ['ctx', 'globalThis', 'self', 'caches', 'fetch'] as const
const BANNED_NEEDLES = ['connect(', 'WebSocket', 'XMLHttpRequest', 'import('] as const
const CREDENTIAL = /secret|token|password|private|signin|api_?key|client_?id|authorization|bearer/i
const EVAL_WRITE_IMPORTS = ['../index/contract.js', '../index/schemas.js', 'cloudflare:workers']

function networkViolations(text: string): string[] {
  const code = stripComments(text)
  return [
    ...BANNED_WORDS.filter(w => new RegExp(`\\b${w}\\b`).test(code)),
    ...BANNED_NEEDLES.filter(n => code.includes(n)),
  ]
}

function bindingViolations(text: string): string[] {
  const code = stripComments(text)
  const all = (code.match(/\benv\b/g) ?? []).length
  const log = (code.match(/this\.env\.EVAL_WRITE_LOG/g) ?? []).length
  return all === log ? [] : ['env']
}

function credentialViolations(text: string): string[] {
  return CREDENTIAL.test(stripComments(text)) ? ['credential'] : []
}

function importViolations(text: string): string[] {
  const imports = importSpecifiers(stripComments(text)).sort()
  return JSON.stringify(imports) === JSON.stringify(EVAL_WRITE_IMPORTS) ? [] : ['imports']
}

function sourceViolations(text: string): string[] {
  return [...networkViolations(text), ...bindingViolations(text), ...credentialViolations(text), ...importViolations(text)]
}

const APP_ROOT = join(import.meta.dirname, '../..')
const PINNED_CLOSURE = [
  'hub/codemode/caps.ts',
  'hub/connectors/mcp/inline-pictures.ts',
  'hub/index/card-contract.ts',
  'hub/index/contract.ts',
  'hub/index/schemas.ts',
  'hub/testing/eval-write.ts',
  'shared/currency-digits.ts',
  'shared/list-cut.ts',
  'shared/packs/ecommerce-shopify/pack.ts',
  'shared/packs/installed.ts',
  'shared/packs/types.ts',
  'shared/protocol/tool-links.ts',
  'shared/protocol/typed-links.ts',
  'shared/protocol/webfetch-hosts.ts',
  'shared/spend.ts',
].sort()
const PINNED_PACKAGES = ['cloudflare:workers', 'zod']

/** Every module and bare package reachable from eval-write.ts by static imports or re-exports. */
function closureOf(overrides: Record<string, string> = {}): { files: string[]; packages: string[] } {
  const files = new Set<string>()
  const packages = new Set<string>()
  const walk = (rel: string): void => {
    if (files.has(rel)) return
    files.add(rel)
    const text = rel in overrides ? overrides[rel]! : existsSync(join(APP_ROOT, rel)) ? readFileSync(join(APP_ROOT, rel), 'utf8') : undefined
    if (text === undefined) return
    for (const spec of importSpecifiers(stripComments(text))) {
      if (!spec.startsWith('.')) {
        packages.add(spec)
        continue
      }
      const base = posix.normalize(posix.join(posix.dirname(rel), spec))
      const res = base.endsWith('.js') ? base.slice(0, -3) + '.ts' : base
      walk(res in overrides || existsSync(join(APP_ROOT, res)) ? res : base)
    }
  }
  walk('hub/testing/eval-write.ts')
  return { files: [...files].sort(), packages: [...packages].sort() }
}

function closureViolations(overrides: Record<string, string> = {}): string[] {
  const { files, packages } = closureOf(overrides)
  const out: string[] = []
  if (JSON.stringify(files) !== JSON.stringify(PINNED_CLOSURE)) out.push(`files:${files.join(',')}`)
  if (JSON.stringify(packages) !== JSON.stringify(PINNED_PACKAGES)) out.push(`packages:${packages.join(',')}`)
  return out
}

describe('EvalWriteGateway holds nothing and reaches nothing (failures 1 and 2)', () => {
  const gateway = stripComments(src('./eval-write.ts'))
  it('makes no outside request', () => {
    expect(networkViolations(src('./eval-write.ts'))).toEqual([])
  })
  it('reads no binding but EVAL_WRITE_LOG, and names no credential', () => {
    expect(bindingViolations(src('./eval-write.ts'))).toEqual([])
    expect(credentialViolations(src('./eval-write.ts'))).toEqual([])
  })
  it('imports only the runtime\'s entrypoint class, the contract\'s types and its request schema', () => {
    expect(importSpecifiers(gateway).sort()).toEqual(EVAL_WRITE_IMPORTS)
  })
})

describe('the source checker refuses the known ways around it', () => {
  const original = src('./eval-write.ts')
  const call = 'return await evalWrite(this.env.EVAL_WRITE_LOG, req, Date.now())'
  const withCall = (before: string): string => {
    const changed = original.replace(call, `${before}\n      ${call}`)
    expect(changed, before).not.toBe(original)
    return changed
  }
  const withCalls = (...lines: string[]): string => withCall(lines.join('\n      '))
  const withImport = (line: string): string => {
    const first = "import { WorkerEntrypoint } from 'cloudflare:workers'"
    const changed = original.replace(first, `${first}\n${line}`)
    expect(changed, line).not.toBe(original)
    return changed
  }

  it('passes the real source and ignores comments, including banned words in them', () => {
    expect(sourceViolations(original)).toEqual([])
    expect(sourceViolations(`// fetch(ctx) self caches globalThis\n${original}`)).toEqual([])
    expect(sourceViolations(withCalls("const u = 'https://x.example'; void u"))).toEqual([])
  })

  const plants: [name: string, text: string, rule: string][] = [
    ['loopback through ctx.exports', withCalls('void this.ctx.exports.WriteGateway'), 'ctx'],
    ['a saved fetch', withCalls('const f = fetch; void f'), 'fetch'],
    ['fetch with whitespace', withCalls('void fetch (req)'), 'fetch'],
    ['optional fetch call', withCalls('void fetch?.(req)'), 'fetch'],
    ['globalThis.fetch', withCalls('void globalThis.fetch(req)'), 'globalThis'],
    ['self', withCalls('void self'), 'self'],
    ['caches', withCalls('void caches'), 'caches'],
    ['a URL string before fetch', withCalls("const u = 'https://x.example'; await fetch(u)"), 'fetch'],
    ['block comment markers inside strings', withCalls("const a = '/*'; await fetch(a); const b = '*/'"), 'fetch'],
    ['bracket env access', original.replace('this.env.EVAL_WRITE_LOG', "this.env['LOADER']"), 'env'],
    ['destructured env binding', withCalls('const { LOADER } = this.env; void LOADER'), 'env'],
    ['double-quoted new import', withImport('import { x } from "../connectors/evil.js"'), 'imports'],
    ['side-effect import', withImport("import '../connectors/evil.js'"), 'imports'],
    ['dynamic import', withCalls("await import('../connectors/evil.js')"), 'import('],
    ['WebSocket', withCalls('void WebSocket'), 'WebSocket'],
    ['XMLHttpRequest', withCalls('void XMLHttpRequest'), 'XMLHttpRequest'],
    ['connect call', withCalls('connect(req)'), 'connect('],
    ['a credential name', withCalls('const token = 1; void token'), 'credential'],
  ]

  it('every planted source change fails with its rule', () => {
    for (const [name, text, rule] of plants) expect(sourceViolations(text), name).toContain(rule)
  })

  const schemas = src('../index/schemas.ts')
  const contract = src('../index/contract.ts')
  const closurePlants: [name: string, overrides: Record<string, string>][] = [
    ['a new import in schemas.ts', {
      'hub/index/schemas.ts': schemas.replace("import { z } from 'zod'", "import { z } from 'zod'\nimport { shopify } from '../connectors/shopify.ts'"),
    }],
    ['a new import in contract.ts', {
      'hub/index/contract.ts': contract.replace("import type { ToolSpend } from '../../shared/spend.ts'", "import type { ToolSpend } from '../../shared/spend.ts'\nimport 'node:fs'"),
    }],
  ]

  it('pins the whole import closure of eval-write.ts to its known modules and packages, so a new import in schemas.ts or contract.ts fails', () => {
    expect(closureViolations()).toEqual([])
    for (const [name, overrides] of closurePlants) expect(closureViolations(overrides), name).not.toEqual([])
  })
})

describe('only the test build exports it (failure 3)', () => {
  it('the deployable main module never names it; the test build\'s main re-exports everything and adds it', () => {
    expect(src('../index/index.ts')).not.toContain('EvalWriteGateway')
    const entry = stripComments(src('./entry/index.ts'))
    // Every name the deployable main exports (its classes and re-exports, and the default), re-exported by name.
    const deployable = stripComments(src('../index/index.ts'))
    const names = [
      ...[...deployable.matchAll(/^export class (\w+)/gm)].map(m => m[1]),
      ...[...deployable.matchAll(/^export \{ ([^}]+) \} from/gm)].flatMap(m => (m[1] ?? '').split(',').map(n => n.trim())),
      ...(/^export default /m.test(deployable) ? ['default'] : []),
    ].sort()
    expect(names).toContain('ReadGateway')
    const reexported = /^export \{ ([^}]+) \} from '\.\.\/\.\.\/index\/index'$/m.exec(entry)?.[1]?.split(',').map(n => n.trim()).sort()
    expect(reexported).toEqual(names)
    expect(entry).not.toContain('export *')
    expect(entry).toContain("export { EvalWriteGateway } from '../eval-write'")
  })
  it('the test config builds from that main module, and the deployable config from its own', () => {
    expect(src('../../wrangler.hub.test.jsonc')).toMatch(/\n\t"main": "hub\/testing\/entry\/index\.ts",\n/)
    expect(src('../../wrangler.hub.jsonc')).toMatch(/\n\t"main": "hub\/index\/index\.ts",\n/)
  })
})
