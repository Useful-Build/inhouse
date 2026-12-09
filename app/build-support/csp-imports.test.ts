// The demo client must never load a module that builds a zod schema. Zod 4 probes `new Function("")` when it builds its
// first object schema unless jitless is set, and the site's CSP has no 'unsafe-eval', so every page would report
// "script-src blocked eval". Only the product's HTTP client (src/agent/http/) and the contract suite (src/agent/contract/)
// may load zod: the product entry sets jitless before them (shared/contract/jitless.ts). Setting jitless in the demo
// entry instead would put zod in the demo's first load.
//
// This follows every value import (static, re-export or dynamic `import()`) from each client file, through any folder,
// and fails when one reaches a module that value-imports `zod`. A type-only import loads nothing and is skipped.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { parseAst } from 'rolldown/parseAst'
import { describe, expect, it } from 'vitest'

const APP = resolve(import.meta.dirname, '..')
const SRC = join(APP, 'src')
/** Where zod may load: only ever behind the product entry, after jitless.ts. */
const ZOD_ALLOWED = ['src/agent/http/', 'src/agent/contract/']
/** The specifiers that build zod schemas. `zod/v4/core` is jitless.ts's `config` alone and builds none. */
const ZOD = new Set(['zod', 'zod/v4', 'zod/mini', 'zod/v4/mini'])
/** The client's own aliases, as vite.config.ts and tsconfig.app.json map them (the demo's `@client`). */
const ALIASES: [string, string][] = [['@/', 'src/'], ['@sample/', 'src/agent/sample-data/'], ['@client', 'src/agent/client.demo.ts']]

const rel = (file: string): string => relative(APP, file).split('\\').join('/')
const allowed = (file: string): boolean => ZOD_ALLOWED.some(dir => rel(file).startsWith(dir))
const isTest = (file: string): boolean => /\.test\.tsx?$/.test(file)

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const path = join(dir, d.name)
    if (d.isDirectory()) return walk(path)
    return /\.tsx?$/.test(d.name) && !/\.d\.ts$/.test(d.name) && !isTest(d.name) ? [path] : []
  })
}

const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile()
const CANDIDATES = (base: string): string[] => [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx'), base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')]

/** The file a specifier names, or null for a package (whose name, not path, is what counts). */
function resolveSpecifier(from: string, spec: string): string | null {
  spec = spec.replace(/\?.*$/, '') // `?raw`, `?url`: the file itself, as text or an address
  let base: string | null = null
  if (spec.startsWith('.')) base = resolve(dirname(from), spec)
  for (const [alias, target] of ALIASES) if (base === null && (spec === alias || spec.startsWith(alias))) base = join(APP, target + spec.slice(alias.length))
  if (base === null) return null
  const hit = CANDIDATES(base).find(isFile)
  if (!hit) throw new Error(`${rel(from)}: can't resolve ${spec}`)
  return hit
}

type Imports = { files: string[]; packages: string[] }
const importsCache = new Map<string, Imports>()

/** What loading `file` loads: every specifier it value-imports. */
function importsOf(file: string): Imports {
  const cached = importsCache.get(file)
  if (cached) return cached
  // A JSON, CSS or picture file loads no module.
  if (!/\.(tsx?|m?js)$/.test(file)) return { files: [], packages: [] }
  const ast = parseAst(readFileSync(file, 'utf8'), { lang: file.endsWith('.tsx') ? 'tsx' : /\.m?js$/.test(file) ? 'js' : 'ts' }, file) as unknown as { body: Node[] }
  const specs: string[] = []
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      // `import type {...}` loads nothing. With verbatimModuleSyntax, `import { type A }` stays as `import {}`, so it loads.
      if (node.importKind !== 'type' && node.source) specs.push(node.source.value)
    } else if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source && node.exportKind !== 'type') {
      specs.push(node.source.value)
    }
  }
  // A dynamic import() anywhere loads its module too, only later.
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(visit); return }
    if (typeof n !== 'object' || n === null) return
    const node = n as Node
    if (node.type === 'ImportExpression') {
      if (node.source?.type !== 'Literal' || typeof node.source.value !== 'string') throw new Error(`${rel(file)}: an import() of a computed name can't be followed`)
      specs.push(node.source.value)
    }
    for (const v of Object.values(node)) if (typeof v === 'object') visit(v)
  }
  visit(ast.body)
  const out: Imports = { files: [], packages: [] }
  for (const spec of specs) {
    const target = resolveSpecifier(file, spec)
    if (target === null) out.packages.push(spec)
    else out.files.push(target)
  }
  importsCache.set(file, out)
  return out
}
type Node = { type: string; importKind?: string; exportKind?: string; source?: { type?: string; value: string } | null }

