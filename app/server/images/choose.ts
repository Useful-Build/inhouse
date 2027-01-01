// The agent's choice of its answer's results (`show_images`), made once the last picture is there: the pictures it names are
// the answer's results, in its order, and the other pictures it made are drafts. Only this answer's own files can be named.
//
// A picture the agent saved in `outputs/` is on its disk until the run ends. The runner sends each one the call names just
// before it (runner/src/session/make-image.ts). The chat's own agent object saves those and marks them all in one write, if the
// turn still runs (`chooseImages`, core-ingest.ts), and tells the chat once: no file of it has its own `file` event, and a
// Stop that came first leaves nothing.
import type { ImagesChosen } from '../do/brand-agent/ports.ts'
import type { EgressRpc } from '../egress/deps.ts'
import type { FileStore, StoredFile } from '../files-io/store.ts'
import { safeError } from '../safe-error.ts'
import type { ImageRun } from './make.ts'
import { isTurned, pixelSize, type PixelSize } from './size.ts'

export interface ChooseDeps {
  files: Pick<FileStore, 'turnFileAt' | 'turnFileById' | 'readBytes'>
  rpc: Pick<EgressRpc, 'chooseImages'>
  log(entry: Record<string, unknown>): void
}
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
export async function chooseImages({ chatId, turnId }: Pick<ImageRun, 'chatId' | 'turnId'>, images: readonly string[], d: ChooseDeps): Promise<ImagesChosen | ChoiceRefused> {
  const found = await Promise.all(images.map(async ref => ({ ref, file: ref.startsWith('outputs/') ? await d.files.turnFileAt(chatId, turnId, ref) : await d.files.turnFileById(chatId, turnId, ref) })))
  const missing = found.filter(f => f.file === null)
  if (missing.length > 0) return { refused: 'not_found', images: missing.map(f => f.ref) }
  const files = found.map(f => ({ ref: f.ref, file: f.file! }))
  const other = files.filter(f => !f.file.contentType.startsWith('image/'))
  if (other.length > 0) return { refused: 'not_a_picture', images: other.map(f => f.ref) }
  // By path: a file sent again for this call has another row until it's saved, and an older one of its path makes way for it.
  const paths = files.map(f => f.file.path)
  const again = files.filter((f, i) => paths.indexOf(f.file.path) < i)
  if (again.length > 0) return { refused: 'twice', images: again.map(f => f.ref) }
  return d.rpc.chooseImages(turnId, await Promise.all(files.map(async ({ file }) => ({ path: file.path, sha256: file.sha256, size: await sizeOf(file, d) }))))
}
