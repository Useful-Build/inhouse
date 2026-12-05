// S-02b: the messages between the app and the diagram frame. Ways it could break, written first: a reader takes a message
// with an extra key, a missing key or a value of the wrong type (a frame running a diagram's script sends `svg` as an
// object, or an id that names another figure); a reader throws on junk instead of saying no; a huge figure or message is
// taken whole; the app's request is read back as something other than what was sent.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { MAX_MESSAGE, MAX_SVG, readAppMessage, readDrawRequest, readFrameMessage } from './diagram-protocol'
import type { DiagramTheme } from './diagram-theme'

const theme: DiagramTheme = { dark: false, fontFamily: 'Geist, sans-serif', themeVariables: { darkMode: false, primaryColor: 'fill-value', xyChart: { titleColor: 'ink-value' } } }

describe('the frame messages the app takes', () => {
  it.each([
    [{ type: 'inhouse:diagram:ready' }],
    [{ type: 'inhouse:diagram:here' }],
    [{ type: 'inhouse:diagram:drawn', id: 'ih-diagram-3', svg: '<svg></svg>' }],
    [{ type: 'inhouse:diagram:failed', id: 'ih-diagram-3', stage: 'parse', message: 'Parse error on line 2' }],
    [{ type: 'inhouse:diagram:failed', id: 'ih-diagram-3', stage: 'draw', message: 'img.decode failed' }],
  ])('takes %j as it is', message => {
    expect(readFrameMessage(message)).toEqual(message)
  })

  it.each([
    ['nothing', undefined],
    ['a string', 'inhouse:diagram:ready'],
    ['an array', [{ type: 'inhouse:diagram:ready' }]],
    ['an unknown type', { type: 'inhouse:diagram:draw', id: 'ih-diagram-1', source: 'x' }],
    ['ready with an extra key', { type: 'inhouse:diagram:ready', svg: '<svg/>' }],
    ['here with an extra key', { type: 'inhouse:diagram:here', id: 'ih-diagram-1' }],
    ["the app's check", { type: 'inhouse:diagram:check' }],
    ['drawn with no id', { type: 'inhouse:diagram:drawn', svg: '<svg/>' }],
    ['drawn with an id that is not a figure id', { type: 'inhouse:diagram:drawn', id: 'app-root', svg: '<svg/>' }],
    ['drawn with the figure as an object', { type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: { toString: (): string => '<svg/>' } }],
    ['drawn with an extra key', { type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg/>', html: '<img>' }],
    ['a figure over the size cap', { type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: 'x'.repeat(MAX_SVG + 1) }],
    ['failed at an unknown stage', { type: 'inhouse:diagram:failed', id: 'ih-diagram-1', stage: 'web', message: 'x' }],
    ['failed with a message over the cap', { type: 'inhouse:diagram:failed', id: 'ih-diagram-1', stage: 'parse', message: 'x'.repeat(MAX_MESSAGE + 1) }],
    ['an object with a prototype of its own', Object.assign(Object.create({ evil: true }) as object, { type: 'inhouse:diagram:ready' })],
  ])('refuses %s', (_, message) => {
    expect(readFrameMessage(message)).toBeNull()
  })

  test.prop([fc.anything({ withObjectString: true, withNullPrototype: true, withMap: true, withSet: true })], { numRuns: 500 })(
    'never throws, and takes nothing that is not one of the shapes', data => {
      const read = readFrameMessage(data)
      if (read !== null) expect(read).toEqual(data)
    },
  )
})

describe('the draw requests the frame takes', () => {
  const request = { type: 'inhouse:diagram:draw', id: 'ih-diagram-7', source: 'flowchart LR\n  A[a<b] --> B', theme }

  it('takes the request the app sends, as sent', () => {
    expect(readDrawRequest(structuredClone(request))).toEqual(request)
  })

  it.each([
    ['an extra key', { ...request, config: { securityLevel: 'loose' } }],
    ['a theme with an extra key', { ...request, theme: { ...theme, themeCSS: '@import "/x"' } }],
    ['a theme value that is a function', { ...request, theme: { ...theme, themeVariables: { primaryColor: () => 'x' } } }],
    ['a source that is not text', { ...request, source: ['flowchart LR'] }],
    ['an id that is not a figure id', { ...request, id: 'x"><img src=/x>' }],
    ['another type', { ...request, type: 'inhouse:diagram:drawn' }],
  ])('refuses %s', (_, data) => {
    expect(readDrawRequest(data)).toBeNull()
  })

  test.prop([fc.anything({ withObjectString: true, withNullPrototype: true })], { numRuns: 300 })('never throws on junk', data => {
    expect(() => readDrawRequest(data)).not.toThrow()
  })
})

// P6: the frame's script reads the app's port messages with readAppMessage: a draw request, or a check.
describe('the app messages the frame takes', () => {
  it('takes a check and a draw request, as sent', () => {
    const draw = { type: 'inhouse:diagram:draw', id: 'ih-diagram-7', source: 'pie\n  "a": 1', theme }
    expect(readAppMessage({ type: 'inhouse:diagram:check' })).toEqual({ type: 'inhouse:diagram:check' })
    expect(readAppMessage(structuredClone(draw))).toEqual(draw)
  })

  it.each([
    ['a check with an extra key', { type: 'inhouse:diagram:check', id: 'ih-diagram-1' }],
    ["the frame's answer", { type: 'inhouse:diagram:here' }],
    ['a check with a prototype of its own', Object.assign(Object.create({ evil: true }) as object, { type: 'inhouse:diagram:check' })],
  ])('refuses %s', (_, data) => {
    expect(readAppMessage(data)).toBeNull()
  })

  test.prop([fc.anything({ withObjectString: true, withNullPrototype: true })], { numRuns: 300 })('never throws, and takes nothing that is not one of the shapes', data => {
    const read = readAppMessage(data)
    if (read !== null) expect(read).toEqual(data)
  })
})
