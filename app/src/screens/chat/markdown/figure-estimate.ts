// A flowchart's size read from its source, before Mermaid has drawn it: so a diagram this browser never drew holds a box
// its own size while it draws, and nothing moves when it lands (diagram.tsx). The numbers are Mermaid 12's own for the
// way the frame draws (MERMAID_CONFIG, 14px Geist): the "neo" flowchart look, laid out by ELK. figure-estimate.test.ts
// holds them against real Mermaid and ELK. Flowcharts without subgraphs, pie charts and plain sequence diagrams are read;
// anything else (another diagram type, a subgraph, a sequence's loop or box, a statement this doesn't know, a pie or
// sequence with a config block) gives undefined, and the card keeps its fixed box.
import type { FigureSize } from './figure-cache'

/** One line of label text, top to bottom, and each further line (Mermaid's 1.1em line step). */
const LINE_PX = 18
const LINE_STEP_PX = 15.4
/** An average character of 14px Geist: only where a label wraps, and the figure's width, depend on it. */
const CHAR_PX = 7
/** A node label wraps at this width, and a node's label box is never narrower (flowchart `wrappingWidth`, `minNodeWidth`). */
const LABEL_WIDTH_PX = 120
/** A box-like node's padding around its label, across and down ("neo" look). */
const PAD_X_PX = 16
const PAD_Y_PX = 12
/** A diamond's and a circle's padding (flowchart `padding`, and the circle's own). */
const DIAMOND_PAD_PX = 15
const CIRCLE_PAD_PX = 16
/** ELK's spacing: between nodes in a layer and between layers; an edge passing through a layer takes half. */
const GAP_PX = 40
const PASS_PX = 20
/** Around the whole figure (flowchart `diagramPadding`), each side. */
const FIGURE_PAD_PX = 8

type Shape = 'box' | 'diamond' | 'circle'
interface Item { w: number; h: number }

/** Shape openers, longest first, with their closers. Everything but a diamond and a circle is drawn a box tall. */
const SHAPES: [open: string, close: string[], shape: Shape][] = [
  ['(((', [')))'], 'circle'], ['((', ['))'], 'circle'], ['([', ['])'], 'box'], ['[[', [']]'], 'box'], ['[(', [')]'], 'box'],
  ['[/', ['/]', '\\]'], 'box'], ['[\\', ['\\]', '/]'], 'box'], ['{{', ['}}'], 'box'], ['(', [')'], 'box'], ['[', [']'], 'box'],
  ['{', ['}'], 'diamond'], ['>', [']'], 'box'],
]
/** A link, with its label between pipes: `-->`, `---`, `-.->`, `==>`, `--x`, `<-->`, `~~~`, then `|label|`. */
const LINK = /^\s*(?:[<xo]?(?:-{2,}|={2,}|-\.+-)[->xo]?|~{3,})\s*(?:\|([^|]*)\|)?\s*/
/** A link with its label inline: `-- label -->`, `== label ==>`, `-. label .->`. */
const TEXT_LINK = /^\s*[<xo]?(?:--|==|-\.)\s+([^\n]*?)\s+(?:-{2,}|={2,}|\.-)[->xo]?\s*/
const ID = /^\s*([\p{L}\p{N}_]+)/u
/** Statements that style or bind a diagram rather than add to it. */
const SKIPPED = /^(?:classDef|class|style|linkStyle|click|direction|accTitle|accDescr)\b/

/** A label's lines once wrapped, as Mermaid wraps a node's: at `<br>`, then word by word to `width`. */
function wrap(label: string, width: number): string[] {
  const lines: string[] = []
  for (const part of label.split(/<br\s*\/?>/i)) {
    let line = ''
    for (const word of part.trim().split(/\s+/)) {
      const next = line ? `${line} ${word}` : word
      if (line && next.length * CHAR_PX > width) { lines.push(line); line = word } else line = next
    }
    lines.push(line)
  }
  return lines
}

