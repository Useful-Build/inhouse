// The demo's scripted Library reply. Ways it can fail, written first:
//  1. a question that isn't a Library ask (about the Library page, an uploaded photo, a plain "price list" question)
//     takes the scripted reply, or the sample ask doesn't;
//  2. the reply reads the sample price list after it was deleted from the demo's Library, or in a scenario with no data;
//  3. its steps show "Using one of your tools" (display words where the step label needs the tool's own name).
import { describe, expect, it } from 'vitest'
import { stepLabel } from '../../shared/step-label'
import chatScript from '@sample/chat-script.json'
import { SAMPLE_PRICE_LIST, isLibraryAsk, libraryScript } from './mock-script'
import type { Script } from './mock'

describe('isLibraryAsk', () => {
  it.each([
    'use the price list I uploaded',
    'Use the price list I uploaded and tell me the fleece price',
    'Summarise the file from the Library',
    'read the sheet I uploaded yesterday',
    'which price-lists are in my library?',
  ])('takes %j', (q) => expect(isLibraryAsk(q)).toBe(true))

  it.each([
    'how do I delete things from the library?',
    'I uploaded a new logo',
    'what is on the price list?',
    'refund order 1042',
    'my library card expired',
  ])('leaves %j to the other scripts', (q) => expect(isLibraryAsk(q)).toBe(false))
})

describe('libraryScript', () => {
  const REPLY = { thinking: [], delayMs: 0, trace: 'library-price', parts: [] } as unknown as Script
  const host = (scenario: string, deleted: Record<string, boolean> = {}) =>
    ({ demo: { scenario }, state: { libraryDeleted: deleted }, k: { traceKey: (t: string) => t } }) as unknown as Parameters<typeof libraryScript>[0]
  const textOf = (s: Script | null) => (s?.parts[0] as { text?: string } | undefined)?.text

  it('answers from the sample price list while it is in the Library', () => {
    expect(libraryScript(host('Normal'), 'use the price list I uploaded', () => REPLY)).toBe(REPLY)
  })

  it('once it is deleted, or in a scenario with no data, says it found nothing and asks for the file', () => {
    for (const h of [host('Normal', { [SAMPLE_PRICE_LIST]: true }), host('First day'), host('Loading')]) {
      const s = libraryScript(h, 'use the price list I uploaded', () => REPLY)
      expect(s).not.toBe(REPLY)
      expect(textOf(s)).toMatch(/couldn't find that file in the Library/)
    }
  })

  it('is null for anything that is not a Library ask', () => {
    expect(libraryScript(host('Normal'), 'refund order 1042', () => REPLY)).toBeNull()
  })

  // The demo's steps go through the same step labels as the product's (shared/step-label.ts): the Library tools' own ids.
  it('a found file shows searching the Library, bringing the file in and reading it', () => {
    const found = chatScript.scripted.find(x => x.match === 'price list|uploaded|library')
    expect(found?.thinking?.map(stepLabel)).toEqual(['Searching your Library', 'Opening a file from your Library', 'Reading a file'])
  })

  it('a missing file shows searching the Library', () => {
    expect(libraryScript(host('First day'), 'use the price list I uploaded', () => REPLY)?.thinking.map(stepLabel)).toEqual(['Searching your Library'])
  })
})
