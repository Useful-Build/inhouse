// Which requests e2e/diagram-types.spec.ts counts as a diagram's own doing. Ways it could break, written
// first: it takes the diagram frame's script by its path alone, so the same address with data in its query (CSP matches
// a path, never a query), a second request for it, or that path on another site passes as the app's own; it counts a
// request the browser stopped; it lets through anything under /assets/ whatever it is. P6: the same for the frame's
// wrapper page: taken by its path alone, more than once, or as anything but a page.
import { describe, expect, it } from 'vitest'
import { strayRequests } from './frame-requests.ts'
import type { Asked } from './frame-requests.ts'

const ORIGIN = 'http://localhost:5193'
const SCRIPT = `${ORIGIN}/diagram-frame.js`
const WRAPPER = `${ORIGIN}/diagram-wrapper`
const sent = (url: string, type = 'script'): Asked => ({ url, type, blocked: false })
const own = [sent(`${ORIGIN}/assets/markdown-a1.js`), sent(`${ORIGIN}/assets/index-b2.css`, 'stylesheet'), sent(`${ORIGIN}/assets/geist-c3.woff2`, 'font'), sent(`${ORIGIN}/fonts/geist-mono-variable.woff2`, 'font'), sent(WRAPPER, 'document'), sent(SCRIPT)]

describe('the requests a diagram caused', () => {
  it("are none when only the app's own code and the frame's one wrapper page and script were asked for", () => {
    expect(strayRequests(own, SCRIPT, WRAPPER)).toEqual([])
  })

  it.each([
    ["the frame's script with data in its query", sent(`${SCRIPT}?d=figure`)],
    ["the frame's script with an empty query", sent(`${SCRIPT}?`)],
    ["the frame's script asked for a second time", sent(SCRIPT)],
    ["the frame's script fetched as anything but a script", sent(SCRIPT, 'fetch')],
    ["the frame's script's path on another site", sent('https://evil.example/diagram-frame.js')],
    ['an image under /assets/', sent(`${ORIGIN}/assets/logo.png`, 'image')],
    ['a script under /assets/ on another site', sent('https://evil.example/assets/markdown-a1.js')],
    ['a font under /fonts/ with data in its query', sent(`${ORIGIN}/fonts/geist-mono-variable.woff2?d=figure`, 'font')],
    ['a font under /fonts/ with an empty query', sent(`${ORIGIN}/fonts/geist-mono-variable.woff2?`, 'font')],
    ['an image under /fonts/', sent(`${ORIGIN}/fonts/geist-mono-variable.woff2`, 'image')],
    ['a fetch under /fonts/', sent(`${ORIGIN}/fonts/geist-mono-variable.woff2`, 'fetch')],
    ['a font under /fonts/ on another site', sent('https://evil.example/fonts/geist-mono-variable.woff2', 'font')],
    ['any other address', sent(`${ORIGIN}/fetch-probe/label-img`, 'image')],
    ['the wrapper page loaded a second time', sent(WRAPPER, 'document')],
    ['the wrapper page with data in its query', sent(`${WRAPPER}?d=figure`, 'document')],
    ['the wrapper page fetched as anything but a page', sent(WRAPPER, 'fetch')],
    ["the wrapper page's path on another site", sent('https://evil.example/diagram-wrapper', 'document')],
  ])('counts %s', (_, request) => {
    expect(strayRequests([...own, request], SCRIPT, WRAPPER)).toEqual([`${request.type} ${request.url}`])
  })

  it("counts every request for the frame's script after the first, whatever came between", () => {
    expect(strayRequests([sent(SCRIPT), sent(`${ORIGIN}/assets/x.js`), sent(SCRIPT), sent(SCRIPT)], SCRIPT, WRAPPER)).toEqual([`script ${SCRIPT}`, `script ${SCRIPT}`])
  })

  it('never counts a request the browser stopped before it left, the one for the script with a query included', () => {
    const stopped = [`${SCRIPT}?d=figure`, SCRIPT, `${ORIGIN}/fetch-probe/x`].map(url => ({ url, type: 'script', blocked: true }))
    expect(strayRequests([...own, ...stopped], SCRIPT, WRAPPER)).toEqual([])
    // A stopped request for the script doesn't use up the one that is allowed.
    expect(strayRequests([...stopped, sent(SCRIPT)], SCRIPT, WRAPPER)).toEqual([])
  })
})
