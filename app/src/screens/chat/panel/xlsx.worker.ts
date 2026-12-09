// Reads an Excel workbook off the main thread (xlsx-read.ts): a large or broken file can't hold the tab, and the side
// panel ends the worker after one file.
import { readWorkbook } from './xlsx-read'

export interface XlsxRequest { data: ArrayBuffer; keep: number; columns: number }
export type XlsxReply = { ok: true; sheets: ReturnType<typeof readWorkbook> } | { ok: false; error: string }

self.onmessage = (e: MessageEvent<XlsxRequest>) => {
  let reply: XlsxReply
  try { reply = { ok: true, sheets: readWorkbook(e.data.data, e.data.keep, e.data.columns) } }
  catch (err) { reply = { ok: false, error: err instanceof Error ? err.message : String(err) } }
  self.postMessage(reply)
}
