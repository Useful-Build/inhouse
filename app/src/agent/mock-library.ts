// The demo Library's files, checked as they load: bad sample data stops the load with a message instead of showing the
// wrong place or type. Only the Library shows them, so they are their own chunk, out of Today's first load
// (mock-data.ts `libraryReady`).
import libraryRaw from '@sample/library.json'
import { keepTimesTogether } from './clock'
import { libraryPlaces, sampleAt } from './data'
import type { LibraryFile, LibraryKind } from './types'

type RawFile = Omit<LibraryFile, 'at' | 'durationMs' | 'rev'> & { at: string; durationSeconds?: number }
const loadFiles = (): LibraryFile[] => {
  const raw = keepTimesTogether(libraryRaw).files as unknown as RawFile[]
  const kinds: LibraryKind[] = ['images', 'documents', 'code', 'media', 'other']
  const ids = new Set<string>()
  for (const p of libraryPlaces) {
    if (!p.id || !p.name || !p.icon) throw new Error(`Library data: a place needs id, name and icon (${JSON.stringify(p)}).`)
  }
  for (const f of raw) {
    for (const k of ['id', 'name', 'type', 'kind', 'place', 'from', 'by', 'size', 'at'] as const) {
      if (typeof f[k] !== 'string' || !f[k]) throw new Error(`Library data: file "${String(f.id)}" is missing "${k}".`)
    }
    if (!kinds.includes(f.kind)) throw new Error(`Library data: file "${f.id}" has an unknown kind "${f.kind}".`)
    if (!libraryPlaces.some(p => p.id === f.place)) throw new Error(`Library data: file "${f.id}" has an unknown place "${f.place}".`)
    // The Size sort reads it, so an unreadable size stops the app here rather than in a sort.
    if (!/^\d+(\.\d+)? (B|KB|MB|GB)$/.test(f.size)) throw new Error(`Library data: file "${f.id}" has an unreadable size "${f.size}".`)
    if (ids.has(f.id)) throw new Error(`Library data: the file id "${f.id}" is used twice.`)
    ids.add(f.id)
  }
  return raw.map(({ at, durationSeconds, ...f }): LibraryFile => ({
    ...f, rev: 1, at: sampleAt(`the file "${f.id}"`, at), ...(durationSeconds !== undefined ? { durationMs: durationSeconds * 1000 } : {}),
  }))
}
export const libraryFiles = loadFiles()
