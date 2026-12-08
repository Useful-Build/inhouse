// A file card's words. Ways it can fail, written first: a kind the side panel opens reads as a bare extension; a picture
// loses "image"; a file with no extension reads as nothing.
import { describe, expect, it } from 'vitest'
import { fileKind } from './file-meta'

describe('fileKind', () => {
  it.each([
    ['dash.html', 'text/html', 'HTML page'],
    ['week.csv', 'text/csv', 'CSV sheet'],
    ['week.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Excel sheet'],
    ['summary.pdf', 'application/pdf', 'PDF'],
    ['notes.md', 'text/markdown', 'Markdown'],
    ['numbers.json', 'application/json', 'JSON'],
    ['log.txt', 'text/plain', 'Text file'],
    ['brief.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Word document'],
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'PowerPoint deck'],
    ['chart.svg', 'image/svg+xml', 'SVG image'],
    ['photo', 'image/png', 'Image'],
    ['bundle.zip', 'application/zip', 'ZIP file'],
    ['blob', 'application/octet-stream', 'File'],
  ])('%s (%s) reads "%s"', (name, type, words) => expect(fileKind(name, type)).toBe(words))
})
