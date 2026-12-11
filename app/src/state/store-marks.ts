// The speed marks' navigation starts (lib/marks.ts): a page or a chat asked for, by any route (a click, a link, Back).
import { begin, settled } from '../lib/marks'
import type { UiState } from './store-types'

const chatShown = (u: UiState) => u.page === 'chats' && !u.chatList && !u.fresh

/** Starts `chat-open` when another chat comes up, else `nav-start` when the page changes. Takes the store's `subscribe`. */
export const watchNavigation = (subscribe: (listener: (s: UiState, prev: UiState) => void) => unknown): void => {
  subscribe((s, prev) => {
    if (s.page === prev.page && s.chatId === prev.chatId && s.chatList === prev.chatList && s.fresh === prev.fresh) return
    if (chatShown(s) && (!chatShown(prev) || s.chatId !== prev.chatId)) { begin('chat-open', ['chat-painted', 'chat-settled']); settled('chat-settled', 'chat-painted') }
    else if (s.page !== prev.page) begin('nav-start', ['nav-painted'])
  })
}
