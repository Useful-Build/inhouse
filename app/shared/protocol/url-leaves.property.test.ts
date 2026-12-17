// The walk that finds a result's whole-value addresses. Ways it could go wrong, written first:
//  1. an address inside prose, or beside any other character, reads as a link the tool returned;
//  2. a whole-value address is missed because it sits deep, in a list, in JSON inside a string, or only in a text part;
//  3. the key is the wrong one (a list item's, a parent's), so a thumbnail's address is taken for the full file's;
//  4. the same data sent as structured content and as text gives every address twice;
//  5. a scheme other than https, a string with a space or a control character, or one too long counts as an address;
//  6. a result nested very deep, or with very many addresses, breaks the walk or returns without bound.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { URL_LEAF_MAX, URL_LEAF_MAX_CHARS, URL_LEAF_MAX_NESTED_JSON, urlLeaves, wholeAddress } from './url-leaves.ts'

const A = 'https://files.example.com/runs/7/1.png?sig=abc%2Fdef&exp=7200'
const B = 'https://files.example.com/runs/7/1.thumb.jpg'
const rawOf = (source: Parameters<typeof urlLeaves>[0]) => urlLeaves(source).map(l => [l.key, l.raw])

describe('urlLeaves', () => {
  it('finds a whole-value address under its own key, at any depth, in structured content and in a text part that is JSON', () => {
    const data = { run: { concepts: [{ url: B, full_url: A, width: 1744 }] }, next_step: `Open ${A} to see it.` }
    expect(rawOf({ texts: [], structuredContent: data })).toEqual([['url', B], ['full_url', A]])
    expect(rawOf({ texts: [JSON.stringify(data)] })).toEqual([['url', B], ['full_url', A]])
  })

  it('gives a leaf once when the server sends the same data both ways, and keeps one address under two keys apart', () => {
    const data = { full_url: A, again: A }
    expect(rawOf({ texts: [JSON.stringify(data)], structuredContent: data })).toEqual([['full_url', A], ['again', A]])
  })

  it("a list's items carry the list's key; a root string or list has none", () => {
    expect(rawOf({ texts: [], structuredContent: { full_urls: [A, [B]] } })).toEqual([['full_urls', A], ['full_urls', B]])
    expect(rawOf({ texts: [JSON.stringify(A), JSON.stringify([B])] })).toEqual([[null, A], [null, B]])
  })

  it('reads JSON inside a string as its own document, to the nesting bound and no deeper', () => {
    const wrap = (levels: number) => { let v: unknown = { full_url: A }; for (let i = 0; i < levels; i++) v = { data: JSON.stringify(v) }; return v }
    expect(rawOf({ texts: [], structuredContent: wrap(URL_LEAF_MAX_NESTED_JSON) })).toEqual([['full_url', A]])
    expect(rawOf({ texts: [], structuredContent: wrap(URL_LEAF_MAX_NESTED_JSON + 1) })).toEqual([])
    // A text part is already one level in.
    expect(rawOf({ texts: [JSON.stringify(wrap(URL_LEAF_MAX_NESTED_JSON - 1))] })).toEqual([['full_url', A]])
    expect(rawOf({ texts: [JSON.stringify(wrap(URL_LEAF_MAX_NESTED_JSON))] })).toEqual([])
  })

  it('never reads an address out of prose, a text part that is not JSON, or a longer string', () => {
    expect(rawOf({ texts: [A, `See ${A}`, `${A} `], structuredContent: { note: `Open ${A}.`, lead: ` ${A}`, two: `${A} ${B}`, lines: `${A}\n${B}` } })).toEqual([])
  })

  it('takes https only, printable ASCII only, and nothing past the length bound', () => {
    for (const no of ['http://files.example.com/a.png', 'HTTPS://files.example.com/a.png', 'ftp://files.example.com/a', 'data:image/png;base64,AAAA', 'javascript:alert(1)', '//files.example.com/a.png', 'https://', 'https://files.example.com/é.png', 'https://files.example.com/a\tb', `https://files.example.com/${'a'.repeat(URL_LEAF_MAX_CHARS)}`]) {
      expect(wholeAddress(no), no).toBeNull()
    }
    expect(wholeAddress(A)?.hostname).toBe('files.example.com')
    expect(wholeAddress(`https://files.example.com/${'a'.repeat(URL_LEAF_MAX_CHARS - 26)}`)).not.toBeNull()
  })

  it('walks a very deep result without recursion and stops at the most leaves it gives', () => {
    let deep: unknown = { full_url: A }
    for (let i = 0; i < 20_000; i++) deep = [deep]
    expect(rawOf({ texts: [], structuredContent: deep })).toEqual([['full_url', A]])
    const many = Array.from({ length: URL_LEAF_MAX + 50 }, (_, i) => `https://files.example.com/${i}.png`)
    const got = urlLeaves({ texts: [], structuredContent: { full_urls: many } })
    expect(got.map(l => l.raw)).toEqual(many.slice(0, URL_LEAF_MAX))
    expect(urlLeaves({ texts: [], structuredContent: { full_urls: many } }, 3).map(l => l.raw)).toEqual(many.slice(0, 3))
  })
})

