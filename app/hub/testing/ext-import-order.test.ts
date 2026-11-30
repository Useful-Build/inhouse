// The hub test-fakes seam's modules import each other in a ring (index.ts reads the ext ops, ext.ts lists proactive.ts's
// op, proactive.ts reads index.ts's fakes). Whichever of them a bundle or a test reaches first, the ring must load:
// a list built when ext.ts loads would hit proactive.ts's `proactiveOp` before it exists (a ReferenceError). Each case is a
// fresh module graph that enters at a different file (fakes.ts needs workerd; the workers tests load it).
import { describe, expect, it, vi } from 'vitest'

describe('the seam loads from any entry point', () => {
  it.each(['./proactive', './ext', './index'])('entering at %s: the ext ops are listed once the modules have loaded', async entry => {
    vi.resetModules()
    await import(/* @vite-ignore */ entry)
    const ext = await import('./ext')
    expect(ext.hubExtOps().map(o => o.name)).toEqual(['proactive'])
    expect(ext.hubExtOps()).toBe(ext.hubExtOps())
  })

  it('a duplicate name is refused when the list is first read', async () => {
    vi.resetModules()
    const { checkUnique } = await import('./ext')
    expect(() => checkUnique([{ name: 'a' }, { name: 'b' }, { name: 'a' }])).toThrow('two ext ops are named "a"')
    expect(() => checkUnique([{ name: 'a' }, { name: 'b' }])).not.toThrow()
  })
})
