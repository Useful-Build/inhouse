// Route 195 on the test R2. Ways it can fail, written down first:
//  1. a name outside the list reaches R2 (another prefix's object, a path that climbs out);
//  2. a range answers the wrong bytes, or one past the end answers something a resumed download would append;
//  3. a file nobody copied to the account looks like a whole, empty one.
// Who may read it is the access matrix's (auth/matrix.test.ts).
import { env } from 'cloudflare:workers'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DICTATION_MODEL_FILES, DICTATION_MODEL_VERSION } from '../../shared/dictation/model.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { dictationModelKey } from '../db/r2-keys.ts'
import { openStores } from '../db/stores.ts'
import { personPrincipal } from '../db/test-support.ts'
import { getDictationModelFile } from './dictation-model.ts'

const NAME = 'bridge.onnx'
const { bytes, sha256 } = DICTATION_MODEL_FILES[NAME]
const KEY = dictationModelKey(DICTATION_MODEL_VERSION, NAME)
const BYTES = Uint8Array.from({ length: bytes }, (_, i) => (i * 7) % 256)

beforeAll(async () => { await env.FILES.put(KEY, BYTES) })
afterAll(async () => { await env.FILES.delete(KEY) })

const get = (file: string, headers: Record<string, string> = {}): Promise<Response> => {
  const c: ApiCtx = {
    request: new Request(`http://brand.localhost:8787/api/dictation/model/${encodeURIComponent(file)}`, { headers }),
    principal: personPrincipal('m_reader', 'member'), params: { file }, requestId: 'r-1', nowMs: 1_800_000_000_000, stores: openStores(env),
    access: { requireObject: () => { throw new Error('not a personal object') } },
  }
  return getDictationModelFile(c)
}
const bodyOf = async (r: Response) => new Uint8Array(await r.arrayBuffer())

describe('the dictation model route', () => {
  it('answers a whole file, with its hash as the ETag', async () => {
    const r = await get(NAME)
    expect(r.status).toBe(200)
    expect(r.headers.get('ETag')).toBe(`"${sha256}"`)
    expect(r.headers.get('Content-Length')).toBe(String(bytes))
    expect(await bodyOf(r)).toEqual(BYTES)
  })

  it('answers the rest of a file from a byte on, so a broken download carries on', async () => {
    const r = await get(NAME, { Range: 'bytes=5000-', 'If-Range': `"${sha256}"` })
    expect(r.status).toBe(206)
    expect(r.headers.get('Content-Range')).toBe(`bytes 5000-${bytes - 1}/${bytes}`)
    expect(await bodyOf(r)).toEqual(BYTES.subarray(5000))
  })

  it('refuses a range past the end', async () => {
    const r = await get(NAME, { Range: `bytes=${bytes}-` })
    expect(r.status).toBe(416)
    expect(r.headers.get('Content-Range')).toBe(`bytes */${bytes}`)
  })

  it.each(['nobody.bin', '', '../photos/x', 'constructor', 'encoder/model.onnx'])('has no file "%s"', async name => {
    expect((await get(name)).status).toBe(404)
  })

  it('says it is unavailable, and logs it, when the file was never copied to this account', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const r = await get('decoder.onnx')
    expect(r.status).toBe(503)
    expect(log).toHaveBeenCalledWith({ event: 'dictation_model_missing', requestId: 'r-1', file: 'decoder.onnx' })
    log.mockRestore()
  })
})