// Any JSON value, with words that never hold a whole address of their own.
const word = fc.string({ maxLength: 12 }).filter(s => wholeAddress(s) === null && !/^\s*[[{"]/.test(s))
const key = fc.string({ minLength: 1, maxLength: 8 }).filter(k => k !== '__proto__')
const address = fc.tuple(fc.constantFrom('files.example.com', 'cdn.example.net'), fc.array(fc.stringMatching(/^[a-z0-9._-]{1,8}$/), { minLength: 1, maxLength: 3 }), fc.option(fc.stringMatching(/^[a-zA-Z0-9%=&-]{1,24}$/), { nil: null }))
  .map(([host, path, query]) => `https://${host}/${path.join('/')}${query === null ? '' : `?${query}`}`)

/** A JSON tree and the addresses planted in it as whole values, each with the key that holds it, in document order. */
const planted = fc.letrec<{ tree: { v: unknown; found: [string | null, string][] } }>(tie => ({
  tree: fc.oneof(
    { depthSize: 'small', maxDepth: 5 },
    address.map(a => ({ v: a as unknown, found: [[null, a]] as [string | null, string][] })),
    fc.oneof(word, fc.integer(), fc.boolean(), fc.constant(null)).map(v => ({ v: v as unknown, found: [] })),
    // Prose around an address is never a leaf.
    fc.tuple(address, word.filter(w => w.length > 0)).map(([a, w]) => ({ v: `${w} ${a}` as unknown, found: [] })),
    fc.array(tie('tree'), { maxLength: 4 }).map(items => ({ v: items.map(i => i.v) as unknown, found: items.flatMap(i => i.found) })),
    fc.uniqueArray(fc.tuple(key, tie('tree')), { maxLength: 4, selector: ([k]) => k }).map(entries => ({
      v: Object.fromEntries(entries.map(([k, t]) => [k, t.v])) as unknown,
      // A direct string value, and a list's items, take this key; anything deeper keeps its own.
      found: entries.flatMap(([k, t]) => t.found.map(([inner, a]): [string | null, string] => [inner ?? k, a])),
    })),
  ),
}))

/** What the walk gives for those plants: each (key, address) once, first sighting first. */
const once = (found: [string | null, string][]) => found.filter(([k, a], i) => found.findIndex(([k2, a2]) => k2 === k && a2 === a) === i)

describe('urlLeaves: properties', () => {
  it.prop([planted.tree])('finds exactly the whole-value addresses, each under the key that holds it', ({ v, found }) => {
    const expected = once(found.map(([k, a]): [string | null, string] => [k ?? 'root', a]))
    // Compared without order: a JS object moves integer-like keys ahead of the rest (the fixed cases above check order).
    const sorted = (pairs: (string | null)[][]) => pairs.map(p => JSON.stringify(p)).sort()
    expect(sorted(rawOf({ texts: [], structuredContent: { root: v } }))).toEqual(sorted(expected))
  })

  it.prop([planted.tree])('reads the same leaves from the text form, from both forms at once, and from the tree wrapped in a JSON string', ({ v }) => {
    const doc = { root: v }
    const direct = rawOf({ texts: [], structuredContent: doc })
    expect(rawOf({ texts: [JSON.stringify(doc)] })).toEqual(direct)
    expect(rawOf({ texts: [JSON.stringify(doc)], structuredContent: doc })).toEqual(direct)
    expect(rawOf({ texts: [], structuredContent: { root: JSON.stringify(v) } })).toEqual(direct)
  })

  it.prop([fc.array(fc.string(), { maxLength: 4 }), fc.jsonValue()])('never throws, and every leaf is its own whole https address', (texts, structured) => {
    for (const leaf of urlLeaves({ texts, structuredContent: structured })) {
      expect(leaf.url.protocol).toBe('https:')
      expect(wholeAddress(leaf.raw)?.href).toBe(leaf.url.href)
    }
  })
})
