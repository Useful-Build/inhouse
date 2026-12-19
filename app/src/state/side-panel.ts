// The chat's side panel (desktop only): a file the agent saved (a page, a sheet, a PDF, Markdown, code or text), beside
// the conversation. It opens by itself for a file the agent saves while this tab watches the answer being written, in the
// chat the person has open, once per file: the store calls `fileSaved` only for a turn a send from this tab asked for, so a reload's replay or another
// tab's question never opens it. An answer that saves several opens it on its first (a later answer's file takes its place). Closing it
// keeps it closed for that file and the rest of that answer; the file's chip opens it again.
import { PPTX_TYPE } from '../../shared/files/preview'
import type { LibraryFile } from '../../shared/contract/library'
import { sizeBytes } from '../lib/file-meta'

export interface PanelFile {
  fileId: string; name: string; contentType: string; bytes: number
  /** A deck's preview pages (0 for none): a deck opens only once its preview is ready. */
  previewPages?: number
}

/**
 * What the panel shows: a page in the Library's sandboxed frame, a sheet as a table (a CSV, or an Excel workbook with a
 * tab per sheet), a PDF's pages, a Markdown file as a page of text, or code, JSON and plain text highlighted. Pictures
 * aren't here: they show under their answer and enlarge in a window. A PowerPoint deck shows as slides, from the PDF the
 * runner made of it, once that's ready (`panelKindOf`). Word files stay a download.
 */
export type PanelKind = 'page' | 'sheet' | 'pdf' | 'markdown' | 'code' | 'slides'

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const KINDS: Readonly<Record<string, PanelKind>> = {
  'text/html': 'page',
  'text/csv': 'sheet',
  [XLSX_TYPE]: 'sheet',
  'application/pdf': 'pdf',
  'text/markdown': 'markdown',
  'application/json': 'code',
  'text/plain': 'code',
}
export const panelKind = (contentType: string): PanelKind | null => KINDS[contentType] ?? null

/** What the panel shows of this file: a deck with its preview ready shows as slides, else its type decides (`panelKind`). */
export const panelKindOf = (file: Pick<PanelFile, 'contentType' | 'previewPages'>): PanelKind | null =>
  file.contentType === PPTX_TYPE ? ((file.previewPages ?? 0) > 0 ? 'slides' : null) : panelKind(file.contentType)

/** The Library's type badges the panel draws, as the content types its views read. */
const LIBRARY_CONTENT_TYPES: Readonly<Record<string, string>> = {
  PDF: 'application/pdf', CSV: 'text/csv', XLSX: XLSX_TYPE, MD: 'text/markdown', JSON: 'application/json',
  TXT: 'text/plain', SQL: 'text/plain', PY: 'text/plain', PPTX: PPTX_TYPE,
}

/**
 * A Library file as the panel's views read it: its type badge as the content type, and its shown size as bytes for the
 * views' caps. The Library list carries no slide count, so a deck asks route 174 for its preview: one with none fails
 * there like any unreadable file. Null for a type the panel doesn't draw.
 */
export function panelFileOf(file: Pick<LibraryFile, 'id' | 'name' | 'type' | 'size'>): PanelFile | null {
  const contentType = LIBRARY_CONTENT_TYPES[file.type]
  if (contentType === undefined) return null
  return {
    fileId: file.id, name: file.name, contentType, bytes: sizeBytes(file.size),
    ...(contentType === PPTX_TYPE ? { previewPages: 1 } : {}),
  }
}

export interface SidePanel {
  /** The file showing and the chat it belongs to; null while closed. */
  open: { chatId: string; file: PanelFile } | null
  /** Files the panel has opened by itself: none opens by itself twice. */
  auto: readonly string[]
  /** Answers (turns) the panel has opened by itself for: each opens it at most once, so one the person closed stays closed. */
  turns: readonly string[]
}

export const closedPanel = (): SidePanel => ({ open: null, auto: [], turns: [] })

/**
 * A file the agent just saved for a turn this tab sent. `viewing` is the chat the person has open on the Chats page
 * (null on any other page or the list of chats). Opens the panel on it when it is a file the panel shows, of that chat, on
 * a desktop, and neither the file nor its answer has opened it by itself before.
 */
export function fileSaved(s: SidePanel, o: { chatId: string; viewing: string | null; phone: boolean; turnId: string; file: PanelFile }): SidePanel {
  if (o.phone || o.viewing !== o.chatId || panelKindOf(o.file) === null || s.auto.includes(o.file.fileId) || s.turns.includes(o.turnId)) return s
  return { open: { chatId: o.chatId, file: o.file }, auto: [...s.auto, o.file.fileId], turns: [...s.turns, o.turnId] }
}

/** The person opens a file from its chip. */
export const openPanel = (s: SidePanel, chatId: string, file: PanelFile): SidePanel =>
  (panelKindOf(file) === null ? s : { ...s, open: { chatId, file } })

export const closePanel = (s: SidePanel): SidePanel => (s.open === null ? s : { ...s, open: null })

/** Full screen stays only while the panel shows the same chat's same file: another one opens beside its chat. */
export const keepsFull = (before: SidePanel, after: SidePanel, full: boolean): boolean =>
  full && before.open !== null && after.open !== null && before.open.chatId === after.open.chatId && before.open.file.fileId === after.open.file.fileId

/**
 * Which saved files may open the panel by themselves. Each frame of a turn this tab's send asked for is live here; a run
 * followed after a reload or from another tab replays earlier turns' frames first, which can't be told from live ones, so
 * only a sent turn's files open it. A send into a live run can see its turn's frames before its answer names the turn:
 * those files wait with the chat's sends on their way, and the answer opens the panel for its turn's files.
 */
export function fileTracker(open: (chatId: string, turnId: string, file: PanelFile) => void) {
  const sentTurns = new Set<string>()
  const inFlight = new Map<string, { sends: number; files: { turnId: string; file: PanelFile }[] }>()
  return {
    /** A file frame of a chat's run. */
    saved(chatId: string, turnId: string, file: PanelFile) {
      if (sentTurns.has(turnId)) open(chatId, turnId, file)
      else inFlight.get(chatId)?.files.push({ turnId, file })
    },
    /** A send from this tab starts; `answered` when it names its turn, `done` when it ends either way. */
    sending(chatId: string) {
      const flight = inFlight.get(chatId) ?? { sends: 0, files: [] }
      inFlight.set(chatId, flight)
      flight.sends++
      return {
        answered(turnId: string) {
          sentTurns.add(turnId)
          for (const f of flight.files) if (f.turnId === turnId) open(chatId, turnId, f.file)
          flight.files = flight.files.filter(f => f.turnId !== turnId)
        },
        done() { if (--flight.sends === 0) inFlight.delete(chatId) },
      }
    },
  }
}
