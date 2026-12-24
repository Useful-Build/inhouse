// @vitest-environment jsdom
// Whether a stale tab reloads itself for a page's chunk. Ways it could fail, written first:
//  - files waiting in the composer, or still uploading for a message sent, are lost to the reload (only this page holds them);
//  - once they're gone the tab no longer reloads, because the refusal counted as a try;
//  - two failures in a row reload for ever.
import { beforeEach, expect, test } from 'vitest'
import { dropFile, keepFile } from '../state/pending-files'
import { reloadsForChunk } from './chunk-reload'

beforeEach(() => sessionStorage.clear())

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
