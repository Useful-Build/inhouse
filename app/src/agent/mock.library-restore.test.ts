// The demo's deleted Library files, as the "Recently deleted" place shows them. Ways it could show a person the wrong thing:
//  1. a file deleted on the page, or by the agent, missing from the deleted list, or listed beside a live copy;
//  2. a Restore that leaves the file in the deleted list, or doesn't bring it back to its own place in the Library;
//  3. the deleted list in another order than last deleted first, or a new array on every read (React would re-render forever).
import { describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
await (await import('./mock-data')).libraryReady
const fresh = () => { store.clear(); return new MockAgent() }

describe('the demo agent lists its deleted Library files', () => {
  it('nothing is deleted at first; a delete lists the file, newest first, and it leaves the live list', async () => {
    const a = fresh()
    expect(a.listDeletedFiles()).toEqual([])
    const [newest, older] = a.listFiles()
    await a.deleteFiles([older!.id, newest!.id])
    expect(a.listDeletedFiles().map(f => f.id)).toEqual([newest!.id, older!.id])
    expect(a.listFiles().map(f => f.id)).not.toContain(newest!.id)
    expect(a.listDeletedFiles(), 'stable between changes').toBe(a.listDeletedFiles())
  })
  it('lists the last deleted first, with when it was deleted, also after a reload', async () => {
    const a = fresh()
    const [newest, older] = a.listFiles()
    await a.deleteFiles([newest!.id])
    await new Promise(resolve => setTimeout(resolve, 5))
    await a.deleteFiles([older!.id])
    for (const agent of [a, new MockAgent()]) {
      const [first, second] = agent.listDeletedFiles()
      expect([first!.id, second!.id]).toEqual([older!.id, newest!.id])
      expect(first!.deletedAt!.ms).toBeGreaterThan(second!.deletedAt!.ms)
    }
  })
  it('Restore brings one file, or several, back to the live list in its own place and empties the deleted list', async () => {
    const a = fresh()
    const before = a.listFiles()
    const [first, second, third] = before
    await a.deleteFiles([first!.id, second!.id, third!.id])
    await a.restoreFiles([first!.id])
    expect(a.listDeletedFiles().map(f => f.id)).toEqual([second!.id, third!.id])
    await a.restoreFiles([second!.id, third!.id])
    expect(a.listDeletedFiles()).toEqual([])
    expect(a.listFiles().map(f => [f.id, f.place])).toEqual(before.map(f => [f.id, f.place]))
  })
  it('reading them has nothing to wait for', async () => {
    await expect(fresh().loadDeletedFiles()).resolves.toBeUndefined()
  })
})
