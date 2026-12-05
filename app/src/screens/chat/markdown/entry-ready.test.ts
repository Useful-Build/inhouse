// @vitest-environment jsdom
// U-10: once the renderer's chunk is in, `Markdown` renders it directly: a first answer (or a first skill page) never
// shows raw markdown and then re-renders formatted.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

it('before its chunk is in it shows plain text; after the entry loaded it, Markdown renders formatted at once', async () => {
  const { Markdown, preloadMarkdown } = await import('./index')
  expect(renderToStaticMarkup(createElement(Markdown, { text: '**bold**' }))).toContain('data-markdown-loading')
  await preloadMarkdown()
  const html = renderToStaticMarkup(createElement(Markdown, { text: '# Title\n\n**bold**' }))
  expect(html).not.toContain('data-markdown-loading')
  expect(html).not.toContain('**bold**')
  expect(html).toContain('<strong')
})