/** The import chain from `file` to a module that value-imports zod, never passing through an allowed folder; or null. */
function zodChain(file: string, seen = new Set<string>()): string[] | null {
  if (seen.has(file) || allowed(file)) return null
  seen.add(file)
  const { files, packages } = importsOf(file)
  const pkg = packages.find(p => ZOD.has(p))
  if (pkg) return [rel(file), pkg]
  for (const next of files) {
    const chain = zodChain(next, seen)
    if (chain) return [rel(file), ...chain]
  }
  return null
}

describe('no zod in the demo client', () => {
  it('no client file outside the product HTTP client and the contract suite loads a module that builds zod', () => {
    const clients = walk(SRC).filter(f => !allowed(f))
    expect(clients.length).toBeGreaterThan(100)
    const found = clients.flatMap(f => { const chain = zodChain(f); return chain ? [chain.join(' -> ')] : [] })
    expect(found, 'move the value into a module with no zod (as shared/contract/connection-limits.ts), or import it as a type').toEqual([])
  })

  it('the check follows a re-export, a dynamic import() and an inline type import, and skips a type-only import', () => {
    const dir = mkdtempSync(join(tmpdir(), 'csp-imports-'))
    const files: Record<string, string> = {
      'schemas.ts': "import { z } from 'zod'\nexport const S = z.object({})\nexport type T = { a: 1 }",
      're-export.ts': "export { S } from './schemas'",
      'dynamic.ts': "export const later = () => import('./schemas.ts')",
      'inline-type.ts': "import { type T } from './schemas'\nexport const t: T | null = null",
      'type-only.ts': "import type { T } from './schemas'\nexport type { T } from './schemas'\nexport const t: T | null = null",
      'core.ts': "import { config } from 'zod/v4/core'\nconfig({ jitless: true })",
    }
    try {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
      const chain = (name: string) => zodChain(join(dir, name))?.map(p => p.split('/').pop())
      expect(chain('re-export.ts')).toEqual(['re-export.ts', 'schemas.ts', 'zod'])
      expect(chain('dynamic.ts')).toEqual(['dynamic.ts', 'schemas.ts', 'zod'])
      expect(chain('inline-type.ts')).toEqual(['inline-type.ts', 'schemas.ts', 'zod'])
      expect(chain('type-only.ts')).toBeUndefined()
      expect(chain('core.ts')).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('judges the real modules: a contract file builds zod, its zod-free limits and the connect page do not, the HTTP client is allowed', () => {
    expect(zodChain(join(APP, 'shared/contract/connections.ts'))).toEqual(['shared/contract/connections.ts', 'zod'])
    expect(zodChain(join(APP, 'shared/contract/connection-limits.ts'))).toBeNull()
    expect(zodChain(join(SRC, 'screens/tools/connect/words.ts'))).toBeNull()
    expect(zodChain(join(SRC, 'screens/tools/connect/flow.ts'))).toBeNull()
    expect(zodChain(join(SRC, 'agent/http/schemas.ts'))).toBeNull()
  })
})
