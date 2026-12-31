// Reads a picture's words back with read.swift (Apple's Vision), so a real run needs a Mac.
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { photoOf, PRODUCTS, type Product } from './cases.ts'
import { readLabel, type Seen } from './score.ts'

const run = promisify(execFile)
export type Reader = (picture: string) => Promise<Seen[]>

const SeenSchema = z.array(z.strictObject({ text: z.string(), ground: z.tuple([z.number(), z.number(), z.number()]) }))
export const visionReader: Reader = async picture => {
  const { stdout } = await run('swift', [fileURLToPath(new URL('./read.swift', import.meta.url)), picture], { timeout: 120_000 })
  return SeenSchema.parse(JSON.parse(stdout))
}

/** A small JPEG of a picture, for the repo: the full ones come to hundreds of megabytes a run. */
export async function smallCopy(from: string, to: string): Promise<void> {
  await run('sips', ['-Z', '800', '-s', 'format', 'jpeg', '-s', 'formatOptions', '60', from, '--out', to], { timeout: 60_000 })
}

/** What the reader sees on each product's own photo. A label it can't read there would fail every model, so that stops the run before it costs anything. */
export async function readPhotos(read: Reader, products: readonly Product[] = PRODUCTS): Promise<Map<string, Seen[]>> {
  const photos = new Map<string, Seen[]>()
  for (const p of products) {
    const seen = await read(photoOf(p))
    const lost = readLabel(p.lines, seen).lines.filter(l => !l.kept)
    if (lost.length > 0) throw new Error(`the reader misreads ${p.id}'s own photo: ${lost.map(l => `"${l.line}" as "${l.nearest ?? 'nothing'}"`).join(', ')}`)
    photos.set(p.id, seen)
  }
  return photos
}