const textOf = (lines: string[]): Item => ({
  w: Math.max(...lines.map(l => l.length * CHAR_PX)),
  h: LINE_PX + (lines.length - 1) * LINE_STEP_PX,
})

function nodeSize(label: string, shape: Shape): Item {
  if (shape === 'circle') {
    const t = textOf(wrap(label, Infinity))
    const d = Math.hypot(t.w, t.h) + 2 * CIRCLE_PAD_PX
    return { w: d, h: d }
  }
  const t = textOf(wrap(label, LABEL_WIDTH_PX))
  const w = Math.max(t.w, LABEL_WIDTH_PX)
  if (shape === 'diamond') {
    const s = w + t.h + 2 * DIAMOND_PAD_PX
    return { w: s, h: s }
  }
  return { w: w + 2 * PAD_X_PX, h: t.h + 2 * PAD_Y_PX }
}

/** The source's nodes and links, or undefined for anything it doesn't read. */
function parse(body: string): { nodes: Map<string, Item>; edges: [string, string][] } | undefined {
  const labels = new Map<string, { label: string; shape: Shape }>()
  const edges: [string, string][] = []
  let labelled = 0
  for (const raw of body.split(/[\n;]/)) {
    let s = raw.trim()
    if (!s || s.startsWith('%%') || SKIPPED.test(s)) continue
    if (/^(?:subgraph|end)\b/.test(s)) return undefined
    let previous: string[] = []
    let label: string | undefined
    for (;;) {
      // A group of nodes, joined by `&`.
      const group: string[] = []
      for (;;) {
        const id = ID.exec(s)
        if (!id) return undefined
        s = s.slice(id[0].length)
        const node = id[1]!
        const opened = SHAPES.find(([open]) => s.startsWith(open))
        if (s.startsWith('@{')) {
          const end = s.indexOf('}')
          if (end === -1) return undefined
          labels.set(node, { label: /label:\s*"([^"]*)"/.exec(s.slice(0, end))?.[1] ?? node, shape: 'box' })
          s = s.slice(end + 1)
        } else if (opened) {
          const [open, closers, shape] = opened
          s = s.slice(open.length)
          let text: string
          if (s.startsWith('"')) {
            const end = s.indexOf('"', 1)
            if (end === -1) return undefined
            text = s.slice(1, end)
            s = s.slice(end + 1)
          } else text = ''
          const ends = closers.map(c => s.indexOf(c)).filter(i => i !== -1)
          if (ends.length === 0) return undefined
          const end = Math.min(...ends)
          labels.set(node, { label: text || s.slice(0, end), shape })
          s = s.slice(end + closers.find(c => s.startsWith(c, end))!.length)
        } else if (!labels.has(node)) labels.set(node, { label: node, shape: 'box' })
        s = s.replace(/^:::[\w-]+/, '')
        group.push(node)
        const and = /^\s*&\s*/.exec(s)
        if (!and) break
        s = s.slice(and[0].length)
      }
      for (const from of previous) {
        for (const to of group) {
          // A link's label is a node of its own in the layout, between its ends. A loop on one node sits beside it.
          if (from === to) continue
          if (label?.trim()) {
            const mid = `\u0000${labelled++}`
            labels.set(mid, { label, shape: 'box' })
            edges.push([from, mid], [mid, to])
          } else edges.push([from, to])
        }
      }
      if (!s.trim()) break
      const link = TEXT_LINK.exec(s) ?? LINK.exec(s)
      if (!link) return undefined
      label = link[1]
      s = s.slice(link[0].length)
      previous = group
    }
  }
  if (labels.size === 0) return undefined
  const nodes = new Map<string, Item>()
  for (const [id, { label, shape }] of labels) nodes.set(id, id.startsWith('\u0000') ? textOf(wrap(label, Infinity)) : nodeSize(label, shape))
  return { nodes, edges }
}

