import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

let draftLostFiles = false
vi.mock('../../state/store', () => ({ useUi: (pick: (s: { draftLostFiles: boolean }) => unknown) => pick({ draftLostFiles }) }))
const { DraftNote } = await import('./DraftNote')

test('says the files are gone only while they are, in a status a screen reader already knows', () => {
  const html = () => renderToStaticMarkup(createElement(DraftNote, { row: '' }))
  expect(html()).toBe('<div role="status"></div>')
  draftLostFiles = true
  expect(html()).toContain('Its files weren&#x27;t kept. Only the words will be sent.')
  expect(html()).toContain('role="status"')
})
