// What a connection's record keeps of an icon, over arbitrary bytes (and bytes that start like each image type, so the
// sniffer's every branch is drawn): the stored type is always one of the five the record allows and the bytes prove, or
// nothing is stored. Ways it could go wrong, written first: a type taken from a prefix too short to prove it (an ICO
// header with no directory entry), a type the schema doesn't allow, a record write that fails its own check.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import * as G from './gateway'
import { objectOps } from './hooks'
import { resetIconLeases } from './icon'
import { ICON_LIMITS, ICON_TYPES, sniffIcon } from './icon-fetch'
import { checkRecord, type ConnectionRecord } from './record'
import { binding, ConnWorld, firstAdmin, server } from './testing/kit'

const PREFIXES = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0xff, 0xd8, 0xff], [...'GIF89a'].map(c => c.charCodeAt(0)), [...'GIF87a'].map(c => c.charCodeAt(0)),
  [...'RIFF'].map(c => c.charCodeAt(0)), [0, 0, 1, 0], [0, 0, 1, 0, 1, 0], [...'<svg'].map(c => c.charCodeAt(0)), [],
]
const bytes = fc.tuple(fc.constantFrom(...PREFIXES), fc.uint8Array({ maxLength: 64 }), fc.option(fc.constant(true), { nil: undefined }))
  .map(([p, rest, webp]) => {
    const b = new Uint8Array([...p, ...rest])
    // Half the RIFF draws carry the WEBP mark where it belongs.
    if (webp && b.length >= 12 && p[0] === 0x52) b.set([0x57, 0x45, 0x42, 0x50], 8)
    return b
  })

const ID = 'mcp:toolx'

describe('an icon kept on the record', () => {
  test.prop([bytes])('is one of the five types its bytes prove, or nothing is stored', async b => {
    resetIconLeases()
    const w = new ConnWorld(async () => new Response(null, { status: 404 }))
    w.ops = { ...objectOps }
    expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'toolx', binding: binding('https://mcp.tool.example.com/mcp') })).ok).toBe(true)
    await w.core(ID).connectionOp(ID, 'iconClaim', {}, firstAdmin.memberId)
    const found = btoa(String.fromCharCode(...b))
    const saved = await w.core(ID).connectionOp(ID, 'iconSave', { mcp: 'https://mcp.tool.example.com/mcp', found }, firstAdmin.memberId)
    const r = w.raw(ID) as ConnectionRecord
    const proved = b.length <= ICON_LIMITS.maxBytes ? sniffIcon(b) : null
    if (proved === null) {
      expect(saved.ok).toBe(false)
      expect(r.icon).toBeUndefined()
      return
    }
    expect(saved.ok).toBe(true)
    expect(ICON_TYPES).toContain(r.icon?.kind === 'icon' ? r.icon.type : null)
    expect(r.icon).toMatchObject({ kind: 'icon', type: proved, data: found })
    expect(checkRecord(r)).toEqual({ ok: true })
  })
})
