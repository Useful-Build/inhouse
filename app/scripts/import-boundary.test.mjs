// The egress import boundary: app/server/egress/**
// may not import app/server/api/connect.ts, app/server/api/tools.ts, app/server/notify-slack/** or the hub's
// ConnectGateway or DeliveryGateway types. The rule is oxlint's `no-restricted-imports` in .oxlintrc.json, scoped to
// that folder by an override. This test runs the real config over a scratch tree laid out like app/: each forbidden
// import is reported, an allowed one (ReadGateway) isn't, and the same imports outside server/egress/ aren't.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, test } from 'vitest'

const app = fileURLToPath(new URL('..', import.meta.url))
const oxlint = join(app, 'node_modules', '.bin', 'oxlint')

/** Lays out `files` (relative paths under a scratch app/) beside a copy of the real config; returns oxlint's output for `roots`. */
function lint(files, roots = ['server']) {
  const root = mkdtempSync(join(tmpdir(), 'import-boundary-'))
  const config = JSON.parse(readFileSync(join(app, '.oxlintrc.json'), 'utf8'))
  delete config.$schema
  writeFileSync(join(root, '.oxlintrc.json'), JSON.stringify(config))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const r = spawnSync(oxlint, ['-c', '.oxlintrc.json', '--format', 'unix', ...roots], { cwd: root, encoding: 'utf8' })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}

const lines = out => out.split('\n').filter(l => l.includes('no-restricted-imports'))

