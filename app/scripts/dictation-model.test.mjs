import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { copyModel, FILES, r2Bucket } from './dictation-model.mjs'
import { DICTATION_MODEL_VERSION } from '../shared/dictation/model.ts'

const bytes = text => new TextEncoder().encode(text)
const file = text => ({ source: `from/${text}`, bytes: text.length, sha256: createHash('sha256').update(text).digest('hex') })
const files = { a: file('one'), b: file('three') }
const key = name => `dictation-model/${DICTATION_MODEL_VERSION}/${name}`
const source = async url => new Response(bytes(url.pathname.split('/').at(-1)))
const bucketOf = sizes => ({ sizes: async () => new Map(sizes), put: vi.fn(async () => {}) })
const quiet = { files, download: source, log: () => {} }

describe('copyModel', () => {
  it('copies what is missing, or the wrong length, and skips the rest', async () => {
    const bucket = bucketOf([[key('a'), 3], [key('b'), 2]])
    expect(await copyModel(bucket, quiet)).toEqual([key('b')])
    expect(bucket.put).toHaveBeenCalledExactlyOnceWith(key('b'), bytes('three'))
  })
  it('stores nothing that does not match its hash', async () => {
    const bucket = bucketOf([])
    await expect(copyModel(bucket, { ...quiet, download: async () => new Response(bytes('two')) })).rejects.toThrow('expected 3')
    expect(bucket.put).not.toHaveBeenCalled()
  })
  it('stops when the source refuses', async () => {
    await expect(copyModel(bucketOf([]), { ...quiet, download: async () => new Response(null, { status: 404 }) })).rejects.toThrow('answered 404')
  })
  it('carries the licence and the notice', () => {
    expect(Object.keys(FILES)).toEqual(expect.arrayContaining(['LICENSE', 'NOTICE.md']))
  })
})

describe('r2Bucket', () => {
  it('reads every page of the listing, and keeps the slashes of a key', async () => {
    const asked = []
    const call = async (url, init) => {
      asked.push([init.method ?? 'GET', url])
      if (init.method === 'PUT') return Response.json({ success: true, result: {} })
      return url.includes('cursor=next')
        ? Response.json({ success: true, result: [{ key: 'p/b', size: '5' }], result_info: { is_truncated: false } })
        : Response.json({ success: true, result: [{ key: 'p/a', size: 3 }], result_info: { is_truncated: true, cursor: 'next' } })
    }
    const bucket = r2Bucket({ accountId: 'acct', token: 't', name: 'files', call })
    expect([...await bucket.sizes('p/')]).toEqual([['p/a', 3], ['p/b', 5]])
    await bucket.put('p/a b', bytes('x'))
    expect(asked.at(-1)).toEqual(['PUT', 'https://api.cloudflare.com/client/v4/accounts/acct/r2/buckets/files/objects/p/a%20b'])
  })
  it('fails loud on a refusal', async () => {
    const bucket = r2Bucket({ accountId: 'a', token: 't', name: 'b', call: async () => Response.json({ success: false, errors: [{ message: 'no such bucket' }] }, { status: 404 }) })
    await expect(bucket.sizes('')).rejects.toThrow('no such bucket')
  })
})
