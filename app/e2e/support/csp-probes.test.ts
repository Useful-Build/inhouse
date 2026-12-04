// The CSP guard's exemptions (S-02b round 1). Ways it could break, written first: it lets through every violation on the
// diagram frame's page (a frame that breaks its own policy for any other reason would go unseen); it lets through a
// fetch-probe address blocked on the app's own page (that would mean a figure reached the app with an address in it).
import { describe, expect, it } from 'vitest'
import { isProbeViolation } from './csp-probes.ts'
import type { Violation } from './csp-probes.ts'

const FRAME = 'about:srcdoc'
const APP = 'http://localhost:5193/?demo#/today'
const v = (blocked: string, page: string, directive = 'img-src'): Violation => ({ directive, blocked, source: ':0', page })

describe('the CSP violations the guard lets through', () => {
  it.each([
    ['a fetch probe stopped on the diagram frame', v('http://localhost:5193/fetch-probe/image-shape', FRAME)],
    ['the navigation probe stopped by the frame wrapper', v('https://nav-probe.invalid/nav-probe/off?data=figure', FRAME, 'frame-src')],
    ['the same-origin navigation probe stopped by the frame wrapper', v('http://localhost:5193/nav-probe/same?data=figure', FRAME, 'frame-src')],
    ['the navigation probe, reported by origin alone', v('https://nav-probe.invalid', APP, 'frame-src')],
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
  ])('fails the test on %s', (_, violation) => {
    expect(isProbeViolation(violation)).toBe(false)
  })
})
