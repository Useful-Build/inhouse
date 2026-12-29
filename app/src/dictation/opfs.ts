// The browser's own file storage as the `Folder` the model store writes to. For a worker: only there can a file be
// written in place.
import type { Folder } from './model-files.ts'

const ROOT = 'dictation'

/** In every browser's workers, but only in TypeScript's worker library, which the app's program doesn't load. */
interface WritableInPlace {
  createSyncAccessHandle(): Promise<{ write(bytes: Uint8Array, options: { at: number }): number; truncate(size: number): void; flush(): void; close(): void }>
}
const missing = (e: unknown): boolean => e instanceof DOMException && e.name === 'NotFoundError'

/** The folder of one version of the model. */
export async function openFolder(version: string): Promise<Folder> {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true })
  const dir = await root.getDirectoryHandle(version, { create: true })
  return {
    async size(name) {
      try {
        return (await (await dir.getFileHandle(name)).getFile()).size
      } catch (e) {
        if (missing(e)) return 0
        throw e
      }
    },
    async open(name) {
      const handle = await dir.getFileHandle(name, { create: true }) as unknown as WritableInPlace
      const file = await handle.createSyncAccessHandle()
      return {
        write(bytes, at) {
          // A full disk can write part of it and say so only by the count.
          if (file.write(bytes, { at }) !== bytes.length) throw new DOMException('The file could not be written whole', 'QuotaExceededError')
        },
        truncate: size => file.truncate(size),
        close: () => { file.flush(); file.close() },
      }
    },
    read: async name => (await dir.getFileHandle(name)).getFile(),
    async remove(name) {
      try {
        await dir.removeEntry(name)
      } catch (e) {
        if (!missing(e)) throw e
      }
    },
  }
}

/** Deletes every version but `keep`. Null deletes them all. */
export async function removeVersions(keep: string | null): Promise<void> {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true })
  const names: string[] = []
  for await (const name of root.keys()) if (name !== keep) names.push(name)
  for (const name of names) await root.removeEntry(name, { recursive: true })
}
