// What a file chip or card says about a file: its size line, its icon, its kind in words and its type's colour.
import { PPTX_TYPE } from '../../shared/files/preview'
export const fileSize = (b: number) => b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB'
export const fileIcon = (n: string) => /\.(png|jpe?g|gif|webp|heic|svg)$/i.test(n) ? 'image' : /\.(csv|xlsx?|numbers)$/i.test(n) ? 'table_view' : /\.pdf$/i.test(n) ? 'picture_as_pdf' : /\.html?$/i.test(n) ? 'web_asset' : 'description'

/** A file's type as the Library writes it: its extension in capitals ("HTML", "CSV"), or "" when it has none. */
export const fileType = (name: string): string => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toUpperCase() ?? ''

const KIND_WORDS: Readonly<Record<string, string>> = {
  'text/html': 'HTML page', 'text/csv': 'CSV sheet', 'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'Slides',
  'text/markdown': 'Markdown', 'application/json': 'JSON', 'text/plain': 'Text file',
}
/** A file's kind in words, for a file card: "HTML page", "Excel sheet", "PNG image", else its type ("ZIP file"), else "File". */
export function fileKind(name: string, contentType: string): string {
  const known = KIND_WORDS[contentType]
  if (known !== undefined) return known
  const type = fileType(name)
  if (contentType.startsWith('image/')) return type ? `${type} image` : 'Image'
  return type ? `${type} file` : 'File'
}


/**
 * A file card's quiet line: its kind and size ("Excel sheet · 12 KB"). A deck says how many slides once its preview is
 * ready ("Slides · 12 slides · 2.4 MB"), that it's getting the preview ready while its answer is still live and the runner
 * hasn't said, and otherwise that there's no preview, so the card is a download (`previewPages` 0, or none came).
 */
export function fileLine(name: string, contentType: string, bytes: number, deck?: { previewPages?: number; live: boolean }): string {
  const kind = fileKind(name, contentType)
  const size = fileSize(bytes)
  if (contentType !== PPTX_TYPE || deck === undefined) return `${kind} · ${size}`
  const pages = deck.previewPages
  if (pages !== undefined && pages > 0) return `${kind} · ${pages} ${pages === 1 ? 'slide' : 'slides'} · ${size}`
  if (pages === undefined && deck.live) return `${kind} · ${size} · Getting the preview ready`
  return `${kind} · ${size} · No preview for this one. Download it to open in PowerPoint.`
}

const GREY = 'bg-fill text-foreground-2'
const AMBER = 'bg-warning-tint text-warning-text'
const TONE: Readonly<Record<string, string>> = {
  PDF: 'bg-destructive-tint text-destructive-text', MD: 'bg-brand-tint text-brand-text',
  JSON: AMBER, SQL: AMBER, PY: AMBER,
  PNG: GREY, JPG: GREY, ICS: GREY,
  CSV: 'bg-tag-green-tint text-tag-green-text', XLSX: 'bg-tag-green-tint text-tag-green-text',
  HTML: 'bg-tag-teal-tint text-tag-teal-text', SVG: GREY,
  M4A: 'bg-tag-violet-tint text-tag-violet-text', MP4: 'bg-tag-teal-tint text-tag-teal-text',
  ZIP: 'bg-tag-brown-tint text-tag-brown-text',
}
/** A type's colour (the Library's type badges and the chat's file cards); grey for any other type. */
export const typeTone = (type: string): string => TONE[type] ?? GREY
