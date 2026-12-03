// U-19 and U-20: a drawn diagram downloads as a standalone SVG of the cleaned figure, sized for its PNG; a figure that
// can't be drawn says why in plain words.
import { describe, expect, test } from 'vitest'
import { diagramFileName, failureOf, svgBlob, svgSize } from './diagram-export'

const FIGURE = '<svg viewBox="0 0 320 180" width="320" height="180" role="img" aria-label="Diagram 1"><g><text>Hero image (front)</text></g></svg>'

describe('the diagram as a file (U-19)', () => {
  test('the SVG file is the figure with its namespace and an XML header, typed image/svg+xml', async () => {
    const blob = svgBlob(FIGURE)
    expect(blob.type).toBe('image/svg+xml')
    const text = await blob.text()
    expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(text).toContain('Hero image (front)')
  })
  test('its size comes from the figure; names are diagram-<n>.svg and .png', () => {
    expect(svgSize(FIGURE)).toEqual({ width: 320, height: 180 })
    expect(svgSize('<svg viewBox="0 0 1 1"></svg>')).toEqual({ width: 800, height: 600 })
    expect([diagramFileName(3, 'svg'), diagramFileName(3, 'png')]).toEqual(['diagram-3.svg', 'diagram-3.png'])
  })
})

describe('why a diagram was not drawn (U-20)', () => {
  test.each([
    [new Error('The diagram needs HTML labels, which are not drawn'), 'html'],
    [new Error('The diagram names an address in its style, so it is not drawn'), 'address'],
    [new Error('Parse error on line 2'), 'syntax'],
    ['not an error', 'syntax'],
  ] as const)('%s', (err, why) => expect(failureOf(err)).toBe(why))
})
