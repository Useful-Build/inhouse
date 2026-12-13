// The side panel's read started by the press that opens it. Ways it could break, written first:
//  - the press starts no read, so the view still reads only once its chunks have loaded;
//  - the view reads the file a second time instead of taking the press's read, or takes it twice (a Try again gets the
//    old failure back), or takes one that failed before it opened (an old failure for a new view);
//  - a press reads a file the panel doesn't read whole (a page, a deck's slides, a PDF over the cap), or reads one file
//    twice for a pointer down and its click;
//  - a press on one file hands its read to another file's view;
//  - the click after a mouse press, run once its view has taken the press's read, starts a second read of the file;
//  - a read that never answers (the press's, handed over, or the view's own) leaves the panel on "Loading…" forever.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PANEL_READ_DEADLINE_MS } from './limits'

const fake = vi.hoisted(() => ({ downloadFile: vi.fn() }))
vi.mock('../../../agent', () => ({ agent: { downloadFile: fake.downloadFile } }))
// The views' chunks: only that they are asked for, not what they hold.
vi.mock('./SidePanel', () => ({}))
vi.mock('./Workbook', () => ({}))
vi.mock('./PdfView', () => ({}))
vi.mock('./TextView', () => ({}))
const { default: source } = await import('./early-read.ts?raw')

const file = (o: Partial<{ fileId: string; contentType: string; bytes: number; previewPages: number }> = {}) =>
  ({ fileId: 'f_1', contentType: 'text/csv', bytes: 1024, ...o })

/** The module as the file card uses it (FileChip's `warm`): the card finds the panel's kind and hands over the download. */
async function load() {
  vi.resetModules()
  const { panelKindOf } = await import('../../../state/side-panel')
  const early = await import('./early-read')
  const { panelDownload } = await import('./download')
  const startPanel = (f: ReturnType<typeof file>) => {
    const kind = panelKindOf(f)
    if (kind !== null) early.startPanel({ fileId: f.fileId, bytes: f.bytes, kind }, id => fake.downloadFile(id))
  }
  return { startPanel, panelDownload }
}

beforeEach(() => {
  fake.downloadFile.mockReset()
  let n = 0
  fake.downloadFile.mockImplementation(() => Promise.resolve({ blob: new Blob([`read ${++n}`]), name: null }))
})

afterEach(() => { vi.useRealTimers() })