describe('the P5 import boundary', () => {
  test('each forbidden import from server/egress/ is an error', () => {
    const r = lint({
      'server/egress/a.ts': "import { startConnect } from '../api/connect.ts'\nexport const a = startConnect\n",
      'server/egress/b.ts': "import { listTools } from '../api/tools.ts'\nexport const b = listTools\n",
      'server/egress/c.ts': "import { postToSlack } from '../notify-slack/post.ts'\nexport const c = postToSlack\n",
      'server/egress/d.ts': "import type { ConnectGateway } from '../../hub/index/contract.ts'\nexport const d: ConnectGateway | null = null\n",
      'server/egress/deep/e.ts': "import type { DeliveryGateway } from '../../../hub/index/contract.ts'\nexport const e: DeliveryGateway | null = null\n",
      // The notifications tool's handler and its delivery types are off limits too.
      'server/egress/f.ts': "import { notificationSend } from '../mcp/tools/notifications/send.ts'\nexport const f = notificationSend\n",
      'server/egress/g.ts': "import { handlers } from '../mcp/tools/notifications/index.ts'\nexport const g = handlers\n",
      'server/egress/h.ts': "import type { PostNoticeRequest } from '../../hub/index/contract.ts'\nexport const h: PostNoticeRequest | null = null\n",
      // deliveryOf from deps.ts, and the folder itself (its index).
      'server/egress/i.ts': "import { deliveryOf } from '../mcp/tools/notifications/deps.ts'\nexport const i = deliveryOf\n",
      'server/egress/j.ts': "import { handlers } from '../mcp/tools/notifications'\nexport const j = handlers\n",
      // The pack rule's negations can't live in this override (oxlint treats a negated match as allowed for the whole
      // rule), so a folder named packs under another core folder must still trip the existing rules and the pack rule.
      'server/egress/k.ts': "import { post } from '../notify-slack/packs/post.ts'\nexport const k = post\n",
      'server/egress/k2.ts': "import { post } from '../notify-slack/packs/installed'\nexport const k2 = post\n",
    })
    expect(r.status).toBe(1)
    const hits = lines(r.out)
    for (const file of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts', 'h.ts', 'i.ts', 'j.ts', 'k.ts', 'k2.ts']) expect(hits.some(l => l.includes(`/${file}:`)), file).toBe(true)
  })

  test("the egress may use the hub's ReadGateway types, and other folders aren't bound by the rule", () => {
    const r = lint({
      'server/egress/fine.ts': "import type { ReadGateway } from '../../hub/index/contract.ts'\nexport const f: ReadGateway | null = null\n",
      // The one allowed import from the notifications tool, its opaque deps factory.
      'server/egress/deps-ok.ts': "import { notifyDeps } from '../mcp/tools/notifications/deps.ts'\nexport const n = notifyDeps\n",
      'server/api/other.ts': "import { startConnect } from './connect.ts'\nimport type { ConnectGateway } from '../../hub/index/contract.ts'\nexport const o: [unknown, ConnectGateway | null] = [startConnect, null]\n",
    })
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })
})

// The egress may never import the outbox's dispatcher, the only holder of the hub's write
// binding, nor the write entrypoint's types. Its request path (outbox/store.ts) stays open to it (M2-D wires it).
describe('the outbox dispatcher boundary', () => {
  test('the egress importing the dispatcher or the write types is an error', () => {
    const r = lint({
      'server/egress/k.ts': "import { sendAction } from '../outbox/dispatch.ts'\nexport const k = sendAction\n",
      'server/egress/deep/l.ts': "import { outboxSend } from '../../outbox/dispatch'\nexport const l = outboxSend\n",
      'server/egress/m.ts': "import type { WriteGateway } from '../../hub/index/contract.ts'\nexport const m: WriteGateway | null = null\n",
    })
    expect(r.status).toBe(1)
    const hits = lines(r.out)
    for (const file of ['k.ts', 'l.ts', 'm.ts']) expect(hits.some(l => l.includes(`/${file}:`)), file).toBe(true)
  })

  test("the egress may use the outbox's request path, and BrandAgent's tasks may import the dispatcher", () => {
    const r = lint({
      'server/egress/fine-outbox.ts': "import { openOutbox } from '../outbox/store.ts'\nexport const o = openOutbox\n",
      'server/do/brand-agent/tasks/x.ts': "import { outboxSend } from '../../../outbox/dispatch.ts'\nexport const x = outboxSend\n",
    })
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })
})

// Core code reaches a pack only through a registry file, and a pack never imports a registry.
// A pack is app/{shared,server,hub}/packs/<id>/; a registry is a file directly in app/{shared,server,hub}/packs/. The
// rule is stated per file by `no-restricted-imports` overrides; tests and testing/ folders are neither core nor pack.
// Core is server, hub, shared, src, worker and runner; only the first three have a packs/ folder. The cases run
// over a scratch tree for each root. A new registry file needs a negation line in the core group of .oxlintrc.json.
const ROOTS = ['server', 'hub', 'shared', 'src', 'worker', 'runner']
const PACK_ROOTS = ['server', 'hub', 'shared']
/** Whether `file` (a path under the scratch app/) has a restricted-import hit. */
const hitsIn = (r, file) => lines(r.out).some(l => l.startsWith(`${file}:`))
const imp = (spec, name = 'x') => `import { ${name} } from '${spec}'\nexport const v = ${name}\n`

describe('the M7 pack import rule: forbidden', () => {
  const coreFiles = root => {
    const files = {
      [`${root}/core.ts`]: imp('./packs/p/a.ts'),
      [`${root}/core-noext.ts`]: imp('./packs/p/a'),
      [`${root}/deep/er/core.ts`]: imp('../../packs/p/sub/a.ts'),
      [`${root}/typed.ts`]: "import type { T } from './packs/p/a.ts'\nexport type U = T\n",
      [`${root}/reexport.ts`]: "export { x } from './packs/p/a.ts'\n",
      // A folder import resolves to the pack's index.ts.
      [`${root}/folder.ts`]: imp('./packs/p'),
      [`${root}/folder-slash.ts`]: imp('./packs/p/'),
      [`${root}/deep/folder.ts`]: imp('../packs/ecommerce-shopify'),
    }
    // Every root's core may not reach into another root's packs either (the scratch tree is checked as one app/).
    for (const other of PACK_ROOTS) if (other !== root) files[`${root}/cross-${other}.ts`] = imp(`../${other}/packs/p/a.ts`)
    return files
  }
  const packFiles = root => ({
    [`${root}/packs/p/a.ts`]: imp('../installed.ts'),
    [`${root}/packs/p/sub/b.ts`]: imp('../../installed'),
    [`${root}/packs/p/sub/deep/c.ts`]: imp('../../../installed.ts'),
    [`${root}/packs/p/d.ts`]: imp('../operations'),
    [`${root}/packs/p/sub/e.ts`]: imp('../../writes'),
    [`${root}/packs/p/f.ts`]: imp('../do-exports.ts'),
    [`${root}/packs/p/g.ts`]: imp('../../../shared/packs/installed.ts'),
    [`${root}/packs/p/h.ts`]: imp('../../../hub/packs/writes.ts'),
    [`${root}/packs/p/i.ts`]: imp('../../../server/packs/stores.ts'),
    // Any file directly in packs/ is a registry, listed by name or not, in any spelling.
    [`${root}/packs/p/j.ts`]: imp('../notices.ts'),
    [`${root}/packs/p/k.ts`]: imp('./../installed.ts'),
    [`${root}/packs/p/l.ts`]: imp('../installed.js'),
    [`${root}/packs/p/m.mts`]: imp('../installed.ts'),
    [`${root}/packs/p/a/b/c/d.ts`]: imp('../../../../installed.ts'),
    [`${root}/packs/p/a/b/c/e/f/g.ts`]: imp('../../../../../../installed.ts'),
    [`${root}/packs/p/n.ts`]: imp('../installed.ts?raw'),
  })
  let core, pack
  beforeAll(() => {
    core = lint(Object.assign({}, ...ROOTS.map(coreFiles)), ROOTS)
    pack = lint(Object.assign({}, ...PACK_ROOTS.map(packFiles)), ROOTS)
  })

  test.each(ROOTS)('a core file in %s importing a file inside a pack is an error', root => {
    expect(core.status).toBe(1)
    for (const f of Object.keys(coreFiles(root))) expect(hitsIn(core, f), f).toBe(true)
  })

  test.each(PACK_ROOTS)('a pack file in %s importing a registry is an error, at every depth', root => {
    expect(pack.status).toBe(1)
    for (const f of Object.keys(packFiles(root))) expect(hitsIn(pack, f), f).toBe(true)
  })
})

describe('the M7 pack import rule: look-alike folders', () => {
  test('a folder named packs outside the three pack roots is core, not a pack or a registry', () => {
    const files = {
      'src/packs/bridge.ts': imp('../../server/packs/p/a.ts'),
      'server/outbox/packs/bridge.ts': imp('../../../server/packs/p/a.ts'),
      'server/outbox/packs/fake/bridge.ts': imp('../../../packs/real/a.ts'),
      'hub/x/packs/y/bridge.ts': imp('../../../packs/real/a.ts'),
    }
    const r = lint(files, ROOTS)
    expect(r.status).toBe(1)
    for (const f of Object.keys(files)) expect(hitsIn(r, f), f).toBe(true)
  })
})

describe('the M7 pack import rule: allowed', () => {
  const allowedFiles = root => ({
    [`${root}/core.ts`]: imp('./packs/installed.ts'),
    [`${root}/deep/core.ts`]: imp('../packs/installed'),
    [`${root}/core-types.ts`]: imp('./packs/types.ts'),
    [`${root}/packs/installed.ts`]: imp('./p/a.ts'),
    [`${root}/packs/operations.ts`]: imp('./p/operations/a.ts'),
    [`${root}/packs/writes.ts`]: imp('./p/write/core.ts'),
    [`${root}/packs/p/a.ts`]: imp('./b.ts'),
    [`${root}/packs/p/b.ts`]: imp('../../core.ts'),
    [`${root}/packs/p/sub/c.ts`]: imp('../a.ts'),
    // A pack folder named like a registry (operations/) is the pack's own: ../ from inside it is not the registry.
    [`${root}/packs/p/operations/d.ts`]: imp('../a.ts'),
    [`${root}/packs/p/operations/e.ts`]: imp('./d.ts'),
    [`${root}/packs/p/routines/f.ts`]: imp('../operations/d.ts'),
    [`${root}/packs/p/types-user.ts`]: imp('../types.ts'),
  })
  const exemptFiles = root => ({
    [`${root}/core.test.ts`]: imp('./packs/p/a.ts'),
    [`${root}/core.test.tsx`]: imp('./packs/p/a.ts'),
    [`${root}/testing/kit.ts`]: imp('../packs/p/a.ts'),
    [`${root}/deep/testing/kit.ts`]: imp('../../packs/p/a.ts'),
    [`${root}/packs/p/a.test.ts`]: imp('../installed.ts'),
    [`${root}/packs/p/testing/kit.ts`]: imp('../../installed.ts'),
    [`${root}/packs/p/sub/testing/kit.ts`]: imp('../../../installed.ts'),
  })
  let allowed, exempt
  beforeAll(() => {
    allowed = lint(Object.assign({}, ...PACK_ROOTS.map(allowedFiles)), ROOTS)
    exempt = lint(Object.assign({}, ...ROOTS.map(exemptFiles)), ROOTS)
  })

  test.each(PACK_ROOTS)('in %s: core imports a registry, a registry imports a pack file, a pack imports itself and core', () => {
    expect(lines(allowed.out)).toEqual([])
    expect(allowed.status).toBe(0)
  })

  test('a pack imports its data half, in another root, and the types file', () => {
    const r = lint({
      'server/packs/p/a.ts': imp('../../../shared/packs/p/pack.ts'),
      'hub/packs/p/a.ts': imp('../../../shared/packs/p/pack.ts'),
      'server/packs/p/b.ts': imp('../../../shared/packs/types.ts'),
      'src/core.ts': imp('../shared/packs/installed.ts'),
    }, ROOTS)
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })

  test.each(ROOTS)('in %s: a *.test.ts or testing/ file imports anything', () => {
    expect(lines(exempt.out)).toEqual([])
    expect(exempt.status).toBe(0)
  })

  test('the egress rules still hold, and the pack rule reaches the egress folder too', () => {
    const r = lint({
      'server/egress/a.ts': imp('../outbox/dispatch.ts'),
      'server/egress/b.ts': imp('../packs/p/a.ts'),
      'server/egress/fine.ts': imp('../packs/installed.ts'),
      'server/egress/fine.test.ts': imp('../outbox/store.ts'),
      // Stricter than N74 on purpose: a test file under server/egress/ keeps the egress override, which carries the core rule.
      'server/egress/pack.test.ts': imp('../packs/p/a.ts'),
    }, ROOTS)
    expect(r.status).toBe(1)
    expect(hitsIn(r, 'server/egress/a.ts')).toBe(true)
    expect(hitsIn(r, 'server/egress/b.ts')).toBe(true)
    expect(hitsIn(r, 'server/egress/fine.ts')).toBe(false)
    expect(hitsIn(r, 'server/egress/fine.test.ts')).toBe(false)
    expect(hitsIn(r, 'server/egress/pack.test.ts')).toBe(true)
  })

  test('files outside the core roots are not bound by it', () => {
    const r = lint({ 'test/a.ts': imp('../server/packs/p/a.ts'), 'evals/b.ts': imp('../server/packs/p/a.ts') }, ['test', 'evals'])
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })
})

// oxlint's no-restricted-imports matches the import text, so it can't see `import('...').T` type queries, `require()`,
// template-literal specifiers or odd spellings (`.././x`, `..`, `a/../x`), nor a pack folder named `packs` nested in a
// pack. This scan resolves each relative import to a path and applies N74 to the paths: core may not reach into a pack,
// and a pack file may not reach a registry or the packs folder itself (only packs/types). Tests and testing/ are exempt.
function packRuleBreaks(base) {
  const EXEMPT = /\.test\.[^/]+$|(?:^|\/)testing\//
  const PACKS = /^(?:server|hub|shared)\/packs(?:\/([^/]+))?(\/.+)?$/
  const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"`])(\.[^'"`\n]*)\1/g
  const isDir = p => existsSync(p) && statSync(p).isDirectory()
  const files = dir => existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap(e => e.name === 'node_modules' ? [] : e.isDirectory() ? files(join(dir, e.name)) : /\.[cm]?[jt]sx?$/.test(e.name) ? [join(dir, e.name)] : [])
    : []
  const bad = []
  for (const root of ROOTS) {
    for (const f of files(join(base, root))) {
      const rel = relative(base, f)
      if (EXEMPT.test(rel)) continue
      const own = PACKS.exec(rel)
      if (own && !own[2]) continue // a registry: it may import packs
      for (const m of readFileSync(f, 'utf8').matchAll(SPEC)) {
        const target = join(dirname(f), m[2].replace(/[?#].*$/, ''))
        const to = PACKS.exec(relative(base, target))
        if (!to) continue
        const inPack = Boolean(to[2]) || (Boolean(to[1]) && isDir(target))
        if (own ? !inPack && !/^types(?:\.ts)?$/.test(to[1] ?? '') : inPack) bad.push(`${rel}: ${m[2]}`)
      }
    }
  }
  return bad
}

describe('the M7 pack import rule: spellings oxlint cannot see', () => {
  test('no core file reaches into a pack and no pack file reaches a registry, by the path each relative import resolves to', () => {
    expect(packRuleBreaks(app)).toEqual([])
  })

  test('the scan reports each odd spelling and nothing that is allowed', () => {
    const root = mkdtempSync(join(tmpdir(), 'pack-scan-'))
    const put = (path, text) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text) }
    put('server/packs/installed.ts', "import { a } from './p/a.ts'\n")
    put('server/packs/p/a.ts', 'export const a = 1\n')
    put('server/packs/p/sub/b.ts', 'export const b = 1\n')
    put('server/packs/p/packs/a.ts', 'export const n = 1\n')
    const forbidden = {
      'server/core1.ts': "export type T = import('./packs/p').T\n",
      'server/core2.ts': "export type T = import('./packs/p/a.ts').T\n",
      'server/core3.ts': "const m = require('./packs/p/a.ts')\n",
      'server/core4.ts': 'const m = await import(`./packs/p/a.ts`)\n',
      'server/core5.ts': "import { n } from './packs/p/packs/a.ts'\n",
      'server/core6.ts': "import { n } from './packs/p/packs/types'\n",
      'server/core7.ts': "import { b } from './x/../packs/p/sub/b.ts'\n",
      'hub/packs/p/a.ts': "import { r } from '.././installed.ts'\n",
      'hub/packs/p/b.ts': "import { r } from '../p/../installed.ts'\n",
      'hub/packs/p/c.ts': "import { r } from '..//installed.ts'\n",
      'hub/packs/p/d.ts': "export * from '..'\n",
      'hub/packs/p/e.ts': "export type T = import('../installed.ts').T\n",
      'hub/packs/p/s/s/s/s/s/s/f.ts': "import { r } from '../../../../../../../installed.ts'\n",
      'shared/packs/p/g.ts': "import { r } from '../notices'\n",
    }
    const allowed = {
      'server/ok1.ts': "import { r } from './packs/installed'\nimport type { T } from './packs/types.ts'\n",
      'server/ok2.ts': "import { r } from './x/../packs/installed.ts'\n",
      'server/ok3.test.ts': "import { a } from './packs/p/a.ts'\n",
      'hub/packs/p/ok.ts': "import { a } from './sub/b.ts'\nimport type { T } from '../types.ts'\nimport { c } from '../../../server/core1.ts'\n",
      'hub/packs/p/ok-dir/sub/ok.ts': "import { a } from '../../ok.ts'\n",
    }
    for (const [path, text] of Object.entries({ ...forbidden, ...allowed })) put(path, text)
    const bad = packRuleBreaks(root)
    for (const f of Object.keys(forbidden)) expect(bad.some(b => b.startsWith(`${f}:`)), f).toBe(true)
    for (const f of Object.keys(allowed)) expect(bad.some(b => b.startsWith(`${f}:`)), f).toBe(false)
  })
})
