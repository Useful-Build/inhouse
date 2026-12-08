// What a file chip or card says about a file: its size line, its icon, its kind in words and its type's colour.
export const fileSize = (b: number) => b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB'
export const fileIcon = (n: string) => /\.(png|jpe?g|gif|webp|heic|svg)$/i.test(n) ? 'image' : /\.(csv|xlsx?|numbers)$/i.test(n) ? 'table_view' : /\.pdf$/i.test(n) ? 'picture_as_pdf' : /\.html?$/i.test(n) ? 'web_asset' : 'description'

/** A file's type as the Library writes it: its extension in capitals ("HTML", "CSV"), or "" when it has none. */
export const fileType = (name: string): string => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toUpperCase() ?? ''

const KIND_WORDS: Readonly<Record<string, string>> = {
  'text/html': 'HTML page', 'text/csv': 'CSV sheet', 'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint deck',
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
