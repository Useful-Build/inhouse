// The side panel's file read, started by the press that opens the panel (FileCard), not by its view as it mounts. The
// panel and each view are chunks of their own, loaded in turn, so a read started at mount left about 750 ms after the
// click on the house. `startPanel` loads the panel's chunks and starts the file's download at once; the view takes that
// download as its read (`panelDownload`). Small and with no view in it: the file card loads it with the chat.
import { agent } from '../../../agent'
import { panelKindOf } from '../../../state/side-panel'
import type { PanelFile } from '../../../state/side-panel'
import { PDF_BYTES_READ } from './limits'

type Download = ReturnType<typeof agent.downloadFile>

/** The download a press started, for the next view of that file: one at a time, the newest press's. */
let early: { fileId: string; out: Download } | null = null

/** Each view's chunk, by the panel's kind for the file (a page is a frame, read by its own address). */
const VIEW: Partial<Record<NonNullable<ReturnType<typeof panelKindOf>>, () => Promise<unknown>>> = {
  sheet: () => import('./Workbook'),
  pdf: () => import('./PdfView'),
  slides: () => import('./PdfView'),
  markdown: () => import('./TextView'),
  code: () => import('./TextView'),
}

// A chunk that won't load here is loaded again where it is wanted, which fails loud: this only warns.
const warmChunk = (load: () => Promise<unknown>) => load().catch((e: unknown) => console.warn('Inhouse: could not load the side panel ahead of its file.', e))

/** On a press that opens `file` in the panel: its chunks load and its file's download starts now. */
export function startPanel(file: PanelFile): void {
  const kind = panelKindOf(file)
  if (kind === null) return
  void warmChunk(() => import('./SidePanel'))
  const view = VIEW[kind]
  if (view) void warmChunk(view)
  // Read whole by its view: a sheet (CSV or workbook), Markdown, code, and a PDF the panel opens. A deck's slides are its
  // preview, read by another route; a page shows in a frame.
  const reads = kind === 'sheet' || kind === 'markdown' || kind === 'code' || (kind === 'pdf' && file.bytes <= PDF_BYTES_READ)
  if (!reads || early?.fileId === file.fileId) return
  const out = agent.downloadFile(file.fileId)
  // A press whose panel never opened (dragged off) leaves its read untaken: its failure is no one's to show, and it is
  // dropped, so a later view of the file reads it afresh. The view that takes it handles its own.
  out.catch(() => { if (early?.out === out) early = null })
  early = { fileId: file.fileId, out }
}

/** The file's download for a panel view: the one a press started, taken once, else a new one. */
export function panelDownload(fileId: string): Download {
  if (early?.fileId !== fileId) return agent.downloadFile(fileId)
  const { out } = early
  early = null
  return out
}
