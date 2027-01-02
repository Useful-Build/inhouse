// The small remark and rehype steps around Streamdown's own: what the old renderer did that GFM does not.
// Structural types only (the trees are mdast and hast): no unified or unist import, none is a direct dependency.

import { CHART_FENCE_WORDS } from '../../../../shared/chart-fence'
import { asRead, DIAGRAM_LANGUAGE, linkTarget, textOf, toolLinkTarget } from './policy'

interface Node { type: string; value?: string; children?: Node[]; tagName?: string; properties?: Record<string, unknown>; align?: (string | null)[] }

/**
 * Raw HTML is never passed through: it shows as the text it was written as (an answer that names `<order-id>` keeps it).
 * One exception: a bare `<br>` in a table cell is the only way Markdown can put two items on two lines, so it breaks the line.
 */
export function remarkHtmlAsText() {
  const FLOW = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition'])
  const walk = (node: Node, inCell = false) => {
    if (!node.children) return
    const cell = inCell || node.type === 'tableCell'
    node.children = node.children.map(child => {
      if (child.type !== 'html') { walk(child, cell); return child }
      if (cell && /^<br\s*\/?>$/i.test(child.value ?? '')) return { type: 'break' }
      const text: Node = { type: 'text', value: child.value ?? '' }
      return FLOW.has(node.type) ? { type: 'paragraph', children: [text] } : text
    })
  }
  // Not `walk` itself: a plugin's transform is handed the file too.
  return (tree: Node) => walk(tree)
}

/** A row with more cells than the header widens the table (the extra headers are blank): GFM would drop those cells. */
export function remarkTableWidth() {
  const walk = (node: Node) => {
    if (node.type === 'table' && node.children?.length) {
      const head = node.children[0]
      const width = Math.max(...node.children.map(r => r.children?.length ?? 0))
      const cells = head.children ?? []
      while (cells.length < width) cells.push({ type: 'tableCell', children: [] })
      head.children = cells
      node.align = Array.from({ length: width }, (_, i) => node.align?.[i] ?? null)
    }
    node.children?.forEach(walk)
  }
  return walk
}

/** `HTTPS://host/` is https: the sanitizer step reads a scheme as written and would drop an address with a capital in it. */
export function rehypeLowercaseSchemes() {
  return (tree: Node) => {
    const walk = (node: Node) => {
      if (node.type === 'element' && node.properties) {
        for (const key of ['href', 'src']) {
          const v = node.properties[key]
          if (typeof v === 'string') node.properties[key] = v.replace(/^([a-z][a-z0-9+.-]*):/i, (_, scheme: string) => `${scheme.toLowerCase()}:`)
        }
      }
      node.children?.forEach(walk)
    }
    walk(tree)
  }
}

/** Whether an address carries a user name or password: never printed beside a label (a credential, or a host hidden behind one). */
const hasCredentials = (href: string) => {
  try {
    const u = new URL(href)
    return u.username !== '' || u.password !== ''
  } catch {
    return true
  }
}

/**
 * Stage 2 S-26: in chat, a web link the answer may not open (policy.ts `linkTarget`: not a listed host) shows its address
 * as plain text after its label, `label (https://...)`, so a source the agent gave is still there to read and copy, never
 * a link. A bare address, whose label is the address, shows once. Only for an answer the server checked (the renderer adds
 * this step only then), and never one with a user name or password (a bare address is the agent's own text and shows as
 * written). Runs before the sanitizer step, which would
 * drop the address; any other blocked destination (`mailto:`, `#note`, a relative path) is left to it, as before.
 * A tool link (`toolLinks`, policy.ts `toolLinkTarget`) is a link the chat opens, so it is left as it is.
 */
export function rehypeBlockedLinkAddress({ linkHosts, toolLinks = [] }: { linkHosts: readonly string[]; toolLinks?: readonly string[] }) {
  return (tree: Node) => {
    const walk = (node: Node) => {
      if (!node.children) return
      node.children = node.children.flatMap(child => {
        walk(child)
        if (child.type !== 'element' || child.tagName !== 'a') return [child]
        const href = child.properties?.href
        if (typeof href !== 'string' || !/^https?:\/\//i.test(href)) return [child]
        const label = textOf(child)
        if (linkTarget(href, 'chat', linkHosts, label) || toolLinkTarget(href, 'chat', toolLinks, label)) return [child]
        const kept = child.children ?? []
        return asRead(label) === asRead(href) || hasCredentials(href) ? kept : [...kept, { type: 'text', value: ` (${href})` }]
      })
    }
    walk(tree)
  }
}

/** The fence language of a `pre` node (its `code` child's `language-x` class), or ''. */
function languageOf(pre: Node): string {
  const code = pre.children?.find(c => c.type === 'element' && c.tagName === 'code')
  const cls = code?.properties?.className
  return (Array.isArray(cls) ? cls.map(String) : []).find(c => c.startsWith('language-'))?.slice('language-'.length) ?? ''
}

/**
 * Numbers the code blocks and tables of the text in order (`dataMdN`), so each region and Copy button has its own name.
 * A diagram (a mermaid fence) has its own count, so "Diagram 1" does not take a code block's number; it goes on from the
 * diagrams of the chat's earlier texts (`diagramsBefore`); a chart block takes none. The last `pre` is
 * marked (`dataMdLast`): while an answer streams, it is the only one that can still be open.
 */
export function rehypeNumberBlocks({ diagramsBefore = 0 }: { diagramsBefore?: number } = {}) {
  return (tree: Node) => {
    let code = 0, table = 0, diagram = diagramsBefore
    let last: Node | undefined
    const walk = (node: Node) => {
      if (node.type === 'element' && (node.tagName === 'pre' || node.tagName === 'table')) {
        const lang = node.tagName === 'pre' ? languageOf(node) : ''
        // A chart card is named by its title, so it takes no code block's number.
        const n = node.tagName === 'table' ? ++table : lang === DIAGRAM_LANGUAGE ? ++diagram : CHART_FENCE_WORDS.has(lang.toLowerCase()) ? 0 : ++code
        node.properties = { ...node.properties, dataMdN: n }
        if (node.tagName === 'pre') last = node
      }
      node.children?.forEach(walk)
    }
    walk(tree)
    if (last) last.properties = { ...last.properties, dataMdLast: true }
  }
}
