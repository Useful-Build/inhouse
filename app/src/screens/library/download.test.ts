// The Library's downloads. Ways it could fail, written down first: a link without `download` lets a 404 or a sign-in
// page replace the app (the browser navigates to it); one file's link stops the rest; a link drops the server's name; an
// ended sign-in saves its login page under the file's name; a refusal is silent; one missing file of several holds the rest.
import { describe, expect, test, vi } from 'vitest'
import { AgentError } from '../../agent/types'
import { downloadAll, downloadRefusal } from './download'
import type { DownloadLink } from './download'

describe('downloadAll', () => {
  test('every URL gets its own link with download set (empty: the server names the file), clicked once', () => {
    const made: (DownloadLink & { clicks: number })[] = []
    const link = () => { const a = { href: '', download: 'unset', rel: '', clicks: 0, click() { this.clicks++ } }; made.push(a); return a }
    downloadAll(['/api/library/f_a/download', '/api/library/f_b/download'], link)
    expect(made.map(a => [a.href, a.download, a.rel, a.clicks])).toEqual([
      ['/api/library/f_a/download', '', 'noopener', 1],
      ['/api/library/f_b/download', '', 'noopener', 1],
    ])
  })
})

describe('downloadRefusal', () => {
  const a = { id: 'f_a', name: 'a.csv' }, b = { id: 'f_b', name: 'b.csv' }
  const says = (code: ConstructorParameters<typeof AgentError>[0]) => vi.fn(() => Promise.reject(new AgentError(code, 'refused')))

  test('nothing holds files the client would get, asked once with the first', async () => {
    const check = vi.fn(() => Promise.resolve())
    expect(await downloadRefusal([a, b], check)).toBeNull()
    expect(check.mock.calls).toEqual([['f_a']])
    expect(await downloadRefusal([], check)).toBeNull()
    expect(check).toHaveBeenCalledOnce()
  })
  test('an ended sign-in holds the download with no words of its own: the signed-out screen says it', async () => {
    expect(await downloadRefusal([a], says('unauthorized'))).toEqual({ words: null })
    expect(await downloadRefusal([a, b], says('unauthorized'))).toEqual({ words: null })
  })
  test('a file that is gone says so, and one gone of several lets the rest go', async () => {
    expect(await downloadRefusal([a], says('not_found'))).toEqual({ words: "a.csv isn't there any more." })
    expect(await downloadRefusal([a, b], says('not_found'))).toBeNull()
  })
  test('offline, or an error nobody planned for, says to try again', async () => {
    expect(await downloadRefusal([a], says('offline'))).toEqual({ words: "Couldn't download a.csv. Try again." })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await downloadRefusal([a, b], () => Promise.reject(new Error('bug')))).toEqual({ words: "Couldn't download 2 files. Try again." })
    expect(log).toHaveBeenCalledOnce()
  })
})
