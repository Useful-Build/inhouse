// What the chat's renderer draws of a parsed Markdown text (src/screens/chat/markdown/renderer.tsx), node by node and in
// order: one reading of the parser's tree for the two checks that need it. The typed-link check compares a person's
// paste with it (shared/typed-links-drawn.ts, where the choices the renderer makes are spelled out), and the answer
// link check reads the addresses it holds across nodes (shared/answer-links.ts). The differential test
// (src/screens/chat/markdown/drawn-text.differential.test.ts) holds it against the real renderer.

/** A parsed node (mdast), read by shape. */
export interface Node {
  type: string
  value?: string
  alt?: string | null
  url?: string
  title?: string | null
  identifier?: string
  children?: Node[]
}
/**
 * A stretch of drawn text. With a `group`, the renderer draws it or leaves it out, the same way for the whole group.
 * `shown`: a link's address in brackets, which the renderer draws after the link, a space before it, when it blocks the
 * link in a checked answer; link by link, so each is in or out on its own. `node`: the node the text is of (a text or
 * code node, an image for its alt or address, a footnote call for its number, a link or reference for its shown
 * address, a block for the line break after it).
 */
export interface Piece { text: string; group?: string; shown?: true; node: Node }

/** Nodes the renderer draws as a block: a line of their own. */
const BLOCK = new Set(['paragraph', 'heading', 'blockquote', 'list', 'listItem', 'table', 'tableRow', 'thematicBreak'])
/** Nodes whose `html` child is a block of its own (renderer plugins.ts `remarkHtmlAsText`). */
const FLOW = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition'])
const ORIGIN = 'https://app.invalid'

/** The choice an image belongs to: the renderer loads it or draws its alt by its host (policy.ts `chatUrl`). */
function imageGroup(url: string | undefined): string {
  try {
    const u = new URL(url ?? '', ORIGIN)
    return `img:${u.protocol}//${u.host}`
  } catch (e) {
    if (e instanceof TypeError) return 'img:?'
    throw e
  }
}

/** The ASCII characters `normalizeUri` keeps as written (its `[!#$&-;=?-Z_a-z~]`, each range spelled out). */
const KEPT_IN_HREF = /[!#$&'()*+,\-./0-9:;=?@A-Z_a-z~]/
/**
 * A link's destination as the renderer holds it (`href`: mdast-util-to-hast runs micromark-util-sanitize-uri's
 * `normalizeUri` over it, rewritten here): a percent sign before two letters or digits is kept, any other character
 * outside `KEPT_IN_HREF` is percent-encoded. The differential test compares it with what the renderer draws.
 */
function shownHref(url: string): string {
  let out = ''
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i)
    const ch = url[i]!
    if (c === 37 && /^[0-9a-z]{2}$/i.test(url.slice(i + 1, i + 3))) { out += url.slice(i, i + 3); i += 2 }
    else if (c < 128) out += KEPT_IN_HREF.test(ch) ? ch : encodeURIComponent(ch)
    else if (c >= 0xd800 && c <= 0xdfff) {
      const next = url.charCodeAt(i + 1)
      if (c < 0xdc00 && next >= 0xdc00 && next <= 0xdfff) { out += encodeURIComponent(ch + url[i + 1]!); i++ }
      else out += encodeURIComponent('\ufffd')
    } else out += encodeURIComponent(ch)
  }
  return out
}

/** What the renderer draws of a parsed text, in order, and every destination and title it holds. */
export function piecesOf(tree: Node): { pieces: Piece[]; addresses: string[] } {
  // The first definition of a label is the one a reference resolves to (CommonMark; mdast-util-to-hast does the same).
  const definitions = new Map<string, Node>()
  const notes = new Map<string, Node>()
  const collect = (n: Node) => {
    const id = n.identifier ?? ''
    if (n.type === 'definition' && !definitions.has(id)) definitions.set(id, n)
    if (n.type === 'footnoteDefinition' && !notes.has(id)) notes.set(id, n)
    n.children?.forEach(collect)
  }
  collect(tree)
  const pieces: Piece[] = []
  const addresses: string[] = []
  /** Footnotes in the order their first call is drawn: a call's number is its place here, from 1. */
  const order: string[] = []
  const say = (text: string, node: Node, group?: string) => { if (text !== '') pieces.push(group === undefined ? { text, node } : { text, group, node }) }
  const address = (n: Node | undefined) => {
    if (n?.url) addresses.push(n.url)
    if (n?.title) addresses.push(n.title)
  }
  // An image is an `<img>` (no text) or its alt, by its host. With no alt it draws nothing, or its address where the
  // component is reached (components.tsx `Image`): in the chat only a listed host's is, so that too is a choice by host,
  // apart from the alt's (an unlisted host's alt is drawn, its bare address is not).
  const image = (n: Node, to: Node | undefined) => {
    address(to)
    if (n.alt) say(n.alt, n, imageGroup(to?.url))
    else say(to?.url ?? '', n, `src:${imageGroup(to?.url)}`)
  }
  // A definition's address is drawn once for each reference to it: written out once, so the work here stays linear in
  // the tree however many references name one long definition.
  const hrefs = new Map<Node, string>()
  const shownTexts = new Map<string, string>()
  const shownOf = (href: string): string => {
    let text = shownTexts.get(href)
    if (text === undefined) shownTexts.set(href, text = `(${href})`)
    return text
  }
  const hrefOf = (to: Node | undefined): string => {
    if (!to?.url) return ''
    let href = hrefs.get(to)
    if (href === undefined) hrefs.set(to, href = shownHref(to.url))
    return href
  }
  const walk = (n: Node, parent: Node) => {
    switch (n.type) {
      case 'text': case 'inlineCode': say(n.value ?? '', n); return
      case 'code': say(`\n${n.value ?? ''}\n`, n); return
      case 'html':
        if (FLOW.has(parent.type)) say('\n', n)
        say(n.value ?? '', n, 'html')
        if (FLOW.has(parent.type)) say('\n', n)
        return
      case 'break': say('\n', n); return
      case 'image': image(n, n); return
      case 'imageReference': image(n, definitions.get(n.identifier ?? '')); return
      case 'definition': address(n); return
      case 'footnoteReference': {
        const id = n.identifier ?? ''
        if (!order.includes(id)) order.push(id)
        say(String(order.indexOf(id) + 1), n)
        return
      }
      case 'footnoteDefinition': return
      default: {
        const to = n.type === 'link' ? n : n.type === 'linkReference' ? definitions.get(n.identifier ?? '') : undefined
        address(to)
        if (n.children === undefined) say(n.value ?? '', n)
        else for (const c of n.children) walk(c, n)
        // After a web link, its address in brackets when the renderer blocks it in a checked answer. Written for every
        // one: the renderer leaves it out for a label that reads as the address, or an address with a user name.
        const href = hrefOf(to)
        if (/^https?:\/\//i.test(href)) pieces.push({ text: shownOf(href), shown: true, node: n })
        if (n.type === 'tableCell') say('\t', n)
        if (BLOCK.has(n.type)) say('\n', n)
      }
    }
  }
  walk(tree, tree)
  // The footnotes, after the text, in the order of their numbers (a call inside one numbers the next); then any that
  // no call names (the renderer leaves those out: written all the same).
  const drawn = new Set<string>()
  for (;;) {
    const id = order.find(i => !drawn.has(i)) ?? [...notes.keys()].find(i => !drawn.has(i))
    if (id === undefined) break
    drawn.add(id)
    const note = notes.get(id)
    if (note === undefined) continue
    say('\n', note)
    for (const c of note.children ?? []) walk(c, note)
  }
  return { pieces, addresses }
}
