// What a file chip or card says about a file: its size line, its icon, its kind in words and its type's colour.
import { PPTX_TYPE } from '../../shared/files/preview'
export const fileSize = (b: number) => b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB'
export const fileIcon = (n: string) => /\.(png|jpe?g|gif|webp|heic|svg)$/i.test(n) ? 'image' : /\.(mp4|webm)$/i.test(n) ? 'play_circle' : /\.(csv|xlsx?|numbers)$/i.test(n) ? 'table_view' : /\.pdf$/i.test(n) ? 'picture_as_pdf' : /\.html?$/i.test(n) ? 'web_asset' : 'description'

const UNIT: Readonly<Record<string, number>> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }
/** A Library size as the screen shows it ("2.4 KB") in bytes. Throws on one it can't read: the server writes every size. */
export function sizeBytes(size: string): number {
  const [n, unit] = size.split(' ')
  const b = Number(n) * (UNIT[unit] ?? NaN)
  if (!Number.isFinite(b)) throw new Error(`Library: unreadable size "${size}".`)
  return b
}

/** A file's type as the Library writes it: its extension in capitals ("HTML", "CSV"), or "" when it has none. */
export const fileType = (name: string): string => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toUpperCase() ?? ''

const KIND_WORDS: Readonly<Record<string, string>> = {
  'text/html': 'HTML page', 'text/csv': 'CSV sheet', 'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'Slides',
  'text/markdown': 'Markdown', 'application/json': 'JSON', 'text/plain': 'Text file',
  'video/mp4': 'MP4 video', 'video/webm': 'WebM video',
}
/** A file's kind in words, for a file card: "HTML page", "Excel sheet", "PNG image", "MP4 video", else its type ("ZIP file"), else "File". */
export function fileKind(name: string, contentType: string): string {
  const known = KIND_WORDS[contentType]
  if (known !== undefined) return known
  const type = fileType(name)
  if (contentType.startsWith('image/')) return type ? `${type} image` : 'Image'
  return type ? `${type} file` : 'File'
}


/** What `parts` counts, by type. */
const PART_WORDS: Readonly<Record<string, string>> = { 'application/pdf': 'page', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'sheet' }

/** What a file is, in order: its kind, a workbook's sheets or a PDF's pages when `parts` says, and its size. */
export function fileFacts(name: string, contentType: string, bytes: number, parts?: number): string[] {
  const part = PART_WORDS[contentType]
  return [fileKind(name, contentType), ...(part !== undefined && parts !== undefined ? [`${parts} ${parts === 1 ? part : `${part}s`}`] : []), fileSize(bytes)]
}

/**
 * A file card's quiet line: its kind and size ("Excel sheet · 12 KB"), with a workbook's sheets or a PDF's pages between
 * them when `parts` says ("PDF · 12 pages · 1.2 MB"). A deck says how many slides once its preview is
 * ready ("Slides · 12 slides · 2.4 MB"), that it's getting the preview ready while its answer is still live and the runner
 * hasn't said, and otherwise that there's no preview, so the card is a download (`previewPages` 0, or none came).
 */
export function fileLine(name: string, contentType: string, bytes: number, deck?: { previewPages?: number; live: boolean }, parts?: number): string {
  if (contentType !== PPTX_TYPE || deck === undefined) return fileFacts(name, contentType, bytes, parts).join(' · ')
  const kind = fileKind(name, contentType)
  const size = fileSize(bytes)
  const pages = deck.previewPages
  if (pages !== undefined && pages > 0) return `${kind} · ${pages} ${pages === 1 ? 'slide' : 'slides'} · ${size}`
  if (pages === undefined && deck.live) return `${kind} · ${size} · Getting the preview ready`
  return `${kind} · ${size} · No preview for this one. Download it to open in PowerPoint.`
}

/** The tone of a type with no colour of its own. */
export const GREY = 'bg-fill text-foreground-2'
const AMBER = 'bg-warning-tint text-warning-text'
const TONE: Readonly<Record<string, string>> = {
  PDF: 'bg-destructive-tint text-destructive-text', MD: 'bg-brand-tint text-brand-text', Chart: 'bg-brand-tint text-brand-text',
  JSON: AMBER, SQL: AMBER, PY: AMBER,
  PNG: GREY, JPG: GREY, ICS: GREY,
  CSV: 'bg-tag-green-tint text-tag-green-text', XLSX: 'bg-tag-green-tint text-tag-green-text',
  HTML: 'bg-tag-teal-tint text-tag-teal-text', SVG: GREY,
  M4A: 'bg-tag-violet-tint text-tag-violet-text', MP4: 'bg-tag-teal-tint text-tag-teal-text', WEBM: 'bg-tag-teal-tint text-tag-teal-text',
  ZIP: 'bg-tag-brown-tint text-tag-brown-text',
  PPTX: 'bg-tag-violet-tint text-tag-violet-text', DOCX: 'bg-brand-tint text-brand-text',
}
/** A type's colour (the Library's type badges and the chat's file cards); grey for any other type. */
export const typeTone = (type: string): string => TONE[type] ?? GREY

const TYPE_ICON: Readonly<Record<string, string>> = {
  PDF: 'picture_as_pdf', CSV: 'table_view', XLSX: 'table_view', HTML: 'web_asset', PPTX: 'desktop_windows',
  JSON: 'code', SQL: 'code', PY: 'code', ZIP: 'folder_open', ICS: 'schedule', M4A: 'volume_up', MP4: 'play_circle', WEBM: 'play_circle',
  PNG: 'image', JPG: 'image', WEBP: 'image', GIF: 'image', SVG: 'image', Chart: 'monitoring',
}
/** A Library file's type as the screen says it: "Chart" for a chart kept as a file, whose own type is the Markdown it's stored as. */
export const shownType = (f: { type: string; chart?: true }): string => (f.chart ? 'Chart' : f.type)
/** A type's icon, by its Library type ("ZIP", "DOCX"): a document for Word, text and anything else. */
export const typeIcon = (type: string): string => TYPE_ICON[type] ?? 'description'

/**
 * A Library file's picture, if it is one: its `src`, unless the file is a video or a recording, whose `src` is the
 * file itself (the viewer plays it; a card or a row never loads it).
 */
export const pictureOf = (f: { src?: string; media?: 'audio' | 'video' }): string | undefined => (f.media ? undefined : f.src)

