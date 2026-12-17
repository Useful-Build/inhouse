// Which addresses a tool's answer gives as values of their own (result-urls.ts). Ways it could go wrong, written first:
//  1. an address inside text somebody wrote (a sentence, a comment, Markdown) is taken, so an outsider who can write
//     into a ticket or a page gets their link treated as the tool's own;
//  2. a field's key, an error answer or an embedded resource's text gives an address;
//  3. a server's structured answer mirrored as a JSON text part (what most servers send) gives none;
//  4. a deeply nested or huge answer overflows the stack or returns without bound.
import { describe, expect, it } from 'vitest'
import { RESULT_URLS_MAX, resultUrls } from './result-urls'

const A = 'https://linear.app/acme/issue/ENG-1'
const B = 'https://linear.app/acme/issue/ENG-2'

describe('resultUrls: where an address may come from', () => {
  it('a resource link\'s uri, a structured leaf and a JSON text part\'s leaf, in the answer\'s order, once each (failure 3)', () => {
    expect(resultUrls({
      content: [
        { type: 'resource_link', uri: A, name: 'ENG-1' },
        { type: 'text', text: JSON.stringify({ issues: [{ id: 'i2', url: B }, { id: 'i1', url: A }] }) },
      ],
      structuredContent: { issues: [{ url: B }], next: { page: 'https://linear.app/acme/page/2' } },
    })).toEqual([A, B, 'https://linear.app/acme/page/2'])
    expect(resultUrls({ content: [{ type: 'text', text: `  [${JSON.stringify(A)}]\n` }] })).toEqual([A])
    expect(resultUrls({ structuredContent: { url: `  ${A}\n` } })).toEqual([A])
  })

  it('JSON inside a string is unwrapped as the leak check does, four levels and no further', () => {
    const wrap = (value: unknown, times: number): unknown => (times === 0 ? value : wrap(JSON.stringify({ inner: value }), times - 1))
    expect(resultUrls({ structuredContent: { body: wrap(A, 4) } })).toEqual([A])
    expect(resultUrls({ structuredContent: { body: wrap(A, 5) } })).toEqual([])
  })

  it('an address inside prose, Markdown or a longer value is never taken (failure 1)', () => {
    for (const value of [`see ${A} for more`, `[Open](${A})`, `${A} ${B}`, `<${A}>`, `${A}\n${B}`, `Link: ${A}`]) {
      expect(resultUrls({ structuredContent: { body: value } }), value).toEqual([])
      expect(resultUrls({ content: [{ type: 'text', text: value }] }), value).toEqual([])
    }
  })

  it('never a key, an error answer, an embedded resource, another scheme or a part of another kind (failure 2)', () => {
    expect(resultUrls({ structuredContent: { [A]: 'x' } })).toEqual([])
    expect(resultUrls({ isError: true, content: [{ type: 'resource_link', uri: A }], structuredContent: { url: A } })).toEqual([])
    expect(resultUrls({ content: [{ type: 'resource', resource: { uri: A, text: JSON.stringify({ url: A }) } }] })).toEqual([])
    expect(resultUrls({ content: [{ type: 'image', data: A }, { type: 'resource_link', uri: 'http://linear.app/x' }, { type: 'resource_link', uri: 'file:///notes/n1' }] })).toEqual([])
    expect(resultUrls({ structuredContent: { a: 'http://linear.app/x', b: 'javascript:alert(1)', c: 7, d: null, e: true } })).toEqual([])
    for (const odd of [null, undefined, 'text', 7, [A], { content: 'x' }, { structuredContent: A }]) expect(resultUrls(odd)).toEqual([])
  })

  it('a very deep answer and a flood are both bounded (failure 4)', () => {
    let deep: unknown = A
    for (let i = 0; i < 50_000; i++) deep = [deep]
    expect(resultUrls({ structuredContent: { deep } })).toEqual([A])
    const many = Array.from({ length: RESULT_URLS_MAX + 50 }, (_, i) => `https://linear.app/acme/issue/ENG-${i}`)
    const got = resultUrls({ structuredContent: { many } })
    expect(got).toEqual(many.slice(0, RESULT_URLS_MAX))
  })
})
