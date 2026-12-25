// Each composer keeps its own draft (store-types.ts `composerKey`): swaps them when the open composer changes.
import type { StoreApi } from 'zustand'
import { NEW_TASK, composerKey, dropDraft, own } from './store-types'
import type { UiActions, UiState } from './store-types'

/** Runs on every navigation (actions, the hash route, Back): files the composer that closed and opens the next one's. */
export function swapDrafts(store: Pick<StoreApi<UiState & UiActions>, 'subscribe' | 'setState'>): void {
  store.subscribe((s, prev) => {
    const from = composerKey(prev)
    const to = composerKey(s)
    if (from === to) {
      if (s.draftLostFiles && (s.chatDraft === '' || s.atts.length)) store.setState({ draftLostFiles: false })
      return
    }
    // Editing is per chat (F): leaving the chat ends an open edit, and its draft is what the composer held before it.
    const edit = prev.editMsg !== null && prev.editMsg.chatId === from ? prev.editMsg.saved : null
    const left = edit ?? { text: prev.chatDraft, atts: prev.atts }
    // A change that also replaced `drafts` (Reset demo) has already set them: don't file the old composer back in.
    let drafts = s.drafts === prev.drafts && from !== null ? { ...s.drafts, [from]: from === NEW_TASK
      ? { text: left.text, atts: [], ...(left.atts.length || prev.draftLostFiles ? { lostFiles: true as const } : {}) }
      : { text: from === 'today' ? '' : left.text, atts: left.atts } } : s.drafts
    if (from !== null && !drafts[from]?.text && !drafts[from]?.atts.length) drafts = dropDraft(drafts, from)
    // A prefill (newChat) takes the place of what was left in New Task.
    const prefilled = to === NEW_TASK && s.chatDraft !== ''
    const next = to === null || prefilled ? undefined : own(drafts, to)
    store.setState({
      // The quote goes back to the one from before the edit too, unless the change set its own. Only off a chat (Today,
      // the chat list, another page): a quote never follows a person into another chat or a new one, so there it's dropped.
      ...(edit && s.editMsg === prev.editMsg ? { editMsg: null, ...(s.replyTo === prev.replyTo ? { replyTo: s.page === 'chats' && !s.chatList ? null : edit.replyTo } : {}) } : {}),
      drafts: dropDraft(drafts, to),
      // New Task keeps its words only: it starts with no files, and says so when some were there.
      atts: to === NEW_TASK ? [] : next?.atts ?? [], draftLostFiles: to === NEW_TASK && next?.lostFiles === true,
      // Today keeps its text in todayDraft.
      ...(to !== null && to !== 'today' && !prefilled ? { chatDraft: next?.text ?? '' } : {}),
    })
  })
}
