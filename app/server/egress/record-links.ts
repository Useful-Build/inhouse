// Where a link in an answer came from. The prompt lets the agent give an address only from a source it names: a page it
// searched or opened, a tool's own link, an approved fact, a team skill, or the person. An address written inside a record (an
// order note, a customer's message, an attached file, a past chat) is none of those: whoever wrote it chose where it leads.
// The token check can't see one that carries no id, so every address in a record is stored as the agent reads it, and the
// answer check (answer-links.ts, through events.ts) removes one that comes back.
//
// A record's address is still kept when a source the brand stands behind gives it too:
//  - the person typed it, a connected tool gave it as a link of its own on a site its review lists, or an admin approved it
//    in a team fact: the answer check keeps those before it asks here;
//  - its site is on the brand's web list, which only an Admin edits;
//  - a team skill writes it.
//
// Fails closed: an answer whose addresses can't be stored never reaches the agent, and one that can't be checked is removed.
//
// Known gaps: a link inside an attached PDF, Word or spreadsheet file (only text-like files and images are read); an address
// with no scheme and no `www.` in the record; one the agent changed (a query added, another path); a record read over 7 days
// ago; and a page web search found that a record in the same chat also names is removed, as the server can't tell which of
// the two the agent took it from.
import { skillFiles } from '../brand-skills/store.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { parseHostlist } from '../../shared/contract/settings-table.ts'
import { linkKey, recordAddresses } from '../../shared/taint/index.ts'
import { taintStore } from './taint.ts'
import { storedHostList } from './webfetch.ts'

export interface RecordLinks {
  /** Stores the addresses in a record the chat's agent is about to read (`toolLinks`: shared/taint/addresses.ts). Throws when it can't. */
  capture(chatId: string, body: string, toolLinks?: readonly string[]): Promise<void>
  /** Whether an answer in this chat copied `url` from a record, and no source the brand stands behind gives it. Throws when it can't tell. */
  copied(chatId: string, url: URL): Promise<boolean>
}

/** Whether the site is on the brand's web list, as the chat opens it: https, its usual port, no user name, the exact host. */
async function onWebList(db: D1Database, url: URL): Promise<boolean> {
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return false
  const stored = await storedHostList(db)
  // A list that breaks its own rules lists nothing, as for a fetch.
  return stored !== null && (parseHostlist(stored) ?? []).includes(url.hostname)
}

/** Whether a team skill writes this address. A person's private one doesn't count: the agent saves those with nobody's OK. */
async function inTeamSkill(db: D1Database, url: URL): Promise<boolean> {
  const key = linkKey(url)
  return key !== null && (await skillFiles(db, SYSTEM_MEMBER_ID)).some(s => recordAddresses(s.body).has(key))
}

export function recordLinks(db: D1Database, hashKey: string, now: () => number = () => Date.now()): RecordLinks {
  const store = taintStore(db, hashKey, now)
  return {
    capture: (chatId, body, toolLinks) => store.captureAddresses(chatId, body, toolLinks),
    // The two allowances are read only for an address a record held, which most answers have none of.
    copied: async (chatId, url) => await store.addressSeen(chatId, url) && !(await onWebList(db, url)) && !(await inTeamSkill(db, url)),
  }
}
