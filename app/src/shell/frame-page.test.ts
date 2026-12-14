import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { Page } from '../state/store'
import { FramePage } from './frame-page'

// Render in Node, without starting a server or running effects: the frame shows before the first read is in.
vi.mock('@client', async () => {
  const { HttpAgent } = await import('../agent/http/client')
  const client = new HttpAgent()
  client.subscribe = () => () => undefined // Keep the UI store's eager subscription from starting HTTP reads.
  return { default: { agent: client, demo: null, now: () => 0 } }
})
vi.hoisted(() => {
  const media = { matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }
  vi.stubGlobal('window', { addEventListener: () => undefined, matchMedia: () => media })
  vi.stubGlobal('localStorage', { getItem: () => null })
})

const frame = (page: Page, { chatList = false, fresh = false } = {}) => renderToStaticMarkup(createElement(FramePage, { page, chatList, fresh }))

describe("the shell's frame on a reload", () => {
  test("New Task shows its title over the composer's dock, never the page skeleton or a chat's", () => {
    const html = frame('chats', { fresh: true })
    expect(html).toContain('data-new-task')
    expect(html).toContain('What should we work on today?')
    expect(html.indexOf('data-new-task')).toBeLessThan(html.indexOf('data-composer-frame'))
    expect(html).not.toContain('data-page-loading')
    expect(html).not.toContain('data-chat-loading')
  })

  test("an open chat shows the thread's skeleton, and the other pages (Today too) the page skeleton", () => {
    expect(frame('chats')).toContain('data-chat-loading')
    for (const page of ['today', 'library', 'approvals', 'routines', 'activity', 'apps', 'skills', 'usage', 'settings'] as const) {
      expect(frame(page), page).toContain('data-page-loading')
    }
    expect(frame('chats', { chatList: true })).toContain('data-page-loading')
  })
})
