// The in-memory R2 the store's properties run on, held to the real one: were it to list, tag or page objects another way,
// those properties would prove the store over a bucket that doesn't exist.
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { memoryBucket } from './memory-bucket.ts'

it('lists, pages, tags, overwrites and deletes as R2 does', async () => {
  const prefix = 'memory-bucket/m/'
  const answers = async (bucket: R2Bucket) => {
    const seen: unknown[] = []
    const look = async (o: R2ListOptions) => {
      const page = await bucket.list(o)
      seen.push({ truncated: page.truncated, objects: page.objects.map(x => [x.key, x.etag, x.size]) })
      return page.truncated ? page.cursor : undefined
    }
    await look({ prefix })
    // Written out of order, one name inside another's folder, one beside the prefix, one with bytes past ASCII.
    for (const [name, text] of [['3', '[3]'], ['1', '[1]'], ['c/2', '[2]'], ['10', '["é"]']]) await bucket.put(`${prefix}${name}.json`, text!)
    await bucket.put('memory-bucket/s/1.json', '[]')
    await look({ prefix })
    const cursor = await look({ prefix, limit: 3 })
    await look({ prefix, limit: 3, cursor })
    await bucket.put(`${prefix}1.json`, '["again"]')
    await bucket.delete(`${prefix}3.json`)
    await bucket.delete([`${prefix}c/2.json`, `${prefix}never.json`])
    await look({ prefix })
    for (const name of ['1', '3', '10']) {
      const o = await bucket.get(`${prefix}${name}.json`)
      seen.push(o === null ? null : [o.key, o.etag, o.size, await o.text()])
    }
    seen.push(await bucket.put(`${prefix}bad.json`, '[]', { sha256: '0'.repeat(64) }).then(() => 'stored', () => 'refused'))
    await look({ prefix })
    return seen
  }
  expect(await answers(memoryBucket())).toEqual(await answers(env.FILES))
})
