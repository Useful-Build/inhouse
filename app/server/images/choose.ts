// The agent's choice of its answer's results (`show_images`), made once the last picture is there: the pictures it names are
// the answer's results, in its order, and the other pictures it made are drafts. Only this answer's own files can be named.
//
// A picture the agent saved in `outputs/` is on its disk until the run ends. The runner sends each one the call names just
// before it (runner/src/session/make-image.ts), and it's saved here, without its own `file` event: every result has to be
// there before the chat changes, and then it changes once.
import type { ChatFile } from '../do/brand-agent/ports.ts'
import type { EgressRpc } from '../egress/deps.ts'
import type { FileStore, StoredFile } from '../files-io/store.ts'
import { safeError } from '../safe-error.ts'
import type { ImageRun } from './make.ts'
import { isTurned, pixelSize, type PixelSize } from './size.ts'

export interface ChooseDeps {
  files: Pick<FileStore, 'turnFileAt' | 'turnFileById' | 'confirm' | 'readBytes' | 'choose' | 'chosenOf'>
  rpc: Pick<EgressRpc, 'imagesChosen'>
  now(): number
  log(entry: Record<string, unknown>): void
}
export type ImagesChosen = { results: Pick<ChatFile, 'id' | 'name'>[]; drafts: number }
export type ChoiceRefused =
  /** `not_found`: not a file of this answer. `twice`: the same file named again, by its id or its path. */
  | { refused: 'not_found' | 'not_a_picture' | 'twice'; images: string[] }
  | { refused: 'stopped' }

/** Enough of a picture to hold its size: a JPEG's comes after its colour profile and its notes. */
const HEADER_BYTES = 256 * 1024

/** A picture's size from its header, for the chat to keep its shape before it loads; null when it can't tell, or the picture is shown turned. */
async function sizeOf(f: StoredFile, d: ChooseDeps): Promise<PixelSize | null> {
  if (f.image !== undefined || f.pixels !== undefined) return null
  try {
    const body = await d.files.readBytes(f, { offset: 0, length: Math.min(f.bytes, HEADER_BYTES) })
    if (body === null) return null
    const bytes = new Uint8Array(await new Response(body).arrayBuffer())
    return isTurned(bytes) ? null : pixelSize(bytes)
  } catch (e) {
    // The choice stands without it.
    d.log({ event: 'image_size_unread', error: safeError(e) })
    return null
  }
}

/** `images`: each the file id of a picture of this answer, or the `outputs/` path of one the agent saved in it. */
export async function chooseImages({ chatId, turnId, signal }: ImageRun, images: readonly string[], d: ChooseDeps): Promise<ImagesChosen | ChoiceRefused> {
  const found = await Promise.all(images.map(async ref => ({ ref, file: ref.startsWith('outputs/') ? await d.files.turnFileAt(chatId, turnId, ref) : await d.files.turnFileById(chatId, turnId, ref) })))
  const missing = found.filter(f => f.file === null)
  if (missing.length > 0) return { refused: 'not_found', images: missing.map(f => f.ref) }
  const files = found.map(f => ({ ref: f.ref, file: f.file! }))
  const other = files.filter(f => !f.file.contentType.startsWith('image/'))
  if (other.length > 0) return { refused: 'not_a_picture', images: other.map(f => f.ref) }
  // By path and bytes: a file sent again for this call has another row until it's saved.
  const same = files.map(f => `${f.file.path} ${f.file.sha256}`)
  const again = files.filter((_, i) => same.indexOf(same[i]!) < i)
  if (again.length > 0) return { refused: 'twice', images: again.map(f => f.ref) }
  if (signal?.aborted) return { refused: 'stopped' }

  const saved = await Promise.all(files.map(({ file }) => d.files.confirm(chatId, turnId, file.path, file.sha256, d.now())))
  const gone = files.filter((_, i) => saved[i] === null)
  if (gone.length > 0) return { refused: 'not_found', images: gone.map(f => f.ref) }
  await d.files.choose(chatId, turnId, await Promise.all(saved.map(async f => ({ id: f!.id, size: await sizeOf(f!, d) }))))
  // False: the turn is over, and the next look at the chat reads the choice from its files.
  await d.rpc.imagesChosen(turnId)
  const chosen = await d.files.chosenOf(chatId, turnId)
  return { results: chosen.results.map(f => ({ id: f.id, name: f.name })), drafts: chosen.drafts.length }
}
