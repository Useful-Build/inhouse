// The demo's image making: the pictures an answer makes (mock-script.ts `IMAGES_ASK`), told as the server tells them.
import type { ChatEvent, TurnFile } from '../../shared/contract/runs'
import type { ImageNotMade } from '../../shared/contract/images'
import { rivieraFiles } from './demo-files'

/** `make` pictures of call `call`, coming in `order` (by place); the place in `missed` fails instead. */
export interface DemoImages { call: number; make: number; order: readonly number[]; missed?: { n: number; why: ImageNotMade } }

/** One picture after another. */
const IMAGE_MS = 1200

export async function playImages(turnId: string, images: DemoImages | undefined, h: { pause: (ms: number) => Promise<void>; over: () => boolean; emit: (e: ChatEvent) => void; save: (f: TurnFile) => void }): Promise<void> {
  if (images === undefined || h.over()) return
  const files = rivieraFiles(images.call, images.make)
  const { call, width, height } = files[0]!.image
  const shown = { type: 'images' as const, turnId, call, count: files.length, width, height }
  h.emit({ ...shown, notMade: [] })
  for (const n of images.order) {
    await h.pause(IMAGE_MS)
    if (h.over()) return
    if (images.missed?.n === n) { h.emit({ ...shown, notMade: [{ ...images.missed, name: files[n - 1]!.name.replace(/\.\w+$/, '') }] }); continue }
    const { fileId, name, bytes, contentType, image } = files[n - 1]!
    const saved: TurnFile = { turnId, fileId, name, bytes, contentType, image }
    h.save(saved)
    h.emit({ type: 'file', ...saved })
  }
}
