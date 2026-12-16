// The move's pure parts (move.ts): the names, and the wait a freeze makes for the calls already running in the old
// object. Ways it can fail, written down first:
//  1. a moved name reads as an old one (or the other way), so an object copies from the wrong place or never moves;
//  2. the wait settles while a call still runs (a refresh then lands after the copy), or never settles once all are
//     done (the move then hangs), or a call that throws is never counted out.
import { describe, expect, it } from 'vitest'
import { movedFrom, movedName, Running } from './move'

/** Lets every settled promise run its callbacks (a macrotask turn, not a timer). */
const turn = () => new Promise<void>(done => setImmediate(done))

const later = <T = void>() => {
  let settle!: (v: T) => void
  let fail!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => ((settle = res), (fail = rej)))
  return { promise, settle, fail }
}

describe('moved names (failure 1)', () => {
  it('a moved name gives back its old name; an old name, or none, gives nothing', () => {
    for (const name of ['mcp:teamslack', 'shopify:store', '__connections__', 'mcp:x|test-shop|example-fixture.myshopify.com']) {
      expect(movedFrom(movedName(name)), name).toBe(name)
      expect(movedFrom(name), name).toBeNull()
    }
    expect(movedFrom(undefined)).toBeNull()
    expect(movedFrom(movedName(movedName('mcp:a')))).toBe(movedName('mcp:a'))
  })
})

describe('the freeze waits for every running call (failure 2)', () => {
  it('settles at once when nothing runs', async () => {
    let settled = false
    void new Running().idle().then(() => (settled = true))
    await turn()
    expect(settled).toBe(true)
  })

  it('settles only once the last running call is done, a failed one included', async () => {
    const running = new Running()
    const first = later()
    const second = later()
    const a = running.around(() => first.promise)
    const b = running.around(() => second.promise).catch((e: unknown) => e)
    let settled = false
    void running.idle().then(() => (settled = true))
    first.settle()
    await a
    await turn()
    expect(settled).toBe(false)
    second.fail(new Error('refused'))
    expect(await b).toBeInstanceOf(Error)
    await turn()
    expect(settled).toBe(true)
    // A wait asked later, with nothing running, settles at once too.
    let again = false
    void running.idle().then(() => (again = true))
    await turn()
    expect(again).toBe(true)
  })
})
