// @vitest-environment jsdom
// U-20 on S-02b: a diagram that wasn't drawn says why, and the reason is the one the engine's DiagramError carries
// (diagram-error.ts), never a reading of an error's words. Ways it could break, written first: a reason is read from the
// message again (a frame that didn't answer is called a syntax mistake because its message has no known words); a reason
// with no words of its own shows nothing, or another reason's words; the old "could load something from the web" line
// comes back for a diagram the frame now draws with no network.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { DiagramError } from './diagram-error'
import type { DiagramWhy } from './diagram-error'
import type { DiagramTheme } from './diagram-theme'

const engine = vi.hoisted(() => ({ err: undefined as unknown, draws: 0 }))
vi.mock('./diagram-engine', () => ({ drawDiagram: () => { engine.draws++; return Promise.reject(engine.err) } }))
// jsdom has none of the page's tokens, and the real reader throws without them: the draw must reach the engine.
vi.mock('./diagram-theme', async orig => ({
  ...(await orig<typeof import('./diagram-theme')>()),
  readTheme: (_read: unknown, dark: boolean): DiagramTheme => ({ dark, fontFamily: 'Geist', themeVariables: { darkMode: dark } }),
}))
vi.mock('../../../ui', () => ({ IconButton: () => null }))
vi.mock('../copy', () => ({ copyText: () => undefined }))

const { Diagram, DiagramCard } = await import('./diagram')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
// Each failed draw is logged (diagram.tsx); here they are expected.
beforeAll(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined) })
afterAll(() => { vi.restoreAllMocks() })

const PLAIN = "Couldn't draw this diagram."
const SYNTAX = "Couldn't draw this diagram: its syntax has a mistake."
const HTML = "Couldn't draw this diagram: it uses HTML labels, which aren't drawn."
// Every reason there is (the Record makes a new one a type error here), and the line the card shows for it.
const WORDS: Record<DiagramWhy, string> = { syntax: SYNTAX, html: HTML, draw: PLAIN, long: PLAIN, sandbox: PLAIN }
const reasons = Object.entries(WORDS) as [DiagramWhy, string][]

describe('the card says why (U-20)', () => {
  const line = (why?: DiagramWhy) => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(createElement(DiagramCard, { n: 1, source: 'flowchart LR', view: { kind: 'failed', why } }))
    return host.querySelector('[data-md-diagram][data-state="failed"] > p')?.textContent
  }
  test.each(reasons)('%s', (why, words) => expect(line(why)).toBe(words))
  test('no reason given: the plain line', () => expect(line()).toBe(PLAIN))
})

describe('the reason is the one the engine gave', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
  afterEach(() => { act(() => root.unmount()); host.remove() })
  let sources = 0
  /** The line a diagram shows once its draw has failed with `err`. A new source each time, so no draw is a cached one. */
  const failedWith = async (err: unknown) => {
    engine.err = err
    const before = engine.draws
    await act(async () => root.render(createElement(Diagram, { source: `flowchart LR\n  A --> B${++sources}`, n: 1, last: true })))
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(engine.draws - before, 'the failure is the engine\'s').toBe(1)
    return host.querySelector('[data-md-diagram][data-state="failed"] > p')?.textContent
  }

  // The messages are the wrong way round on purpose: words that used to pick a reason (failureOf) no longer do.
  test.each(reasons)('a DiagramError of %s, whatever its message says', async (why, words) => {
    const misleading = why === 'syntax' ? 'The diagram needs HTML labels, which are not drawn' : 'Parse error on line 2'
    expect(await failedWith(new DiagramError(why, misleading))).toBe(words)
  })

  test.each([
    ['an address in its style, so it is not drawn', new DiagramError('draw', 'The diagram names an address in its style, so it is not drawn')],
    ['a frame that did not answer', new DiagramError('sandbox', 'The diagram took too long to draw')],
    ['a source too long to send', new DiagramError('long', 'The diagram is over 200,000 characters, which is too long to draw')],
  ])('a failure that is not the syntax is never called a syntax mistake: %s', async (_name, err) => {
    const shown = await failedWith(err)
    expect(shown).toBe(PLAIN)
    expect(shown).not.toMatch(/syntax|from the web/)
  })

  test.each([
    ['an Error that is no DiagramError', new Error('The diagram needs HTML labels, which are not drawn')],
    ['a thrown value that is no Error', 'not an error'],
    ['an object that only looks like one', { name: 'DiagramError', why: 'html', message: 'x' }],
  ])('anything else is the syntax line: %s', async (_name, err) => expect(await failedWith(err)).toBe(SYNTAX))
})