/** Each node's layer: the longest path to it, with links that close a loop left out (as ELK reverses them). */
function layers(ids: string[], edges: [string, string][]): Map<string, number> {
  const out = new Map(ids.map(id => [id, [] as string[]]))
  const state = new Map<string, 'open' | 'done'>()
  const order: string[] = []
  const forward: [string, string][] = []
  const visit = (id: string) => {
    state.set(id, 'open')
    for (const to of out.get(id)!) {
      if (state.get(to) === 'open') continue
      forward.push([id, to])
      if (!state.has(to)) visit(to)
    }
    state.set(id, 'done')
    order.push(id)
  }
  for (const [from, to] of edges) out.get(from)!.push(to)
  for (const id of ids) if (!state.has(id)) visit(id)
  const layer = new Map(ids.map(id => [id, 0]))
  const into = new Map(ids.map(id => [id, [] as string[]]))
  for (const [from, to] of forward) into.get(to)!.push(from)
  for (const id of [...order].reverse()) for (const from of into.get(id)!) layer.set(id, Math.max(layer.get(id)!, layer.get(from)! + 1))
  // A node nothing links into sits just before the first node it links to (ELK keeps its links short).
  for (const id of order) {
    const next = forward.filter(([from]) => from === id).map(([, to]) => layer.get(to)!)
    if (into.get(id)!.length === 0 && next.length > 0) layer.set(id, Math.min(...next) - 1)
  }
  return layer
}

/**
 * The figure's natural size (its svg's width and height) from its source: a flowchart without subgraphs, a pie chart or
 * a plain sequence diagram; undefined for any other source. A flowchart's height is Mermaid's within a pixel for chains,
 * forks, merges, link labels, wrapped labels and any tree drawn down that branches at most two ways
 * (figure-estimate.test.ts); near for other graphs. A pie's and a sequence's height is Mermaid's own sum. Widths are
 * near: they take an average character, and only matter for a figure wider than its card.
 */
export function estimateFigureSize(source: string): FigureSize | undefined {
  const bare = source.replace(/^\s*---\n[\s\S]*?\n---\s*\n/, '').replace(/%%\{[\s\S]*?\}%%/g, '')
  const lines = bare.split('\n')
  const first = lines.findIndex(l => l.trim() && !l.trim().startsWith('%%'))
  const kind = /^\s*(\w+)/.exec(lines[first] ?? '')?.[1]
  // A config block can move a pie's legend or a sequence's actors, which these sums don't follow.
  if (kind === 'pie' || kind === 'sequenceDiagram') return bare === source ? (kind === 'pie' ? pieSize : sequenceSize)(lines.slice(first)) : undefined
  const header = /^\s*(?:flowchart|graph)(?:\s+(TB|TD|BT|LR|RL))?\s*(?:;|$)(.*)$/i.exec(lines[first] ?? '')
  if (!header) return undefined
  const graph = parse([header[2] ?? '', ...lines.slice(first + 1)].join('\n'))
  if (!graph) return undefined
  const across = /^(LR|RL)$/i.test(header[1] ?? '')
  const ids = [...graph.nodes.keys()]
  const layer = layers(ids, graph.edges)
  const count = Math.max(...layer.values()) + 1
  // Per layer: its nodes, and the links passing through it.
  const members: Item[][] = Array.from({ length: count }, () => [])
  const passing: number[] = Array.from({ length: count }, () => 0)
  for (const id of ids) members[layer.get(id)!]!.push(graph.nodes.get(id)!)
  // A node's links fanning out to later layers, or in from earlier ones, each turn in a lane of the gap next to it:
  // three neighbours fit the gap, and each two more widen it by a lane. Links between the same two nodes share a lane.
  const out = new Map<string, Set<string>>()
  const into = new Map<string, Set<string>>()
  const add = (fans: Map<string, Set<string>>, id: string, other: string) => fans.set(id, (fans.get(id) ?? new Set()).add(other))
  for (const [from, to] of graph.edges) {
    const [first, last] = layer.get(from)! < layer.get(to)! ? [from, to] : [to, from]
    if (!out.get(first)?.has(last)) for (let i = layer.get(first)! + 1; i < layer.get(last)!; i++) passing[i]!++
    add(out, first, last)
    add(into, last, first)
  }
  const lanes: number[] = Array.from({ length: count }, () => 0)
  const widen = (gap: number, fan: number) => { if (gap >= 0 && gap < count - 1) lanes[gap] = Math.max(lanes[gap]!, Math.floor(Math.max(0, fan - 2) / 2)) }
  for (const [id, to] of out) widen(layer.get(id)!, to.size)
  for (const [id, from] of into) widen(layer.get(id)! - 1, from.size)
  // Along the flow: each layer as deep as its deepest node, a gap between layers (wider for a fan). Across it: the
  // layer's nodes side by side with a gap between, and room for each link passing through.
  const along = (dim: 'w' | 'h') => members.reduce((sum, m) => sum + Math.max(0, ...m.map(n => n[dim])), 0) + (count - 1) * GAP_PX + lanes.reduce((a, b) => a + b, 0) * PASS_PX
  const side = (dim: 'w' | 'h') => Math.max(...members.map((m, i) => m.reduce((sum, n) => sum + n[dim], 0) + Math.max(0, m.length - 1) * GAP_PX + passing[i]! * PASS_PX))
  const w = (across ? along('w') : side('w')) + 2 * FIGURE_PAD_PX
  const h = (across ? side('h') : along('h')) + 2 * FIGURE_PAD_PX
  return { w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100 }
}

