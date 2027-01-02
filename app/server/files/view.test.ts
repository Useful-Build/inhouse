// A Library row as its viewer sees it: which rows carry an address the screen draws or plays. Ways it could fail:
// - a video row carries no address (the viewer shows a still face) or isn't marked as one (the grid draws it as a picture);
// - a deleted video still carries its address, so the trash can play a withdrawn file;
// - a picture is marked as media, or loses its address.
import { describe, expect, it } from 'vitest'
import { libraryFile } from './view.ts'
import type { LibraryRow } from './store.ts'

const row = (over: Partial<LibraryRow>): LibraryRow => ({
  source: 'upload', id: 'u_1', name: 'clip.mp4', content_type: 'video/mp4', bytes: 2048, at_ms: Date.UTC(2026, 10, 3, 9, 0), r2_key: 'k',
  chat_id: null, owner_id: null, chat_title: null, chat_deleted: null, routine_name: null, created_by: 'm_1', person_name: 'Ada', sha256: 'a'.repeat(64), rev: 1, deleted_at_ms: null, ...over,
})

describe('libraryFile: pictures and videos', () => {
  it.each([['video/mp4', 'MP4'], ['video/webm', 'WEBM']])('a %s row is media that plays from its download', (content_type, type) => {
    const f = libraryFile(row({ content_type }), 'm_1', undefined)
    expect(f).toMatchObject({ kind: 'media', type, media: 'video', src: '/api/library/u_1/download' })
    expect(f.alt).toBeUndefined()
  })
  it('a deleted video carries no address and no media mark', () => {
    const f = libraryFile(row({ deleted_at_ms: 1 }), 'm_1', undefined)
    expect(f.kind).toBe('media')
    expect(f.src).toBeUndefined()
    expect(f.media).toBeUndefined()
  })
  it('a picture keeps its address and is not media; an SVG reads from its preview', () => {
    const png = libraryFile(row({ name: 'a.png', content_type: 'image/png' }), 'm_1', undefined)
    expect(png).toMatchObject({ kind: 'images', src: '/api/library/u_1/download' })
    expect(png.media).toBeUndefined()
    expect(libraryFile(row({ name: 'a.svg', content_type: 'image/svg+xml' }), 'm_1', undefined).src).toBe('/api/library/u_1/preview')
  })
  it('a type outside the table stays a plain file with no address', () => {
    const f = libraryFile(row({ name: 'a.mov', content_type: 'video/quicktime' }), 'm_1', undefined)
    expect(f).toMatchObject({ kind: 'other', type: 'FILE' })
    expect(f.src).toBeUndefined()
  })
})
