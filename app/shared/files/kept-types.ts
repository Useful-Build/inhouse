// The file types Inhouse keeps, as a person reads them (U-20, W10): it's a product rule, not a team setting, so the words
// name the types. The list matches the server's `FILE_CAPS.allowedTypes` (server/files-io/caps.ts; a server test pins
// the two together), in the same order.

/** Each kept type and how the words name it. */
export const KEPT_TYPES: readonly (readonly [type: string, name: string])[] = [
  ['application/pdf', 'PDF'],
  ['image/png', 'PNG'],
  ['image/jpeg', 'JPEG'],
  ['image/webp', 'WEBP'],
  ['image/gif', 'GIF'],
  ['text/csv', 'CSV'],
  ['text/plain', 'plain text'],
  ['text/markdown', 'Markdown'],
  ['application/json', 'JSON'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Excel (.xlsx)'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Word (.docx)'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'PowerPoint (.pptx)'],
  ['text/html', 'HTML'],
  ['image/svg+xml', 'SVG'],
]

/** "PDF, PNG, … PowerPoint (.pptx), HTML and SVG": no Oxford comma (DESIGN.md UI copy). */
export function keptTypesText(): string {
  const names = KEPT_TYPES.map(([, n]) => n)
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** The old Office formats Inhouse can't read, and the new format to save them as first. */
export const OLD_OFFICE: Readonly<Record<string, string>> = { xls: '.xlsx', doc: '.docx', ppt: '.pptx' }
