// @vitest-environment jsdom
// Where a panel view reads a file from. Ways it could break: a Library file asks the chat files route 41, which has no
// library upload, so the viewer shows "Couldn't load" for every real file.
import { afterEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ downloadFile: vi.fn() }))
vi.mock('../../../agent', () => ({ agent: fake }))

const { panelDownload } = await import('./download')

afterEach(() => { vi.clearAllMocks() })

describe('panelDownload', () => {
  // The agent's read is what knows a lapsed sign-in: a plain fetch follows Access to its login page and reads that.
  it('reads a Library file from its own download route, never the chat files route', async () => {
    fake.downloadFile.mockResolvedValue({ blob: new Blob(['sku,qty\nA,1\n']), name: 'stock.csv' })
    const got = await panelDownload('f_1', 'library')
    expect(await got.blob.text()).toBe('sku,qty\nA,1\n')
    expect(fake.downloadFile).toHaveBeenCalledWith('f_1', { library: true })
  })

  it("a Library file's failed read is a refusal, not an empty file", async () => {
    fake.downloadFile.mockRejectedValue(new Error('gone'))
    await expect(panelDownload('f_1', 'library')).rejects.toThrow('gone')
  })
})
