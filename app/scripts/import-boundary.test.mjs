// The P5 import boundary (p5-orchestrator.md section 2, approved as an orchestrator line in #251): app/server/egress/**
// may not import app/server/api/connect.ts, app/server/api/tools.ts, app/server/notify-slack/** or the hub's
// ConnectGateway or DeliveryGateway types. The rule is oxlint's `no-restricted-imports` in .oxlintrc.json, scoped to
// that folder by an override. This test runs the real config over a scratch tree laid out like app/: each forbidden
// import is reported, an allowed one (ReadGateway) isn't, and the same imports outside server/egress/ aren't.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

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
      // P5 W4 (B2, 2026-11-21): the notifications tool's handler and its delivery types are off limits too.
      'server/egress/f.ts': "import { notificationSend } from '../mcp/tools/notifications/send.ts'\nexport const f = notificationSend\n",
      'server/egress/g.ts': "import { handlers } from '../mcp/tools/notifications/index.ts'\nexport const g = handlers\n",
      'server/egress/h.ts': "import type { PostNoticeRequest } from '../../hub/index/contract.ts'\nexport const h: PostNoticeRequest | null = null\n",
      // Review round 1: deliveryOf from deps.ts, and the folder itself (its index).
      'server/egress/i.ts': "import { deliveryOf } from '../mcp/tools/notifications/deps.ts'\nexport const i = deliveryOf\n",
      'server/egress/j.ts': "import { handlers } from '../mcp/tools/notifications'\nexport const j = handlers\n",
    })
    expect(r.status).toBe(1)
    const hits = lines(r.out)
    for (const file of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts', 'h.ts', 'i.ts', 'j.ts']) expect(hits.some(l => l.includes(`/${file}:`)), file).toBe(true)
  })

  test("the egress may use the hub's ReadGateway types, and other folders aren't bound by the rule", () => {
    const r = lint({
      'server/egress/fine.ts': "import type { ReadGateway } from '../../hub/index/contract.ts'\nexport const f: ReadGateway | null = null\n",
      // P5 W4: the one allowed import from the notifications tool, its opaque deps factory.
      'server/egress/deps-ok.ts': "import { notifyDeps } from '../mcp/tools/notifications/deps.ts'\nexport const n = notifyDeps\n",
      'server/api/other.ts': "import { startConnect } from './connect.ts'\nimport type { ConnectGateway } from '../../hub/index/contract.ts'\nexport const o: [unknown, ConnectGateway | null] = [startConnect, null]\n",
    })
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })
})

// Stage 1 M2-B (N11, N13): the egress may never import the outbox's dispatcher, the only holder of the hub's write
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

// Stage 1 M7 (N74, N82): core code reaches a pack only through a registry file, and a pack never imports a registry.
// A pack is app/{shared,server,hub}/packs/<id>/; a registry is a file directly in app/{shared,server,hub}/packs/. The
// rule is stated per file by `no-restricted-imports` overrides; tests and testing/ folders are neither core nor pack.
// The cases run over a scratch tree for each of the four roots (`src` has no packs folder of its own: its core files
// are checked against the other roots' packs).
const ROOTS = ['server', 'hub', 'shared', 'src']
const PACK_ROOTS = ['server', 'hub', 'shared']
const ALL = ROOTS
/** Whether `file` (a path under the scratch app/) has a restricted-import hit. */
const hitsIn = (r, file) => lines(r.out).some(l => l.startsWith(`${file}:`))
const imp = (spec, name = 'x') => `import { ${name} } from '${spec}'\nexport const v = ${name}\n`