/** A pie (Mermaid's pie renderer): a 450 px chart, the legend to its right as wide as its longest label, the title over it. */
const PIE_PX = 450
const PIE_MARGIN_PX = 40
/** A legend row's swatch and the space after it. */
const LEGEND_PX = 18 + 4

function pieSize(lines: string[]): FigureSize | undefined {
  const head = /^\s*pie(\s+showData)?(?:\s+title\s+(.*))?\s*$/.exec(lines[0]!)
  if (!head) return undefined
  const showData = head[1] !== undefined
  let title = head[2]?.trim() ?? ''
  const labels: string[] = []
  for (const raw of lines.slice(1)) {
    const s = raw.trim()
    if (!s || s.startsWith('%%') || /^acc(?:Title|Descr)\b/.test(s)) continue
    const t = /^title\s+(.*)$/.exec(s)
    if (t) { title = t[1]!.trim(); continue }
    if (s === 'showData') return undefined
    const slice = /^"([^"]*)"\s*:\s*([\d.]+)$/.exec(s)
    if (!slice) return undefined
    labels.push(showData ? `${slice[1]} [${slice[2]}]` : slice[1]!)
  }
  if (labels.length === 0) return undefined
  const legend = Math.max(...labels.map(l => l.length * CHAR_PX))
  const titleWidth = title.length * CHAR_PX
  const left = Math.min(0, PIE_PX / 2 - titleWidth / 2)
  const right = Math.max(PIE_PX + PIE_MARGIN_PX + LEGEND_PX + legend, PIE_PX / 2 + titleWidth / 2)
  return { w: right - left, h: PIE_PX }
}

/**
 * A sequence diagram (Mermaid's sequence renderer, its defaults): the actors' row at the top and again at the foot, a
 * step down for each message and note, as many lines tall as its text. Across: each actor's box, and between two
 * neighbours the widest message that starts at the left one.
 */
const SEQ_BASE_PX = 219
const SEQ_TITLE_PX = 40
/** A message: its margin and each line of its text; a message to its own actor loops down by more. */
const SEQ_MESSAGE_PX = 28
const SEQ_SELF_PX = 30
/** A note: its margins and each line of its text. */
const SEQ_NOTE_PX = 30
const SEQ_LINE_PX = 18
/** An actor's box (at least, or its label and padding), the space between two, and the figure's margin across. */
const SEQ_ACTOR_PX = 150
const SEQ_ACTOR_PAD_PX = 20
const SEQ_ACTOR_GAP_PX = 50
const SEQ_MESSAGE_PAD_PX = 70
const SEQ_MARGIN_X_PX = 50
/** A note beside the first or last actor reaches out past it. */
const SEQ_NOTE_SIDE_PX = 100

