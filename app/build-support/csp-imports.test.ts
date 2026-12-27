// The demo client must never load a module that builds a zod schema. Zod 4 probes `new Function("")` when it builds its
// first object schema unless jitless is set, and the site's CSP has no 'unsafe-eval', so every page would report
// "script-src blocked eval". Only the product's HTTP client (src/agent/http/) and the contract suite (src/agent/contract/)
// may load zod: the product entry sets jitless before them (shared/contract/jitless.ts). Setting jitless in the demo
// entry instead would put zod in the demo's first load.
//
// The walk starts at every client file outside those two folders and the product entry, and follows every value import
// (static, re-export or dynamic `import()`) through any folder, those two included: a demo file that imports
// `agent/http/x` loads whatever x loads at once. Only a dynamic `import()` made inside them is not followed, since that is
// how the HTTP client loads its schemas later, in the product alone. It fails when the walk reaches a module that
// value-imports `zod`. A type-only import loads nothing and is skipped.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { parseAst } from 'rolldown/parseAst'
import { describe, expect, it } from 'vitest'

const APP = resolve(import.meta.dirname, '..')
const SRC = join(APP, 'src')
/** Where zod may load, lazily: only ever behind the product entry, after jitless.ts. The walk starts outside them. */
const ZOD_ALLOWED = ['src/agent/http/', 'src/agent/contract/']
/** The product's client entry: it sets jitless, then loads the HTTP client. The demo build never reaches it (`@client`). */
const PRODUCT_ENTRY = 'src/agent/client.product.ts'
/** The specifiers that build zod schemas. `zod/v4/core` is jitless.ts's `config` alone and builds none. */
const ZOD = new Set(['zod', 'zod/v4', 'zod/mini', 'zod/v4/mini'])
/**
 * The client's aliases, read from tsconfig.app.json's `paths` (the demo's `@client`): a client file can't use an alias
 * missing there without failing `tsc -b`, so this list is the whole set. `@/*` becomes the prefix `@/` and its target `src/`.
 */
const ALIASES: [string, string][] = Object.entries(
  // Its comments are whole lines (`/* Linting */`); a `/*` inside a path string is not one.
  (JSON.parse(readFileSync(join(APP, 'tsconfig.app.json'), 'utf8').replace(/^\s*\/\*.*\*\/\s*$/gm, '')) as { compilerOptions: { paths: Record<string, string[]> } }).compilerOptions.paths,
).map(([alias, [target]]) => {
  if (target === undefined || alias.endsWith('*') !== target.endsWith('*')) throw new Error(`tsconfig.app.json: can't read the alias ${alias}`)
  return [alias.replace(/\*$/, ''), target.replace(/^\.\//, '').replace(/\*$/, '')]
})
/** The packages app/package.json names: any other bare specifier is an alias this test doesn't know, and fails it. */
const pkgJson = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
const PACKAGES = new Set([...Object.keys(pkgJson.dependencies ?? {}), ...Object.keys(pkgJson.devDependencies ?? {})])
const packageOf = (spec: string): string => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')

const rel = (file: string): string => relative(APP, file).split('\\').join('/')
const allowed = (file: string): boolean => ZOD_ALLOWED.some(dir => rel(file).startsWith(dir))
const isStart = (file: string): boolean => !allowed(file) && rel(file) !== PRODUCT_ENTRY
/** A test or a helper of theirs: neither is in a build, unless a client file imports it, and the walk follows that. */
const isTest = (file: string): boolean => /\.test\.tsx?$/.test(file) || /(^|\/)testing\//.test(rel(file))

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const path = join(dir, d.name)
    if (d.isDirectory()) return walk(path)
    return /\.tsx?$/.test(d.name) && !/\.d\.ts$/.test(d.name) && !isTest(path) ? [path] : []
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
  if (base === null) {
    if (!PACKAGES.has(packageOf(spec))) throw new Error(`${rel(from)}: ${spec} is neither a path, an alias in tsconfig.app.json nor a package in package.json`)
    return null
  }
  const hit = CANDIDATES(base).find(isFile)
  if (!hit) throw new Error(`${rel(from)}: can't resolve ${spec}`)
  return hit
}

/** What a file loads: modules and packages, each with whether only a dynamic import() loads it. */
type Imports = { files: { file: string; lazy: boolean }[]; packages: { name: string; lazy: boolean }[] }
const importsCache = new Map<string, Imports>()

/** What loading `file` loads: every specifier it value-imports. */
function importsOf(file: string): Imports {
  const cached = importsCache.get(file)
  if (cached) return cached
  // A JSON, CSS or picture file loads no module.
  if (!/\.(tsx?|m?js)$/.test(file)) return { files: [], packages: [] }
  const ast = parseAst(readFileSync(file, 'utf8'), { lang: file.endsWith('.tsx') ? 'tsx' : /\.m?js$/.test(file) ? 'js' : 'ts' }, file) as unknown as { body: Node[] }
  const specs: { spec: string; lazy: boolean }[] = []
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      // `import type {...}` loads nothing. With verbatimModuleSyntax, `import { type A }` stays as `import {}`, so it loads.
      if (node.importKind !== 'type' && node.source) specs.push({ spec: node.source.value, lazy: false })
    } else if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source && node.exportKind !== 'type') {
      specs.push({ spec: node.source.value, lazy: false })
    }
  }
  // A dynamic import() anywhere loads its module too, only later.
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(visit); return }
    if (typeof n !== 'object' || n === null) return
    const node = n as Node
    if (node.type === 'ImportExpression') {
      if (node.source?.type !== 'Literal' || typeof node.source.value !== 'string') throw new Error(`${rel(file)}: an import() of a computed name can't be followed`)
      specs.push({ spec: node.source.value, lazy: true })
    }
    for (const v of Object.values(node)) if (typeof v === 'object') visit(v)
  }
  visit(ast.body)
  const out: Imports = { files: [], packages: [] }
  for (const { spec, lazy } of specs) {
    const target = resolveSpecifier(file, spec)
    if (target === null) out.packages.push({ name: spec, lazy })
    else out.files.push({ file: target, lazy })
  }
  importsCache.set(file, out)
  return out
}
type Node = { type: string; importKind?: string; exportKind?: string; source?: { type?: string; value: string } | null }

