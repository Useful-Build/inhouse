// Downloading Library files from their URLs (row 64). Each link carries `download`: the URL is same-origin, so the browser
// saves what comes back and never navigates the app away, even when the answer is a 404 (a file someone else deleted)
// or a sign-in page (a lapsed session); one failing file doesn't stop the others.
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'

/** What a download link needs: an `<a>` in the browser, a stand-in in a test. */
export interface DownloadLink { href: string; download: string; rel: string; click(): void }

export function downloadAll(urls: readonly string[], link: () => DownloadLink = () => document.createElement('a')): void {
  for (const url of urls) {
    const a = link()
    a.href = url
    // An empty value keeps the server's own name (`Content-Disposition`).
    a.download = ''
    a.rel = 'noopener'
    a.click()
  }
}

/**
 * Why these files can't be downloaded now, asked with the first one; null when they can. The browser saves whatever a link
 * answers with, a sign-in page too, so an ended sign-in is found before anything is saved: its `words` are null, since
 * the app then shows its signed-out screen. One file of several that's gone doesn't hold the rest.
 */
export async function downloadRefusal(files: readonly { id: string; name: string }[], check: (id: string) => Promise<void>): Promise<{ words: string | null } | null> {
  const first = files[0]
  if (!first) return null
  try { await check(first.id); return null } catch (e) {
    if (!(e instanceof AgentError)) console.error('Inhouse: could not check a download.', e)
    else if (e.code === 'unauthorized') return { words: null }
    else if (e.code === NOT_FOUND) return files.length > 1 ? null : { words: `${first.name} isn't there any more.` }
    return { words: `Couldn't download ${files.length > 1 ? `${files.length} files` : first.name}. Try again.` }
  }
}
