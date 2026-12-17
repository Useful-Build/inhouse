// Which addresses a tool's answer gives as values of their own (result-urls.ts). Ways it could go wrong, written first:
//  1. an address inside text somebody wrote (a sentence, a comment, Markdown) is taken, so an outsider who can write
//     into a ticket or a page gets their link treated as the tool's own;
//  2. a field's key, an error answer or an embedded resource's text gives an address;
//  3. a server's structured answer mirrored as a JSON text part (what most servers send) gives none;
//  4. a deeply nested or huge answer overflows the stack or returns without bound;
//  5. the field is the wrong one (a list item's, a parent's, only the first of two), so a thumbnail is taken for the full file;
//  6. the status is the wrong one (a parent's over the job's own, one job's for its neighbour's), so a failed job's address passes.
import { describe, expect, it } from 'vitest'
import { PATH_KEYS, RESULT_URLS_MAX, resultUrls } from './result-urls'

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

  it('an address comes with each path to it: its last keys, a list adding none, `uri` for a resource link, none at a list\'s root (failure 5)', () => {
    expect(resultUrls({ structuredContent: { run: { concepts: [{ url: B, full_url: A, width: 1744 }] } } })).toEqual([{ url: B, paths: [[{ key: 'run', status: null }, { key: 'concepts', status: null }, { key: 'url', status: null }]] }, { url: A, paths: [[{ key: 'run', status: null }, { key: 'concepts', status: null }, { key: 'full_url', status: null }]] }])
    expect(resultUrls({ structuredContent: { full_urls: [A, [B]] } })).toEqual([{ url: A, paths: [[{ key: 'full_urls', status: null }]] }, { url: B, paths: [[{ key: 'full_urls', status: null }]] }])
    expect(resultUrls({ content: [{ type: 'text', text: JSON.stringify([A]) }, { type: 'resource_link', uri: B }] })).toEqual([{ url: A, paths: [[]] }, { url: B, paths: [[{ key: 'uri', status: null }]] }])
    // One address under two fields, and the same data sent as text and as JSON: one entry, both fields.
    const data = { url: A, full_url: A }
    expect(resultUrls({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data })).toEqual([{ url: A, paths: [[{ key: 'url', status: null }], [{ key: 'full_url', status: null }]] }])
    // JSON inside a string: its keys go on from the string's own key.
    expect(resultUrls({ structuredContent: { data: JSON.stringify({ full_url: A }), files: JSON.stringify([B]) } })).toEqual([{ url: A, paths: [[{ key: 'data', status: null }, { key: 'full_url', status: null }]] }, { url: B, paths: [[{ key: 'files', status: null }]] }])
  })

  it('each key carries the status of the object that holds it, its own string or null, never one from around it (failure 6)', () => {
    const at = (url: string, raw: unknown) => resultUrls(raw).find(u => u.url === url)?.paths
    // A generation's own status sits on the key it holds (`results`); the envelope's and a neighbour's stay on theirs.
    const items = { status: 'completed', items: [{ status: 'queued', results: { rawUrl: A } }, { status: 'completed', results: { rawUrl: B } }] }
    expect(at(A, { structuredContent: items })).toEqual([[{ key: 'items', status: 'completed' }, { key: 'results', status: 'queued' }, { key: 'rawUrl', status: null }]])
    expect(at(B, { structuredContent: items })).toEqual([[{ key: 'items', status: 'completed' }, { key: 'results', status: 'completed' }, { key: 'rawUrl', status: null }]])
    // A job with no status of its own has none, whatever the envelope says; one that isn't a string is none too.
    expect(at(A, { structuredContent: { status: 'completed', jobs: [{ result_url: A }] } })).toEqual([[{ key: 'jobs', status: 'completed' }, { key: 'result_url', status: null }]])
    expect(at(A, { structuredContent: { jobs: [{ status: { code: 3 }, result_url: A }] } })).toEqual([[{ key: 'jobs', status: null }, { key: 'result_url', status: null }]])
    // JSON inside a string goes on from the string's key; only the last keys are kept.
    expect(at(A, { structuredContent: { status: 'completed', data: JSON.stringify({ status: 'failed', result_url: A }) } })).toEqual([[{ key: 'data', status: 'completed' }, { key: 'result_url', status: 'failed' }]])
    expect(at(A, { structuredContent: { a: { b: { c: { d: { e: A } } } } } })?.[0]?.map(k => k.key)).toEqual(['b', 'c', 'd', 'e'].slice(-PATH_KEYS))
    // One address in a failed job and in a finished one: two paths, so a caller can ask for the finished one.
    expect(at(A, { structuredContent: { jobs: [{ status: 'failed', result_url: A }, { status: 'completed', result_url: A }] } })).toEqual([[{ key: 'jobs', status: null }, { key: 'result_url', status: 'failed' }], [{ key: 'jobs', status: null }, { key: 'result_url', status: 'completed' }]])
  })
})