/**
 * The import chain from `file` to a module that value-imports zod, or null. Every import is followed, except a dynamic
 * import() made inside an allowed folder (the HTTP client's lazy schemas).
 */
function zodChain(file: string, seen = new Set<string>()): string[] | null {
  if (seen.has(file)) return null
  seen.add(file)
  const { files, packages } = importsOf(file)
  const follows = (lazy: boolean): boolean => !lazy || !allowed(file)
  const pkg = packages.find(p => ZOD.has(p.name) && follows(p.lazy))
  if (pkg) return [rel(file), pkg.name]
  for (const next of files) {
    if (!follows(next.lazy)) continue
    const chain = zodChain(next.file, seen)
    if (chain) return [rel(file), ...chain]
  }
  return null
}

describe('no zod in the demo client', () => {
  it('no client file outside the product HTTP client and the contract suite loads a module that builds zod', () => {
    const clients = walk(SRC).filter(isStart)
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

  it('judges the real modules: a contract file and the HTTP schemas build zod; the zod-free limits, the connect page and the lazy transport do not', () => {
    expect(zodChain(join(APP, 'shared/contract/connections.ts'))).toEqual(['shared/contract/connections.ts', 'zod'])
    expect(zodChain(join(APP, 'shared/contract/connection-limits.ts'))).toBeNull()
    expect(zodChain(join(SRC, 'screens/tools/connect/words.ts'))).toBeNull()
    expect(zodChain(join(SRC, 'screens/tools/connect/flow.ts'))).toBeNull()
    // The HTTP client's transport loads its schemas only with import(), so a demo file may import it (the files and live
    // modules do); its schemas themselves build zod at once.
    expect(zodChain(join(SRC, 'agent/http/transport.ts'))).toBeNull()
    expect(zodChain(join(SRC, 'agent/http/schemas.ts'))?.at(-1)).toBe('zod')
  })

  it('a client file that statically imports the HTTP client\'s schemas fails: the walk goes into the allowed folder', () => {
    // As a file in src/lib/ importing `../agent/http/schemas` would; written outside src/ so no other test sees it.
    const dir = mkdtempSync(join(tmpdir(), 'csp-imports-'))
    const probe = join(dir, 'probe.ts')
    const schemas = join(SRC, 'agent/http/schemas.ts')
    try {
      writeFileSync(probe, `import { TodaySummaryReadSchema } from '${relative(dir, schemas).split('\\').join('/')}'\nexport const probe = TodaySummaryReadSchema\n`)
      expect(isStart(probe)).toBe(true)
      expect(zodChain(probe)?.slice(1, 2)).toEqual(['src/agent/http/schemas.ts'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads every alias tsconfig.app.json gives the client, and refuses a bare name that is neither an alias nor a package', () => {
    expect(ALIASES).toEqual(expect.arrayContaining([['@/', 'src/'], ['@sample/', 'src/agent/sample-data/'], ['@client', 'src/agent/client.demo.ts']]))
    expect(() => resolveSpecifier(join(SRC, 'main.tsx'), '@unknown/thing')).toThrow(/neither a path, an alias/)
    expect(resolveSpecifier(join(SRC, 'main.tsx'), 'react')).toBeNull()
  })
})
