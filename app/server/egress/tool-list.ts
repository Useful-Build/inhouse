// Where a model request carries the names of the chat's connected tools. The pinned CLI announces every deferred tool's
// name in the first `role: "system"` message, after the person's words, so no other chat's prompt cache can hold it: each
// new chat writes the whole list again at the 1 hour price. A chat that started with `TOOL_LIST_CACHE` on
// (speed-switches.ts; the BrandAgent keeps it with the chat's session) is sent with that one paragraph as the last block
// of the top-level `system` instead, word for word, with a cache marker of its own.
//
// The API ties each thinking block to the `system`, tools and messages before it, and refuses (400) a request whose
// earlier part changed. So for one chat the answer must never change between calls:
// - whether the list moves is read only from the request's head, up to its first `system` message, which every later
//   call of the conversation repeats; never from what comes after it, nor from the markers, which move on every call;
// - with no marker to spare the list still moves, only without one (the API doesn't count markers as part of the prompt).
// Later announcements (a tool connected or removed mid-chat) come in later `system` messages and stay where they are.
//
// Prompt caching and preserved thinking docs read 2026-12-25:
// https://platform.claude.com/docs/en/build-with-claude/prompt-caching and /preserved-thinking.

/** The CLI's announcement, as CLI 2.1.354 writes it (pinned by runner/test/run/tool-list.test.ts). Its first sentence counts the announcements. */
const ANNOUNCED = 'The following deferred tools are now available via ToolSearch.'
const HEAD = `${ANNOUNCED} Their schemas are NOT loaded — calling them directly will fail with InputValidationError. Use ToolSearch with query "select:<name>[,<name>...]" to load tool schemas before calling them:\n`
/**
 * The names that may move: the CLI's own tools, and those of our three tool servers. A connected server's tool gets its
 * name from the hub (`HUB_TOOL_NAME`, hub/index/schemas.ts): lower case letters, digits and underscores, 50 at most, so
 * no name can hold a sentence, markup or a line break. Checked again here because `system` is the prompt's own voice.
 */
const NAME = /^(?:[A-Z][A-Za-z]{0,49}|mcp__(?:inhouse|apps|actions)__[a-z][a-z0-9_]{0,49})$/
/** The most cache markers the API takes in one request. */
const MARKERS_MAX = 4

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/**
 * Why a request went as the CLI wrote it. `side_call`: it offers no ToolSearch, so it has no list (a page summary, a web
 * search). `no_list`: the first `system` message announces none (the CLI compacted the chat, or a new CLI says it
 * another way). `shape`: the parts around it aren't as expected. `twice`: announced twice there. `name`: a name outside `NAME`.
 */
export type ToolListKept = 'side_call' | 'no_list' | 'shape' | 'twice' | 'name'
export type ToolListMove = { body: Obj; moved: true; marked: boolean } | { body: Obj; moved: false; why: ToolListKept }

/** A message's text when it is one text, as a string or as one text block (the CLI sends the second when it marks it). */
function oneText(content: unknown): string | null {
  if (typeof content === 'string') return content
  const [block, ...more] = listOf(content)
  return more.length === 0 && isObj(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : null
}

/** The cache markers on everything that can carry one: the request, its tools, `system`, and message blocks with theirs inside. */
function markersIn(body: Obj): number {
  const blocks = listOf(body.messages).flatMap(m => (isObj(m) ? listOf(m.content) : []))
  const inside = blocks.flatMap(b => (isObj(b) ? listOf(b.content) : []))
  return [body, ...listOf(body.tools), ...listOf(body.system), ...blocks, ...inside].filter(o => isObj(o) && isObj(o.cache_control)).length
}

/** The request with the first announcement of the connected tools as the last `system` block, or as it came. Pure. */
export function moveToolList(body: Obj): ToolListMove {
  const kept = (why: ToolListKept): ToolListMove => ({ body, moved: false, why })
  if (!listOf(body.tools).some(t => isObj(t) && t.name === 'ToolSearch')) return kept('side_call')
  const { system, messages } = body
  const last = listOf(system).at(-1)
  if (!Array.isArray(system) || !Array.isArray(messages) || !isObj(last) || last.type !== 'text') return kept('shape')
  // Before any answer: an announcement after one is news in a running chat, and answers may already rest on its place.
  const at = messages.findIndex(m => isObj(m) && m.role !== 'user')
  const message: unknown = messages[at]
  if (!isObj(message) || message.role !== 'system') return kept('shape')
  const text = oneText(message.content)
  if (text === null || !text.includes(ANNOUNCED)) return kept('no_list')
  if (text.split(ANNOUNCED).length > 2) return kept('twice')
  const start = text.indexOf(HEAD)
  if (start < 0 || (start > 0 && !text.startsWith('\n\n', start - 2))) return kept('shape')
  const close = text.indexOf('\n\n', start)
  const end = close < 0 ? text.length : close
  if (!text.slice(start + HEAD.length, end).split('\n').every(name => NAME.test(name))) return kept('name')
  const rest = text.slice(0, start) + text.slice(end + 2)
  // The API takes no empty text, and dropping the message would drop its other fields (the turn's effort).
  if (rest.trim() === '') return kept('shape')

  // The marker of the block before it, so a longer lifetime never follows a shorter one (the API refuses that order).
  const marked = isObj(last.cache_control) && markersIn(body) < MARKERS_MAX
  const list = { type: 'text', text: text.slice(start, end), ...(marked ? { cache_control: last.cache_control } : {}) }
  const content = typeof message.content === 'string' ? rest : [{ ...(message.content as Obj[])[0], text: rest }]
  return { body: { ...body, system: [...(system as unknown[]), list], messages: messages.with(at, { ...message, content }) }, moved: true, marked }
}
