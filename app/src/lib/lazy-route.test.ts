// U-10: a route whose module is already loaded renders at once, without its Suspense fallback; before that, the fallback
// shows once. Ways it fails: the skeleton flashes on every first visit of a page the idle prefetch already loaded; Tools'
// tool page (a second export of the same file) flashes after Tools loaded.
import { Suspense, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { chunk, lazyRoute } from './lazy-route'

const page = (text: string) => () => createElement('p', null, text)
const shown = (C: React.ComponentType) => renderToStaticMarkup(createElement(Suspense, { fallback: createElement('i', null, 'loading') }, createElement(C)))

describe('lazyRoute', () => {
  it('suspends before its chunk loaded, and renders the page directly once it has', async () => {
    let loads = 0
    const c = chunk(async () => { loads++; return { A: page('first page'), B: page('second page') } })
    const A = lazyRoute(c, m => m.A)
    const B = lazyRoute(c, m => m.B)
    expect(shown(A)).toContain('loading')
    await c.load()
    expect(shown(A)).toBe('<p>first page</p>')
    // The other export of the same file: no fallback either, and the file was read once.
    expect(shown(B)).toBe('<p>second page</p>')
    expect(loads).toBe(1)
  })

  it('forgets a failed load, so an offline blip during the idle prefetch never breaks the page for good', async () => {
    let loads = 0
    const c = chunk(async () => { if (++loads === 1) throw new Error('offline'); return { A: page('the page') } })
    await expect(c.load()).rejects.toThrow('offline')
    await expect(c.load()).resolves.toHaveProperty('A')
    expect(shown(lazyRoute(c, m => m.A))).toBe('<p>the page</p>')
    expect(loads).toBe(2)
  })
})
