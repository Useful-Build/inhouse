// @vitest-environment jsdom
// Where a panel view reads a file from. Ways it could break: a Library file asks the chat files route 41, which has no
// library upload, so the viewer shows "Couldn't load" for every real file.
import { afterEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ downloadFile: vi.fn(), fileDownloadUrl: vi.fn() }))
vi.mock('../../../agent', () => ({ agent: fake }))

const { panelDownload } = await import('./download')

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('panelDownload', () => {
  it('reads a Library file from its own download route, never the chat files route', async () => {
    fake.fileDownloadUrl.mockReturnValue('/api/library/f_1/download')
    const fetched = vi.fn(async () => new Response('sku,qty\nA,1\n', { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    const got = await panelDownload('f_1', 'library')
    expect(await got.blob.text()).toBe('sku,qty\nA,1\n')
    expect(fetched).toHaveBeenCalledWith('/api/library/f_1/download', { credentials: 'same-origin' })
    expect(fake.downloadFile).not.toHaveBeenCalled()
  })

  it("a Library file's failed read is a refusal, not an empty file", async () => {
    fake.fileDownloadUrl.mockReturnValue('/api/library/f_1/download')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    await expect(panelDownload('f_1', 'library')).rejects.toThrow('The Library answered 404 for a file.')
  })
})
