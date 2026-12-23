// @vitest-environment jsdom
// A `message` fence in an answer: the words a person copies and sends themselves. Ways it can fail: it draws as code, its
// words are read as markdown, or Copy takes anything but the words.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Markdown } from './renderer'

const copied = vi.hoisted(() => vi.fn())
vi.mock('../copy', () => ({ copyText: copied }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const WORDS = 'Hi Marta,\n\nOrder PO-7 is attached: *996* units.\n\nThanks,\nSam'
test('draws the words as written, and copies exactly them', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Markdown, { text: `It's ready.\n\n\`\`\`message\n${WORDS}\n\`\`\`\n\nTell me if you don't send it.`, linksChecked: true }))))
  const box = host.querySelector('[data-md-message]')!
  expect(box.lastElementChild!.textContent).toBe(WORDS)
  expect(host.querySelector('[data-md-code]')).toBeNull()
  await act(async () => { box.querySelector('button')!.click() })
  expect(copied).toHaveBeenCalledWith(WORDS, 'Message copied')
  act(() => root.unmount())
})
test('Copy waits until the whole message is written', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const answer = (text: string, live: boolean) => act(async () => root.render(createElement(TooltipProvider, null, createElement(Markdown, { text, live, linksChecked: true }))))
  await answer("It's ready.\n\n```message\nHi Marta,\n\nOrder", true)
  await vi.waitFor(() => expect(host.querySelector<HTMLButtonElement>('[data-md-message] button')!.disabled).toBe(true))
  await answer(`It's ready.\n\n\`\`\`message\n${WORDS}\n\`\`\``, false)
  expect(host.querySelector<HTMLButtonElement>('[data-md-message] button')!.disabled).toBe(false)
  act(() => root.unmount())
})
