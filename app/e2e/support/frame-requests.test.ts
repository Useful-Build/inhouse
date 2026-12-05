// Which requests e2e/diagram-types.spec.ts counts as a diagram's own doing (S-02b round 4). Ways it could break, written
// first: it takes the diagram frame's script by its path alone, so the same address with data in its query (CSP matches
// a path, never a query), a second request for it, or that path on another site passes as the app's own; it counts a
// request the browser stopped; it lets through anything under /assets/ whatever it is.
import { describe, expect, it } from 'vitest'
import { strayRequests } from './frame-requests.ts'
import type { Asked } from './frame-requests.ts'

const ORIGIN = 'http://localhost:5193'
const SCRIPT = `${ORIGIN}/diagram-frame.js`
const sent = (url: string, type = 'script'): Asked => ({ url, type, blocked: false })
const own = [sent(`${ORIGIN}/assets/markdown-a1.js`), sent(`${ORIGIN}/assets/index-b2.css`, 'stylesheet'), sent(`${ORIGIN}/assets/geist-c3.woff2`, 'font'), sent(SCRIPT)]

describe('the requests a diagram caused', () => {
  it("are none when only the app's own code and the frame's one script were asked for", () => {
    expect(strayRequests(own, SCRIPT)).toEqual([])
  })

  it.each([
    ["the frame's script with data in its query", sent(`${SCRIPT}?d=figure`)],
    ["the frame's script with an empty query", sent(`${SCRIPT}?`)],
    ["the frame's script asked for a second time", sent(SCRIPT)],
    ["the frame's script fetched as anything but a script", sent(SCRIPT, 'fetch')],
    ["the frame's script's path on another site", sent('https://evil.example/diagram-frame.js')],
    ['an image under /assets/', sent(`${ORIGIN}/assets/logo.png`, 'image')],
    ['a script under /assets/ on another site', sent('https://evil.example/assets/markdown-a1.js')],
    ['any other address', sent(`${ORIGIN}/fetch-probe/label-img`, 'image')],
  ])('counts %s', (_, request) => {
    expect(strayRequests([...own, request], SCRIPT)).toEqual([`${request.type} ${request.url}`])
  })

  it("counts every request for the frame's script after the first, whatever came between", () => {
    expect(strayRequests([sent(SCRIPT), sent(`${ORIGIN}/assets/x.js`), sent(SCRIPT), sent(SCRIPT)], SCRIPT)).toEqual([`script ${SCRIPT}`, `script ${SCRIPT}`])
  })

  it('never counts a request the browser stopped before it left, the one for the script with a query included', () => {
    const stopped = [`${SCRIPT}?d=figure`, SCRIPT, `${ORIGIN}/fetch-probe/x`].map(url => ({ url, type: 'script', blocked: true }))
    expect(strayRequests([...own, ...stopped], SCRIPT)).toEqual([])
    // A stopped request for the script doesn't use up the one that is allowed.
    expect(strayRequests([...stopped, sent(SCRIPT)], SCRIPT)).toEqual([])
  })
})
