// An SVG's own size for the picture window's Actual size. Ways it can fail, written first: a viewBox-only SVG gets no
// size; a percentage or em width is taken as pixels; `stroke-width` is read as the width; a bad viewBox gives NaN.
import { describe, expect, it } from 'vitest'
import { svgSize } from './svg-size'

describe('svgSize', () => {
  it.each([
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" role="img">', { width: 640, height: 400 }],
    ['<svg width="320" height="200" viewBox="0 0 640 400">', { width: 320, height: 200 }],
    ["<svg width='300px' viewBox='0,0,600,400'>", { width: 300, height: 200 }],
    ['<svg height="100" viewBox="0 0 640 400">', { width: 160, height: 100 }],
    ['<svg stroke-width="3" viewBox="0 0 10 20">', { width: 10, height: 20 }],
    ['<?xml version="1.0"?>\n<SVG VIEWBOX="0 0 12.5 8">', { width: 13, height: 8 }],
  ])('%s is %o', (text, size) => expect(svgSize(text)).toEqual(size))

  it.each([
    ['no svg tag', '<html><body></body></html>'],
    ['no size at all', '<svg xmlns="http://www.w3.org/2000/svg">'],
    ['a percentage width only', '<svg width="100%" height="100%">'],
    ['a broken viewBox', '<svg viewBox="0 0 a b">'],
    ['a zero viewBox', '<svg viewBox="0 0 0 400">'],
  ])('%s has none', (_what, text) => expect(svgSize(text)).toBeNull())
})
