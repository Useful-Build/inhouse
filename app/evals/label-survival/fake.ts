// The dry run's target: the real request, download and bookkeeping code, with a made-up OpenRouter behind it that answers
// with the first photo it was sent. The reader and the judge are made up too, so nothing is spent and it runs anywhere.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { z } from 'zod'
import { photoOf, PRODUCTS, type Product } from './cases.ts'
import { openRouterMaker } from './openrouter.ts'
import type { Target } from './runner.ts'

const SentSchema = z.object({ model: z.string(), prompt: z.string(), input_references: z.array(z.object({ image_url: z.object({ url: z.string() }) })).min(1) })
const COST_USD = 0.01
/** After a JPEG's end, where no viewer looks: which products the made-up picture shows. */
const MARK = '\nlabel-survival:'

/** `keeps`: every label comes back as it was. `breaks`: every one loses a letter and its logo. */
export function fakeTarget(script: 'keeps' | 'breaks'): Target {
  const photos = PRODUCTS.map(p => ({ id: p.id, bytes: readFileSync(photoOf(p)) }))
  const pictures = new Map<string, Uint8Array>()
  const fetcher: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (init?.method !== 'POST') return new Response(new Blob([new Uint8Array(pictures.get(url)!)]))
    const sent = SentSchema.parse(JSON.parse(String(init.body)))
    const shown = sent.input_references.map(r => photos.find(p => p.bytes.equals(Buffer.from(r.image_url.url.split(',')[1]!, 'base64')))!)
    const address = `https://pictures.invalid/${pictures.size + 1}`
    pictures.set(address, Buffer.concat([shown[0]!.bytes, Buffer.from(MARK + shown.map(p => p.id).join(','))]))
    return Response.json({ data: [{ url: address }], usage: { cost: COST_USD } })
  }
  const shownIn = (picture: string): readonly Product[] => {
    const own = PRODUCTS.filter(p => `${p.id}.jpg` === basename(picture))
    if (own.length > 0) return own
    const bytes = readFileSync(picture)
    const ids = bytes.subarray(bytes.lastIndexOf(MARK) + MARK.length).toString().split(',')
    return PRODUCTS.filter(p => ids.includes(p.id))
  }
  const misread = (line: string) => (script === 'breaks' ? `${line.slice(0, 1)}${line.slice(2)}` : line)
  return {
    name: 'fake',
    make: openRouterMaker('no-key', fetcher),
    read: async picture => {
      const own = PRODUCTS.some(p => `${p.id}.jpg` === basename(picture))
      return shownIn(picture).flatMap(p => p.lines.map(l => ({ text: own ? l : misread(l), ground: [240, 235, 220] as const })))
    },
    judge: async () => ({ usd: 0, verdict: script === 'keeps' ? { words: 'same', logo: 'same', colours: 'same', shape: 'same', why: 'No difference.' } : { words: 'changed', logo: 'changed', colours: 'same', shape: 'same', why: 'The logo is another mark.' } }),
    small: async () => {},
  }
}
