// The demo's image making: the pictures an answer makes (mock-script.ts `IMAGES_ASK`), told as the server tells them.
import type { RunFrame } from './types'
import type { ChatEvent, TurnFile } from '../../shared/contract/runs'
import type { CallImages, ImageNotMade } from '../../shared/contract/images'
import { rivieraFiles } from './demo-files'

/**
 * `make` pictures of call `call`, coming in `order` (by place); the place in `missed` fails instead. `then`: the tools the
 * answer calls after them, for the file its pictures go in (a page, a PDF, a deck). `forFile`: the call says they are
 * material for that file, as the product's call can say, so each is a draft from the start. `next`: another call after this one. `chosen`: the agent ends by
 * choosing these of all its calls' pictures as the results, by call and place, in this order; the rest are drafts.
 */
export interface DemoImages { call: number; make: number; order: readonly number[]; missed?: { n: number; why: ImageNotMade }; then?: readonly string[]; forFile?: true; next?: DemoImages; chosen?: readonly (readonly [call: number, n: number])[] }

/** One picture after another. */
const IMAGE_MS = 1200
/** The model thinking before it chooses, and before it writes. */
const CHOOSE_MS = 1800
/** The model writing a file's call: long, with nothing stored until its step is whole. */
const FILE_CALL_MS = 2400

/** A stored turn's image calls as they last stood, as its steps summary keeps them: a reload still says which picture didn't come. */
export function imagesSaid(frames: readonly RunFrame[] | undefined, turnId: string): { images?: CallImages[] } {
  const calls = new Map<string, CallImages>()
  for (const { event } of frames ?? []) if (event.type === 'images' && event.turnId === turnId) { const { type: _, turnId: _t, ...call } = event; calls.set(call.call, call) }
  return calls.size === 0 ? {} : { images: [...calls.values()] }
}

export async function playImages(turnId: string, images: DemoImages | undefined, h: { pause: (ms: number) => Promise<void>; over: () => boolean; emit: (e: ChatEvent) => void; saved: (change: (files: readonly TurnFile[]) => TurnFile[]) => void; step: (tool: string) => void; think: () => void }): Promise<void> {
  if (images === undefined || h.over()) return
  const files = rivieraFiles(images.call, images.make)
  const { call, width, height } = files[0]!.image
  const shown = { type: 'images' as const, turnId, call, count: files.length, width, height, ...(images.forFile === true ? { forFile: true as const } : {}) }
  h.emit({ ...shown, notMade: [] })
  for (const n of images.order) {
    await h.pause(IMAGE_MS)
    if (h.over()) return
    if (images.missed?.n === n) { h.emit({ ...shown, notMade: [{ ...images.missed, name: files[n - 1]!.name.replace(/\.\w+$/, '') }] }); continue }
    const { fileId, name, bytes, contentType, image } = files[n - 1]!
    const saved: TurnFile = { turnId, fileId, name, bytes, contentType, image, ...(images.forFile === true ? { pick: 0 } : {}) }
    h.saved(all => [...all, saved])
    h.emit({ type: 'file', ...saved })
  }
  if (images.next !== undefined) {
    h.step('mcp__inhouse__make_image')
    await playImages(turnId, images.next, h)
  }
  if (images.chosen !== undefined) {
    await h.pause(CHOOSE_MS)
    if (h.over()) return
    h.step('mcp__inhouse__show_images')
    await h.pause(CHOOSE_MS)
    if (h.over()) return
    const place = (f: TurnFile) => images.chosen!.findIndex(([of, n]) => f.image?.call === `demo_${of}` && f.image.n === n) + 1
    const made: TurnFile[] = []
    h.saved(all => all.map(f => {
      if (f.turnId !== turnId) return f
      made.push({ ...f, pick: place(f) })
      return made.at(-1)!
    }))
    h.emit({ type: 'images.chosen', turnId, results: made.filter(f => f.pick! > 0).sort((a, b) => a.pick! - b.pick!), drafts: made.filter(f => f.pick === 0).map(f => f.fileId) })
    h.think()
    await h.pause(CHOOSE_MS)
    if (h.over()) return
  }
  for (const tool of images.then ?? []) {
    await h.pause(FILE_CALL_MS)
    if (h.over()) return
    h.step(tool)
    // The call itself runs for a moment: its step shows before what follows.
    await h.pause(IMAGE_MS)
    if (h.over()) return
  }
}
