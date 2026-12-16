// The real client's saved chat list (src/state/chat-snapshot.ts CHAT_SNAPSHOT_KEY): what a reload paints in the sidebar
// while the first read is in flight. Titles and ids only.
import type { Page } from '@playwright/test'

const KEY = 'inhouse.ui.chatSnapshot'

/** The saved list as stored (read in the page), or null when none is. */
export const storedChatSnapshot = (page: Page): Promise<string | null> => page.evaluate(k => localStorage.getItem(k), KEY)

/** Leaves a saved list for `member` in the page's browser, as an earlier visit by them would. The page must be on the app's origin. */
export async function storeChatSnapshot(page: Page, member: string, chats: Array<{ id: string; title: string }>): Promise<void> {
  const saved = { v: 1, member, chats: chats.map(c => ({ ...c, at: 1_800_000_000_000, pinned: false })) }
  await page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [KEY, JSON.stringify(saved)])
}