describe('the M7 pack import rule: forbidden', () => {
  test.each(ROOTS)('a core file in %s importing a file inside a pack is an error', root => {
    const files = {
      [`${root}/core.ts`]: imp('./packs/p/a.ts'),
      [`${root}/core-noext.ts`]: imp('./packs/p/a'),
      [`${root}/deep/er/core.ts`]: imp('../../packs/p/sub/a.ts'),
      [`${root}/typed.ts`]: "import type { T } from './packs/p/a.ts'\nexport type U = T\n",
      [`${root}/reexport.ts`]: "export { x } from './packs/p/a.ts'\n",
    }
    // Every root's core may not reach into another root's packs either (the scratch tree is checked as one app/).
    for (const other of PACK_ROOTS) if (other !== root) files[`${root}/cross-${other}.ts`] = imp(`../${other}/packs/p/a.ts`)
    const r = lint(files, ALL)
    expect(r.status).toBe(1)
    for (const f of Object.keys(files)) expect(hitsIn(r, f), f).toBe(true)
  })

  test.each(PACK_ROOTS)('a pack file in %s importing a registry is an error, at every depth', root => {
    const files = {
      [`${root}/packs/p/a.ts`]: imp('../installed.ts'),
      [`${root}/packs/p/sub/b.ts`]: imp('../../installed'),
      [`${root}/packs/p/sub/deep/c.ts`]: imp('../../../installed.ts'),
      [`${root}/packs/p/d.ts`]: imp('../operations'),
      [`${root}/packs/p/sub/e.ts`]: imp('../../writes'),
      [`${root}/packs/p/f.ts`]: imp('../do-exports.ts'),
      [`${root}/packs/p/g.ts`]: imp('../../../shared/packs/installed.ts'),
      [`${root}/packs/p/h.ts`]: imp('../../../hub/packs/writes.ts'),
      [`${root}/packs/p/i.ts`]: imp('../../../server/packs/stores.ts'),
    }
    const r = lint(files, ALL)
    expect(r.status).toBe(1)
    for (const f of Object.keys(files)) expect(hitsIn(r, f), f).toBe(true)
  })
})

describe('the M7 pack import rule: allowed', () => {
  test.each(PACK_ROOTS)('in %s: core imports a registry, a registry imports a pack file, a pack imports itself and core', root => {
    const r = lint({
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
    }, ALL)
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })

  test('a pack imports its data half, in another root, and the types file', () => {
    const r = lint({
      'server/packs/p/a.ts': imp('../../../shared/packs/p/pack.ts'),
      'hub/packs/p/a.ts': imp('../../../shared/packs/p/pack.ts'),
      'server/packs/p/b.ts': imp('../../../shared/packs/types.ts'),
      'src/core.ts': imp('../shared/packs/installed.ts'),
    }, ALL)
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })

  test.each(ROOTS)('in %s: a *.test.ts or testing/ file imports anything', root => {
    const r = lint({
      [`${root}/core.test.ts`]: imp('./packs/p/a.ts'),
      [`${root}/core.test.tsx`]: imp('./packs/p/a.ts'),
      [`${root}/testing/kit.ts`]: imp('../packs/p/a.ts'),
      [`${root}/deep/testing/kit.ts`]: imp('../../packs/p/a.ts'),
      [`${root}/packs/p/a.test.ts`]: imp('../installed.ts'),
      [`${root}/packs/p/testing/kit.ts`]: imp('../../installed.ts'),
      [`${root}/packs/p/sub/testing/kit.ts`]: imp('../../../installed.ts'),
    }, ALL)
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })

  test('the egress rules still hold, and the pack rule reaches the egress folder too', () => {
    const r = lint({
      'server/egress/a.ts': imp('../outbox/dispatch.ts'),
      'server/egress/b.ts': imp('../packs/p/a.ts'),
      'server/egress/fine.ts': imp('../packs/installed.ts'),
      'server/egress/fine.test.ts': imp('../outbox/store.ts'),
    }, ALL)
    expect(r.status).toBe(1)
    expect(hitsIn(r, 'server/egress/a.ts')).toBe(true)
    expect(hitsIn(r, 'server/egress/b.ts')).toBe(true)
    expect(hitsIn(r, 'server/egress/fine.ts')).toBe(false)
    expect(hitsIn(r, 'server/egress/fine.test.ts')).toBe(false)
  })

  test('files outside the four roots are not bound by it', () => {
    const r = lint({ 'test/a.ts': imp('../server/packs/p/a.ts'), 'evals/b.ts': imp('../server/packs/p/a.ts') }, ['test', 'evals'])
    expect(lines(r.out)).toEqual([])
    expect(r.status).toBe(0)
  })
})
