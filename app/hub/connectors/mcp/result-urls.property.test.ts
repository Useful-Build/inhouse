// The walk over a tool's answer (result-urls.ts), against answers with addresses planted in them. Ways it could go
// wrong, written first:
//  1. an address inside a longer string reads as a value of its own;
//  2. one is missed because it sits deep, in a list, in JSON inside a string, or only in a text part;
//  3. its field is the wrong one, so a thumbnail's address is taken for the full file's;
//  4. the same data sent as structured content and as text reads differently from either alone;
//  5. an odd answer makes it throw, or gives something that isn't a whole https address.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { PATH_KEYS, RESULT_URLS_MAX, resultUrls, type UrlKey } from './result-urls'

const ROOT = 'root'
// Words that hold no address and no JSON of their own.
const word = fc.string({ maxLength: 12 }).filter(s => !/https:\/\/|^\s*[[{]/.test(s))
const key = fc.string({ minLength: 1, maxLength: 8 }).filter(k => k !== '__proto__')
const address = fc.tuple(fc.constantFrom('files.example.com', 'cdn.example.net'), fc.array(fc.stringMatching(/^[a-z0-9._-]{1,8}$/), { minLength: 1, maxLength: 3 }), fc.option(fc.stringMatching(/^[a-zA-Z0-9%=&-]{1,24}$/), { nil: null }))
  .map(([host, path, query]) => `https://${host}/${path.join('/')}${query === null ? '' : `?${query}`}`)

type Plant = [field: string | null, url: string]
/** A JSON tree and the addresses planted in it as whole values, each with the field that holds it. */
const planted = fc.letrec<{ tree: { v: unknown; found: Plant[] } }>(tie => ({
  tree: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    address.map(a => ({ v: a as unknown, found: [[null, a]] as Plant[] })),
    fc.oneof(word, fc.integer(), fc.boolean(), fc.constant(null)).map(v => ({ v: v as unknown, found: [] })),
    fc.tuple(address, word.filter(w => w.trim() !== '')).map(([a, w]) => ({ v: `${w} ${a}` as unknown, found: [] })),
    fc.array(tie('tree'), { maxLength: 4 }).map(items => ({ v: items.map(i => i.v) as unknown, found: items.flatMap(i => i.found) })),
    fc.uniqueArray(fc.tuple(key, tie('tree')), { maxLength: 4, selector: ([k]) => k }).map(entries => ({
      v: Object.fromEntries(entries.map(([k, t]) => [k, t.v])) as unknown,
      // A direct value and a list's items take this field; anything deeper keeps its own.
      found: entries.flatMap(([k, t]) => t.found.map(([inner, a]): Plant => [inner ?? k, a])),
    })),
  ),
})).tree.filter(t => new Set(t.found.map(([, a]) => a)).size <= RESULT_URLS_MAX)

/** Each (field, address) once, without order: a JS object moves integer-like keys ahead of the rest. */
const pairs = (found: Plant[]) => [...new Set(found.map(p => JSON.stringify(p)))].sort()
const read = (raw: unknown) => pairs(resultUrls(raw).flatMap(u => u.paths.flatMap((p): Plant[] => (p.length === 0 ? [] : [[p.at(-1)!.key, u.url]]))))

describe('resultUrls: properties', () => {
  it.prop([planted])('finds exactly the whole-value addresses, each under the fields that hold it (failures 1 to 3)', ({ v, found }) => {
    expect(read({ structuredContent: { [ROOT]: v } })).toEqual(pairs(found.map(([f, a]): Plant => [f ?? ROOT, a])))
  })

  it.prop([planted])('reads the same from the text form, from both forms at once, and from the tree wrapped in a JSON string (failures 2 and 4)', ({ v }) => {
    const doc = { [ROOT]: v }
    const text = { type: 'text', text: JSON.stringify(doc) }
    const direct = resultUrls({ structuredContent: doc })
    expect(resultUrls({ content: [text] })).toEqual(direct)
    expect(resultUrls({ content: [text], structuredContent: doc })).toEqual(direct)
    // Wrapped, each path goes on from the string's own key (the last keys kept, so two may become one).
    const under = (paths: UrlKey[][]) => [...new Map(paths.map(p => [{ key: 'outer', status: null }, ...p].slice(-PATH_KEYS)).map(p => [JSON.stringify(p), p])).values()]
    expect(resultUrls({ structuredContent: { outer: JSON.stringify(doc) } })).toEqual(direct.map(u => ({ url: u.url, paths: under(u.paths) })))
  })

  it.prop([fc.array(fc.string(), { maxLength: 4 }), fc.jsonValue()])('never throws, and gives only whole https addresses (failure 5)', (texts, structuredContent) => {
    for (const { url } of resultUrls({ content: texts.map(text => ({ type: 'text', text })), structuredContent })) expect(url).toMatch(/^https:\/\/\S+$/)
  })
})
