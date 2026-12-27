// A file card's words. Ways it can fail, written first: a kind the side panel opens reads as a bare extension; a picture
// loses "image"; a file with no extension reads as nothing; a deck says it has slides before its preview is ready, says it's
// getting one ready after its answer ended, or loses its size.
import { describe, expect, it } from 'vitest'
import { fileIcon, fileKind, fileLine, pictureOf } from './file-meta'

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
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'Slides'],
    ['chart.svg', 'image/svg+xml', 'SVG image'],
    ['clip.mp4', 'video/mp4', 'MP4 video'],
    ['clip.webm', 'video/webm', 'WebM video'],
    ['photo', 'image/png', 'Image'],
    ['bundle.zip', 'application/zip', 'ZIP file'],
    ['blob', 'application/octet-stream', 'File'],
  ])('%s (%s) reads "%s"', (name, type, words) => expect(fileKind(name, type)).toBe(words))
})

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
describe('fileLine', () => {
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  it.each([
    ['week.xlsx', XLSX, 3, 'Excel sheet · 3 sheets · 24 KB'],
    ['week.xlsx', XLSX, 1, 'Excel sheet · 1 sheet · 24 KB'],
    ['summary.pdf', 'application/pdf', 12, 'PDF · 12 pages · 24 KB'],
    ['summary.pdf', 'application/pdf', 1, 'PDF · 1 page · 24 KB'],
    ['summary.pdf', 'application/pdf', undefined, 'PDF · 24 KB'],
    ['week.csv', 'text/csv', 3, 'CSV sheet · 24 KB'],
  ])('%s (%s) with %s parts reads "%s"', (name, type, parts, line) => expect(fileLine(name, type, 24_000, undefined, parts)).toBe(line))

  it('a file that isn\'t a deck: its kind and size, whatever the preview says', () => {
    expect(fileLine('week.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 12_000)).toBe('Excel sheet · 12 KB')
    expect(fileLine('summary.pdf', 'application/pdf', 2_400_000, { previewPages: 3, live: true })).toBe('PDF · 2.4 MB')
  })
  it.each([
    [{ previewPages: 12, live: false }, 'Slides · 12 slides · 2.4 MB'],
    [{ previewPages: 12, live: true }, 'Slides · 12 slides · 2.4 MB'],
    [{ previewPages: 1, live: false }, 'Slides · 1 slide · 2.4 MB'],
    [{ live: true }, 'Slides · 2.4 MB · Getting the preview ready'],
    [{ live: false }, 'Slides · 2.4 MB · No preview for this one. Download it to open in PowerPoint.'],
    [{ previewPages: 0, live: true }, 'Slides · 2.4 MB · No preview for this one. Download it to open in PowerPoint.'],
    [{ previewPages: 0, live: false }, 'Slides · 2.4 MB · No preview for this one. Download it to open in PowerPoint.'],
  ])('a deck with %o reads "%s"', (deck, line) => expect(fileLine('q3.pptx', PPTX, 2_400_000, deck)).toBe(line))
})

describe('a video or a recording', () => {
  it.each(['clip.mp4', 'CLIP.WEBM'])('%s has the play icon', name => expect(fileIcon(name)).toBe('play_circle'))
  it('its `src` is the file to play, never a picture for a card or a row', () => {
    expect(pictureOf({ src: '/library/clip.mp4', media: 'video' })).toBeUndefined()
    expect(pictureOf({ src: '/library/call.m4a', media: 'audio' })).toBeUndefined()
    expect(pictureOf({ src: '/library/photo.jpg' })).toBe('/library/photo.jpg')
    expect(pictureOf({})).toBeUndefined()
  })
})
