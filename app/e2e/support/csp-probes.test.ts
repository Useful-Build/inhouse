// The CSP guard's exemptions (S-02b round 1). Ways it could break, written first: it lets through every violation on the
// diagram frame's page (a frame that breaks its own policy for any other reason would go unseen); it lets through a
// fetch-probe address blocked on the app's own page (that would mean a figure reached the app with an address in it).
// Round 3: the hostile classDef's `/hostile-` address is the frame's to stop too; nothing is let through on the app's
// page, the navigation probe included; a probe-like path that is not a probe's prefix is not let through. Round 4: the
// frame's own script asked for again from its locked page, with the probe's query, is the frame's to stop; without that
// query (the frame's script itself was refused, or another query), or on the app's page, it is not let through. P6: a
// probe stopped on the about:blank page a probe test makes inside the frame is the frame's to stop; anything else there is not.
// P6: the wrapper is a page at an address now, and only the navigation probe, refused by its frame-src, is let through
// there; any other violation on it, or on a page at another address, is not.
import { describe, expect, it } from 'vitest'
import { FRAME_PAGE, isProbeViolation } from './csp-probes.ts'
import type { Violation } from './csp-probes.ts'

const FRAME = 'about:srcdoc'
const APP_FRAME = 'http://localhost:5193/library/preview'
const APP = 'http://localhost:5193/?demo#/today'
const WRAPPER = 'http://localhost:5193/diagram-wrapper'
const v = (blocked: string, page: string, directive = 'img-src'): Violation => ({ directive, blocked, source: ':0', page })

describe('the CSP violations the guard lets through', () => {
  it("names the frame's page as srcdoc", () => {
    expect(FRAME_PAGE).toBe(FRAME)
  })

  it.each([
    ['a fetch probe stopped on the diagram frame', v('http://localhost:5193/fetch-probe/image-shape', FRAME)],
    ['the navigation probe stopped by the frame wrapper', v('https://nav-probe.invalid/nav-probe/off?data=figure', FRAME, 'frame-src')],
    ['the same-origin navigation probe stopped by the frame wrapper', v('http://localhost:5193/nav-probe/same?data=figure', FRAME, 'frame-src')],
    ['the navigation probe, reported by origin alone', v('https://nav-probe.invalid', FRAME, 'frame-src')],
    ["a hostile classDef's style address stopped on the diagram frame", v('http://localhost:5193/hostile-classdef', FRAME)],
    ["the frame's own script asked for again with the probe's query, stopped on the diagram frame", v('http://localhost:5193/diagram-frame.js?fetch-probe=figure', FRAME, 'script-src-elem')],
    ['a fetch probe stopped on an about:blank page the frame made', v('http://localhost:5193/fetch-probe/blank-fetch', 'about:blank', 'connect-src')],
    ['the navigation probe stopped by the wrapper page', v('https://nav-probe.invalid/nav-probe/off?data=figure', WRAPPER, 'frame-src')],
    ['the same-origin navigation probe stopped by the wrapper page', v('http://localhost:5193/nav-probe/same?data=figure', WRAPPER, 'frame-src')],
    ['the navigation probe, by origin alone, stopped by the wrapper page', v('https://nav-probe.invalid', WRAPPER, 'frame-src')],
  ])('lets through %s', (_, violation) => {
    expect(isProbeViolation(violation)).toBe(true)
  })

  it.each([
    ['any other address on the diagram frame', v('http://localhost:5193/assets/x.js', FRAME, 'script-src')],
    ['an inline script on the diagram frame', v('inline', FRAME, 'script-src-elem')],
    ['eval on the diagram frame', v('eval', FRAME, 'script-src')],
    ['an outside address on the diagram frame', v('https://evil.example/a.png', FRAME)],
    ['a fetch probe stopped on the app page', v('http://localhost:5193/fetch-probe/image-shape', APP)],
    ['a fetch probe stopped on a page served at an address', v('http://localhost:5193/fetch-probe/image-shape', 'http://localhost:5193/library/x')],
    ['anything on the app page', v('https://evil.example/', APP, 'connect-src')],
    ['the navigation probe stopped on the app page', v('https://nav-probe.invalid/nav-probe/off', APP, 'frame-src')],
    ['the navigation probe, by origin alone, on the app page', v('https://nav-probe.invalid', APP, 'frame-src')],
    ['a hostile style address stopped on the app page', v('http://localhost:5193/hostile-classdef', APP)],
    ['a probe address on a framed app page', v('http://localhost:5193/fetch-probe/x', APP_FRAME)],
    ['a path that only contains a probe prefix', v('http://localhost:5193/x/fetch-probe/y', FRAME)],
    ["the frame's own script refused on the diagram frame (it never started)", v('http://localhost:5193/diagram-frame.js', FRAME, 'script-src-elem')],
    ["the frame's script with any other query on the diagram frame", v('http://localhost:5193/diagram-frame.js?d=figure', FRAME, 'script-src-elem')],
    ["the frame's script with the probe's query on the app page", v('http://localhost:5193/diagram-frame.js?fetch-probe=figure', APP, 'script-src-elem')],
    ["another script with the probe's query on the diagram frame", v('http://localhost:5193/assets/x.js?fetch-probe=figure', FRAME, 'script-src-elem')],
    ['any other address on an about:blank page', v('http://localhost:5193/assets/x.js', 'about:blank', 'script-src')],
    ['an inline script on an about:blank page', v('inline', 'about:blank', 'script-src-elem')],
    ['a fetch probe stopped on the wrapper page', v('http://localhost:5193/fetch-probe/x', WRAPPER)],
    ['the navigation probe on the wrapper page by any directive but frame-src', v('https://nav-probe.invalid/nav-probe/off', WRAPPER, 'connect-src')],
    ['any other frame refused on the wrapper page', v('http://localhost:5193/assets/x.html', WRAPPER, 'frame-src')],
    ["the frame's own script refused on the wrapper page", v('http://localhost:5193/diagram-frame.js', WRAPPER, 'script-src-elem')],
    ['the navigation probe on a page at the wrapper address with a query', v('https://nav-probe.invalid/nav-probe/off', `${WRAPPER}?x=1`, 'frame-src')],
    ['the navigation probe on a page under the wrapper address', v('https://nav-probe.invalid/nav-probe/off', `${WRAPPER}/x`, 'frame-src')],
  ])('fails the test on %s', (_, violation) => {
    expect(isProbeViolation(violation)).toBe(false)
  })
})
