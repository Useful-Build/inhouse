// Which addresses a tool's answer gives as values of their own (result-urls.ts). Ways it could go wrong, written first:
//  1. an address inside text somebody wrote (a sentence, a comment, Markdown) is taken, so an outsider who can write
//     into a ticket or a page gets their link treated as the tool's own;
//  2. a field's key, an error answer or an embedded resource's text gives an address;
//  3. a server's structured answer mirrored as a JSON text part (what most servers send) gives none;
//  4. a deeply nested or huge answer overflows the stack or returns without bound;
//  5. the field is the wrong one (a list item's, a parent's, only the first of two), so a thumbnail is taken for the full file;
//  6. the status is the wrong one (a parent's over the job's own, one job's for its neighbour's), so a failed job's address passes.
import { describe, expect, it } from 'vitest'
import { RESULT_URLS_MAX, resultUrls } from './result-urls'

const A = 'https://linear.app/acme/issue/ENG-1'
const B = 'https://linear.app/acme/issue/ENG-2'

/** The addresses alone: which ones, in what order. */
const urlsOf = (raw: unknown): string[] => resultUrls(raw).map(u => u.url)

describe('resultUrls: where an address may come from', () => {
  it('a resource link\'s uri, a structured leaf and a JSON text part\'s leaf, in the answer\'s order, once each (failure 3)', () => {
    expect(urlsOf({
      content: [
        { type: 'resource_link', uri: A, name: 'ENG-1' },
        { type: 'text', text: JSON.stringify({ issues: [{ id: 'i2', url: B }, { id: 'i1', url: A }] }) },
      ],
      structuredContent: { issues: [{ url: B }], next: { page: 'https://linear.app/acme/page/2' } },
    })).toEqual([A, B, 'https://linear.app/acme/page/2'])
    expect(urlsOf({ content: [{ type: 'text', text: `  [${JSON.stringify(A)}]\n` }] })).toEqual([A])
    expect(urlsOf({ structuredContent: { url: `  ${A}\n` } })).toEqual([A])
  })

  it('JSON inside a string is unwrapped as the leak check does, four levels and no further', () => {
    const wrap = (value: unknown, times: number): unknown => (times === 0 ? value : wrap(JSON.stringify({ inner: value }), times - 1))
    expect(urlsOf({ structuredContent: { body: wrap(A, 4) } })).toEqual([A])
    expect(urlsOf({ structuredContent: { body: wrap(A, 5) } })).toEqual([])
  })

  it('an address inside prose, Markdown or a longer value is never taken (failure 1)', () => {
    for (const value of [`see ${A} for more`, `[Open](${A})`, `${A} ${B}`, `<${A}>`, `${A}\n${B}`, `Link: ${A}`]) {
      expect(urlsOf({ structuredContent: { body: value } }), value).toEqual([])
      expect(urlsOf({ content: [{ type: 'text', text: value }] }), value).toEqual([])
    }
  })

  it('never a key, an error answer, an embedded resource, another scheme or a part of another kind (failure 2)', () => {
    expect(urlsOf({ structuredContent: { [A]: 'x' } })).toEqual([])
    expect(urlsOf({ isError: true, content: [{ type: 'resource_link', uri: A }], structuredContent: { url: A } })).toEqual([])
    expect(urlsOf({ content: [{ type: 'resource', resource: { uri: A, text: JSON.stringify({ url: A }) } }] })).toEqual([])
    expect(urlsOf({ content: [{ type: 'image', data: A }, { type: 'resource_link', uri: 'http://linear.app/x' }, { type: 'resource_link', uri: 'file:///notes/n1' }] })).toEqual([])
    expect(urlsOf({ structuredContent: { a: 'http://linear.app/x', b: 'javascript:alert(1)', c: 7, d: null, e: true } })).toEqual([])
    for (const odd of [null, undefined, 'text', 7, [A], { content: 'x' }, { structuredContent: A }]) expect(urlsOf(odd)).toEqual([])
  })

  it('a very deep answer and a flood are both bounded (failure 4)', () => {
    let deep: unknown = A
    for (let i = 0; i < 50_000; i++) deep = [deep]
    expect(urlsOf({ structuredContent: { deep } })).toEqual([A])
    const many = Array.from({ length: RESULT_URLS_MAX + 50 }, (_, i) => `https://linear.app/acme/issue/ENG-${i}`)
    const got = urlsOf({ structuredContent: { many } })
    expect(got).toEqual(many.slice(0, RESULT_URLS_MAX))
  })

  it('an address comes with each place that held it: its own field, a list\'s for its items, `uri` for a resource link, none at a list\'s root (failure 5)', () => {
    expect(resultUrls({ structuredContent: { run: { concepts: [{ url: B, full_url: A, width: 1744 }] } } })).toEqual([{ url: B, places: [{ field: 'url', status: null }] }, { url: A, places: [{ field: 'full_url', status: null }] }])
    expect(resultUrls({ structuredContent: { full_urls: [A, [B]] } })).toEqual([{ url: A, places: [{ field: 'full_urls', status: null }] }, { url: B, places: [{ field: 'full_urls', status: null }] }])
    expect(resultUrls({ content: [{ type: 'text', text: JSON.stringify([A]) }, { type: 'resource_link', uri: B }] })).toEqual([{ url: A, places: [{ field: null, status: null }] }, { url: B, places: [{ field: 'uri', status: null }] }])
    // One address under two fields, and the same data sent as text and as JSON: one entry, both fields.
    const data = { url: A, full_url: A }
    expect(resultUrls({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data })).toEqual([{ url: A, places: [{ field: 'url', status: null }, { field: 'full_url', status: null }] }])
    // JSON inside a string: an object's fields are its own, a list's items take the string's field.
    expect(resultUrls({ structuredContent: { data: JSON.stringify({ full_url: A }), files: JSON.stringify([B]) } })).toEqual([{ url: A, places: [{ field: 'full_url', status: null }] }, { url: B, places: [{ field: 'files', status: null }] }])
  })

  it('each place carries the status of the nearest object around it that has its own, a string or nothing (failure 6)', () => {
    const at = (url: string, raw: unknown) => resultUrls(raw).find(u => u.url === url)?.places
    // The item's own status reaches into its `results`; a neighbour's or the envelope's never overrides it.
    const items = { status: 'completed', items: [{ status: 'queued', results: { rawUrl: A } }, { status: 'completed', results: { rawUrl: B } }] }
    expect(at(A, { structuredContent: items })).toEqual([{ field: 'rawUrl', status: 'queued' }])
    expect(at(B, { structuredContent: items })).toEqual([{ field: 'rawUrl', status: 'completed' }])
    // With no status of its own, an item takes the one around it; with none anywhere, null.
    expect(at(A, { structuredContent: { status: 'done', concepts: [{ full_url: A }] } })).toEqual([{ field: 'full_url', status: 'done' }])
    expect(at(A, { structuredContent: { concepts: [{ full_url: A }] } })).toEqual([{ field: 'full_url', status: null }])
    // A status that isn't a string is the nearest one still, and is no status: null, never the parent's.
    expect(at(A, { structuredContent: { status: 'completed', job: { status: { code: 3 }, result_url: A } } })).toEqual([{ field: 'result_url', status: null }])
    // JSON inside a string keeps the status around the string; a resource link has none.
    expect(at(A, { structuredContent: { status: 'completed', data: JSON.stringify({ result_url: A }) } })).toEqual([{ field: 'result_url', status: 'completed' }])
    expect(at(A, { content: [{ type: 'resource_link', uri: A }] })).toEqual([{ field: 'uri', status: null }])
    // One address in a finished job and in a failed one: two places, so a caller can ask for the finished one.
    expect(at(A, { structuredContent: { jobs: [{ status: 'failed', result_url: A }, { status: 'completed', result_url: A }] } })).toEqual([{ field: 'result_url', status: 'failed' }, { field: 'result_url', status: 'completed' }])
  })
})
