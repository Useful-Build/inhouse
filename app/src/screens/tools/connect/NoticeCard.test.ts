// @vitest-environment jsdom
// The notice in the connect dialog. Ways it could break: a connector that isn't open yet says so twice, or a failure loses
// the sentence that says what happened.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { NoticeCard } from './NoticeCard'
import { noticeOfReason } from './words'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const linesOf = (reason: string) => {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(NoticeCard, { notice: noticeOfReason(reason, 'detect'), host: null })))
  const lines = [...host.querySelectorAll('h3, p')].map(e => e.textContent)
  act(() => root.unmount())
  return lines
}

test("a connector that isn't open yet says so once, then what to do; a failure keeps its sentence", () => {
  expect(linesOf('not_approved')).toEqual(["This connector isn't available yet", "It's on our list for later. You can add any other connector now."])
  const failed = linesOf('not_mcp')
  expect(failed).toHaveLength(3)
  expect(failed[0]).toBe("We couldn't check that address")
})
