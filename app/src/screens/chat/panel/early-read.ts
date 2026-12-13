// The side panel's file read, started by the press that opens the panel (FileCard), not by its view as it mounts. The
// panel and each view are chunks of their own, loaded in turn, so a read started at mount left about 750 ms after the
// click on the house. `startPanel` loads the panel's chunks and starts the file's download at once; the view takes that
// download as its read (`takeEarly`). Loaded on the press, and it imports nothing Today's first load holds (the card hands
// it the panel's kind for the file and the agent's download), so it adds no chunk to that load.
import type { PanelKind } from '../../../state/side-panel'
import { PANEL_READ_DEADLINE_MS, PDF_BYTES_READ } from './limits'

type Download = Promise<{ blob: Blob; name: string | null }>

/**
 * The download a press started, for the next view of that file: one at a time, the newest press's. `out` is null once a
 * view took it, so the click that follows its own press (whose start can run after the view took the read) starts no
 * second download; a press on another file clears it.
 */
let early: { fileId: string; out: Download | null } | null = null

/** The read, or a failure once it has run PANEL_READ_DEADLINE_MS without an answer: the view then offers Try again. */
export function withDeadline<T>(read: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The file didn't answer in ${PANEL_READ_DEADLINE_MS / 1000} s.`)), PANEL_READ_DEADLINE_MS)
    read.then(v => { clearTimeout(timer); resolve(v) }, (e: unknown) => { clearTimeout(timer); reject(e) })
  })
}

/** Each view's chunk, by the panel's kind for the file (a page is a frame, read by its own address). */
const VIEW: Partial<Record<PanelKind, () => Promise<unknown>>> = {
  sheet: () => import('./Workbook'),
  pdf: () => import('./PdfView'),
  slides: () => import('./PdfView'),
  markdown: () => import('./TextView'),
  code: () => import('./TextView'),
}

// A chunk that won't load here is loaded again where it is wanted, which fails loud: this only warns.
const warmChunk = (load: () => Promise<unknown>) => load().catch((e: unknown) => console.warn('Inhouse: could not load the side panel ahead of its file.', e))

/** On a press that opens a file of `kind` in the panel: its chunks load and its file's download (`download`) starts now. */
export function startPanel(file: { fileId: string; bytes: number; kind: PanelKind }, download: (fileId: string) => Download): void {
  const { kind } = file
  void warmChunk(() => import('./SidePanel'))
  const view = VIEW[kind]
  if (view) void warmChunk(view)
  // Read whole by its view: a sheet (CSV or workbook), Markdown, code, and a PDF the panel opens. A deck's slides are its
  // preview, read by another route; a page shows in a frame.
  const reads = kind === 'sheet' || kind === 'markdown' || kind === 'code' || (kind === 'pdf' && file.bytes <= PDF_BYTES_READ)
  if (!reads || early?.fileId === file.fileId) return
  // Timed from the press: a view that takes it late gets what is left of its time.
  const out = withDeadline(download(file.fileId))
  // A press whose panel never opened (dragged off) leaves its read untaken: its failure (or its deadline) is no one's to
  // show, and it is dropped, so a later view of the file reads it afresh. The view that takes it handles its own.
  out.catch(() => { if (early?.out === out) early = null })
  early = { fileId: file.fileId, out }
}

/** The download a press started for this file, taken once; undefined when there is none (the view reads it itself). */
export function takeEarly(fileId: string): Download | undefined {
  if (early?.fileId !== fileId || early.out === null) return undefined
  const { out } = early
  early = { fileId, out: null }
  return out
}
