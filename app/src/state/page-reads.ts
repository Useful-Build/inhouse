// What a page change reads. A list page reads its list again when it opens (what the agent made since the first read, a
// file a chat saved or the cards a Run now found, isn't in it). The bell, the questions and the waiting actions are not
// read here: the store holds them and reads them again on the live notice that names them and on a reconnect.
import type { RefreshList } from '../agent/types'
import type { Page } from './store-types'

/** The list each page shows that the agent's work fills. The Library's page says when it shows instead (`showLibrary`). A skill's page reads its own skill (route 84), not the list: a list answer landing mid-read is what made its instructions show, vanish and show again. */
const PAGE_LIST: Partial<Record<Page, RefreshList>> = { today: 'problems', approvals: 'problems', activity: 'activity', skills: 'skills', usage: 'usage' }

/** The page opened: its own list is read again, and nothing else. */
export function readOnOpen(page: Page, refresh: (list: RefreshList) => unknown): void {
  const list = PAGE_LIST[page]
  if (list) void refresh(list)
}
