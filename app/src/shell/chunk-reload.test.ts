// @vitest-environment jsdom
// Whether a stale tab reloads itself for a page's chunk. Ways it could fail, written first:
//  - files waiting in the composer, or still uploading for a message sent, are lost to the reload (only this page holds them);
//  - once they're gone the tab no longer reloads, because the refusal counted as a try;
//  - two failures in a row reload for ever.
import { beforeEach, expect, test } from 'vitest'
import { dropFile, keepFile } from '../state/pending-files'
import { reloadsForChunk, reloadsForVisit } from './chunk-reload'
import { preloadPage, setPageChunks } from './page-chunks'

beforeEach(() => sessionStorage.clear())

test('only the visit that received the deferred import error reloads while Settings is read ahead', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  setPageChunks({ settings: () => held })
  preloadPage('settings')
  const error = new TypeError('Failed to fetch dynamically imported module')
  try {
    expect(reloadsForChunk('usage', error)).toBe(false)
    expect(reloadsForVisit('usage', new TypeError(error.message))).toBe(false)
    expect(reloadsForVisit('library', error)).toBe(false)
    expect(reloadsForVisit('usage', error)).toBe(true)
    expect(reloadsForVisit('usage', error)).toBe(false)
  } finally { release() }
})

test('a held file keeps the tab as it is; once it is let go, the next failure reloads', () => {
  const [a, b] = [keepFile(new File(['1'], 'a.csv')), keepFile(new File(['2'], 'b.csv'))]
  expect(reloadsForChunk('usage')).toBe(false)
  dropFile(a)
  expect(reloadsForChunk('usage')).toBe(false)
  dropFile(b)
  expect(reloadsForChunk('usage')).toBe(true)
})

test('with nothing held it reloads once, not again right after', () => {
  expect(reloadsForChunk('usage')).toBe(true)
  expect(reloadsForChunk('usage')).toBe(false)
})