describe('startPanel and panelDownload', () => {
  it("imports nothing Today's first load holds (it is loaded on a press; an import of the agent split it into a chunk of its own)", () => {
    const imports = [...source.matchAll(/^import (?!type )[^\n]*from '([^']+)'/gm)].map(m => m[1])
    expect(imports).toEqual(['./limits'])
  })

  it("a press starts the file's read once; its view takes it once, and a later read (Try again) is a new one", async () => {
    const { startPanel, panelDownload } = await load()
    startPanel(file())
    startPanel(file())
    expect(fake.downloadFile).toHaveBeenCalledTimes(1)
    expect(await (await panelDownload('f_1')).blob.text()).toBe('read 1')
    expect(fake.downloadFile).toHaveBeenCalledTimes(1)
    expect(await (await panelDownload('f_1')).blob.text()).toBe('read 2')
  })

  it("another file's view never takes the press's read", async () => {
    const { startPanel, panelDownload } = await load()
    startPanel(file({ fileId: 'f_1' }))
    expect(await (await panelDownload('f_2')).blob.text()).toBe('read 2')
    expect(fake.downloadFile).toHaveBeenLastCalledWith('f_2')
    expect(await (await panelDownload('f_1')).blob.text()).toBe('read 1')
  })

  it('reads ahead what a view reads whole, and nothing else', async () => {
    const { startPanel } = await load()
    for (const contentType of ['text/markdown', 'application/json', 'text/plain', 'application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']) {
      fake.downloadFile.mockClear()
      startPanel(file({ fileId: contentType, contentType }))
      expect(fake.downloadFile, contentType).toHaveBeenCalledWith(contentType)
    }
    fake.downloadFile.mockClear()
    startPanel(file({ fileId: 'page', contentType: 'text/html' }))
    startPanel(file({ fileId: 'deck', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', previewPages: 3 }))
    startPanel(file({ fileId: 'big', contentType: 'application/pdf', bytes: 64 * 1024 * 1024 }))
    startPanel(file({ fileId: 'doc', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
    expect(fake.downloadFile).not.toHaveBeenCalled()
  })

  it("a press's read taken before it fails gives its view the failure", async () => {
    const { startPanel, panelDownload } = await load()
    fake.downloadFile.mockImplementationOnce(() => Promise.reject(new Error('offline')))
    startPanel(file())
    // Taken before it failed: its view gets the failure.
    const taken = panelDownload('f_1')
    await expect(taken).rejects.toThrow('offline')
  })

  it("a press's read that fails untaken raises nothing and is dropped: the next view of the file reads it afresh", async () => {
    const { startPanel, panelDownload } = await load()
    fake.downloadFile.mockImplementationOnce(() => Promise.reject(new Error('offline')))
    startPanel(file())
    await new Promise(r => setTimeout(r, 0))
    // The failed read was the first call; the counting reads start at 1.
    expect(await (await panelDownload('f_1')).blob.text()).toBe('read 1')
    expect(fake.downloadFile).toHaveBeenCalledTimes(2)
  })

  it("the click after a mouse press, once the view took the press's read, starts no second read; Try again still reads afresh", async () => {
    const { startPanel, panelDownload } = await load()
    // The press (pointer down) starts the read; the click opens the panel, whose view takes it before the click's own
    // start runs (a dynamic import's answer comes after React's render of the click).
    startPanel(file())
    expect(await (await panelDownload('f_1')).blob.text()).toBe('read 1')
    startPanel(file())
    expect(fake.downloadFile).toHaveBeenCalledTimes(1)
    expect(await (await panelDownload('f_1')).blob.text()).toBe('read 2')
    // A press on another file, then this one again, reads it ahead again.
    startPanel(file({ fileId: 'f_2' }))
    startPanel(file())
    expect(fake.downloadFile).toHaveBeenLastCalledWith('f_1')
    expect(fake.downloadFile).toHaveBeenCalledTimes(4)
  })

  it("a press's read that never answers fails at the deadline, counted from the press, not from when the view took it", async () => {
    const { startPanel, panelDownload } = await load()
    vi.useFakeTimers()
    fake.downloadFile.mockImplementation(() => new Promise(() => {}))
    startPanel(file())
    await vi.advanceTimersByTimeAsync(PANEL_READ_DEADLINE_MS - 1000)
    const taken = panelDownload('f_1')
    const seen = expect(taken).rejects.toThrow("didn't answer")
    await vi.advanceTimersByTimeAsync(1000)
    await seen
  })

  it("a view's own read that never answers fails at the deadline, and is told as the view's failure", async () => {
    const { panelDownload } = await load()
    vi.useFakeTimers()
    fake.downloadFile.mockImplementation(() => new Promise(() => {}))
    const read = panelDownload('f_1')
    let settled = false
    read.catch(() => undefined).finally(() => { settled = true })
    await vi.advanceTimersByTimeAsync(PANEL_READ_DEADLINE_MS - 1)
    expect(settled).toBe(false)
    const seen = expect(read).rejects.toThrow("didn't answer")
    await vi.advanceTimersByTimeAsync(1)
    await seen
  })

  it("a press's read that never answers and is never taken is dropped at the deadline: the next view reads afresh", async () => {
    const { startPanel, panelDownload } = await load()
    vi.useFakeTimers()
    fake.downloadFile.mockImplementationOnce(() => new Promise(() => {}))
    startPanel(file())
    await vi.advanceTimersByTimeAsync(PANEL_READ_DEADLINE_MS)
    expect(await (await panelDownload('f_1')).blob.text()).toBe('read 1')
    expect(fake.downloadFile).toHaveBeenCalledTimes(2)
  })
})