/** Statements a plain sequence diagram may hold that add no height. */
const SEQ_QUIET = /^(?:autonumber|activate|deactivate|accTitle|accDescr)\b/
/** A message: from, arrow, to (an activation mark may lead it), then its text. */
const SEQ_MESSAGE = /^([\p{L}\p{N}_]+)\s*(?:<<)?(?:-{1,2}(?:>>|>|x|\)))\s*[+-]?\s*([\p{L}\p{N}_]+)\s*:(.*)$/u

function sequenceSize(lines: string[]): FigureSize | undefined {
  if (!/^\s*sequenceDiagram\s*$/.test(lines[0]!)) return undefined
  const actors: string[] = []
  const labels = new Map<string, string>()
  const meet = (id: string) => { if (!actors.includes(id)) actors.push(id) }
  /** Per actor, the widest message that starts at it and passes its right neighbour's side. */
  const reach = new Map<string, number>()
  let h = SEQ_BASE_PX
  let sideNote = false
  for (const raw of lines.slice(1)) {
    const s = raw.trim()
    if (!s || s.startsWith('%%') || SEQ_QUIET.test(s)) continue
    const title = /^title\s*:?\s*(.*)$/.exec(s)
    if (title) { h += SEQ_TITLE_PX; continue }
    const actor = /^(?:participant|actor)\s+([\p{L}\p{N}_]+)(?:\s+as\s+(.+))?$/u.exec(s)
    if (actor) {
      if (actor[2]?.includes('<br')) return undefined
      meet(actor[1]!)
      labels.set(actor[1]!, actor[2]?.trim() ?? actor[1]!)
      continue
    }
    const note = /^note\s+(left of|right of|over)\s+([\p{L}\p{N}_]+)(?:\s*,\s*([\p{L}\p{N}_]+))?\s*:(.*)$/iu.exec(s)
    if (note) {
      meet(note[2]!)
      if (note[3]) meet(note[3])
      if (!note[4]!.trim()) return undefined
      if (note[1]!.toLowerCase() !== 'over') sideNote = true
      h += SEQ_NOTE_PX + lineCount(note[4]!) * SEQ_LINE_PX
      continue
    }
    const message = SEQ_MESSAGE.exec(s)
    if (!message) return undefined
    const [, from, to, text] = message as unknown as [string, string, string, string]
    if (!text.trim()) return undefined
    meet(from)
    meet(to)
    h += SEQ_MESSAGE_PX + lineCount(text) * SEQ_LINE_PX + (from === to ? SEQ_SELF_PX : 0)
    if (from !== to) {
      const left = actors.indexOf(from) < actors.indexOf(to) ? from : to
      const widest = Math.max(...text.split(/<br\s*\/?>/i).map(l => l.trim().length * CHAR_PX))
      reach.set(left, Math.max(reach.get(left) ?? 0, widest + SEQ_MESSAGE_PAD_PX))
    }
  }
  if (actors.length === 0) return undefined
  const box = (id: string) => Math.max(SEQ_ACTOR_PX, (labels.get(id) ?? id).length * CHAR_PX + SEQ_ACTOR_PAD_PX)
  let w = box(actors[0]!) + 2 * SEQ_MARGIN_X_PX + (sideNote ? SEQ_NOTE_SIDE_PX : 0)
  for (let i = 1; i < actors.length; i++) {
    const between = (box(actors[i - 1]!) + box(actors[i]!)) / 2 + SEQ_ACTOR_GAP_PX
    w += Math.max(between, reach.get(actors[i - 1]!) ?? 0) - (box(actors[i - 1]!) + box(actors[i]!)) / 2 + box(actors[i]!)
  }
  return { w, h }
}

const lineCount = (text: string) => text.split(/<br\s*\/?>/i).length
