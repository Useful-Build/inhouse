// The demo's long-chat hook (mock-data.ts, `longChat`): the stored messages of a chat of many turns, so the thread is read in
// pages like any stored chat. Invented, and each turn a little different (a short answer, a list, a longer one with a bold
// figure) so no two rows are alike.
import type { ChatThread, StoredMessage } from './types'
import type { TraceKey } from './data'
import { LONG_THREAD_ID, longChatParts, longChatTurns } from './mock-data'

const ITEMS = ['Slate', 'Sage', 'Sand', 'Moss', 'Clay', 'Dune']

function answer(n: number): string {
  const stock = 120 + ((n * 37) % 900)
  const item = ITEMS[n % ITEMS.length]
  const rate = 4 + (n % 17)
  const day = 1 + (n % 27)
  switch (n % 3) {
    case 0: return `${item} has ${stock} in stock, selling about ${rate} a day.`
    case 1: return `Three things stand out for ${item}:\n\n- ${stock} in stock, ${Math.floor(stock / rate)} days of cover.\n- Returns are ${1 + (n % 6)}% of orders.\n- The next purchase order lands on the ${day}th.`
    default: return `**${item}** is the one to watch this week. Stock is ${stock}, and it sold ${stock % 97} units since Monday.\n\nI'd reorder before the ${day}th so the gap stays under a week, and I'd hold the discount until the new stock is in.`
  }
}

/** The hook's long chat as stored messages, oldest first by stored position: `turns` questions, each answered in `longChatParts` text messages (one by default). Any other chat: none. */
export function longThreadMessages(id: string, k: { chats: readonly ChatThread[]; traceKey(t: string): TraceKey }): StoredMessage[] {
  const chat = id === LONG_THREAD_ID ? k.chats.find(c => c.id === id) : undefined
  if (!chat || longChatTurns === undefined) return []
  const { at } = chat
  const trace = k.traceKey('friday')
  const id22 = (kind: string, n: number) => `${kind}_${`L${n.toString(36).padStart(6, '0')}`.padEnd(22, '0')}`
  const runId = id22('r', 0)
  const out: StoredMessage[] = []
  for (let n = 0; n < longChatTurns; n++) {
    const turnId = id22('t', n)
    out.push({ id: `${turnId}.u`, role: 'user', text: `How is ${ITEMS[n % ITEMS.length]} doing? (${n + 1})`, turnId, runId, pos: out.length, at })
    // An answer of several messages: notes on the way, then the answer itself.
    for (let i = 0; i < longChatParts; i++) {
      const text = i === longChatParts - 1 ? answer(n) : `Looking at ${ITEMS[(n + i) % ITEMS.length]}'s stock and sales (step ${i + 1}).`
      out.push({ id: `${turnId}.${i}`, role: 'agent', part: { type: 'text', text }, trace, model: 'sonnet', at, turnId, runId, pos: out.length })
    }
  }
  return out
}
