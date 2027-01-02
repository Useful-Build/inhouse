// The start of a text file, read through the Library's own download (route 64, so its access checks) by one byte range:
// what a gallery card draws. The same text the list's `text` and `textCut` carry (server/files/store.ts `textPreview`).

/** The most of a file a card reads (the server's `TEXT_PREVIEW_MAX`). */
const CARD_TEXT_BYTES = 16 * 1024
/** A chart is drawn whole or not at all: the largest block the reader takes (`CHART_BLOCK_MAX_BYTES`, 64 KB) and its fence. */
export const CHART_TEXT_BYTES = 65 * 1024

export interface TextHead { text: string; /** Only the file's start. */ cut: boolean }

export async function readTextHead(url: string, signal: AbortSignal, most = CARD_TEXT_BYTES): Promise<TextHead> {
  // `redirect: 'error'`: a sign-in page answered in the file's place is a failure, never the card's text.
  const res = await fetch(url, { credentials: 'same-origin', redirect: 'error', signal, headers: { Range: `bytes=0-${most - 1}` } })
  // An empty file has no first byte to send (RFC 9110 §15.5.17): `bytes */0`.
  if (res.status === 416 && res.headers.get('Content-Range') === 'bytes */0') return { text: '', cut: false }
  if (!res.ok) { void res.body?.cancel(); throw new Error(`The Library answered ${res.status} for a card's text.`) }
  const bytes = new Uint8Array(await res.arrayBuffer())
  // `bytes 0-16383/40000`; without the header the whole file came.
  const size = Number(res.headers.get('Content-Range')?.split('/')[1] ?? bytes.length)
  const cut = size > most
  // `stream` holds back a character the cut left part of, so no broken one ends the text.
  return { text: new TextDecoder().decode(bytes.subarray(0, most), { stream: cut }), cut }
}
