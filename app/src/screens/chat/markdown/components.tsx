// How each markdown element looks, on the app's tokens. One set per look, built once (Streamdown re-renders only what
// changed, and only while the components keep their identity). Every element Streamdown knows is set here, so none of
// its own Tailwind classes (which this app's build never generates) reach the page.
import { createContext, useContext } from 'react'
import type { ComponentProps } from 'react'
import type { Components, ExtraProps } from 'streamdown'
import { cn } from '@/lib/utils'
import { CodeSnippet } from '../../../ui/code-snippet'
import { Button, Icon } from '../../../ui'
import { copyText } from '../copy'
import { CHART_FENCE_WORDS } from '../../../../shared/chart-fence'
import { ChartFence } from './chart-frame'
import { Diagram } from './diagram'
import { OpenFenceContext, UncheckedContext } from './open-fence'
import { numberLike } from './table-cells'
import { DIAGRAM_LANGUAGE, imageSrc, linkTarget, pageType, textOf as drawnText, toolLinkTarget } from './policy'
import { ToolLink } from './tool-link'
import type { Look } from './policy'

type HastNode = NonNullable<ExtraProps['node']>
type Props<K extends keyof HTMLElementTagNameMap> = ComponentProps<K> & ExtraProps

/** The text the renderer draws of a node and everything inside it (a picture as its words: policy.ts `textOf`). */
const textOf = (node: HastNode | undefined): string => (node ? drawnText(node as never) : '')

/** A chart's source line that is one web address and nothing else. */
const SOURCE_ADDRESS = /^(?:https?:\/\/|www\.)\S+$/i
const ANCHOR = 'font-medium underline underline-offset-2 hover:text-foreground-2'
const HEADING_LOOK = ['text-xl font-semibold tracking-section', 'text-lg font-semibold', 'text-md font-semibold']

/** The chat page has no h1 or h2 of its own (its title is in the top bar), so an answer's # is an h2, ## an h3 and so on down to h6. */
const CHAT_TAGS = ['h2', 'h3', 'h4', 'h5', 'h6', 'h6'] as const
/** A page's document has its own h1 above it, so # and ## are both its h2, a section heading, with room above it. */
const PAGE_TAGS = ['h2', 'h2', 'h3', 'h4', 'h5', 'h6'] as const

const listClass = (look: Look, ordered: boolean) => cn(
  ordered ? 'list-decimal' : 'list-disc',
  look === 'page' ? 'flex max-w-reading-measure flex-col gap-1.25 pl-5 marker:text-muted-foreground marker:tabular-nums [li_&]:mt-1.25'
    : pageType(look) ? 'flex max-w-reading-measure flex-col gap-2.5 pl-6.5 marker:text-foreground-3 marker:tabular-nums [li_&]:mt-2.5' : 'flex flex-col gap-1 pl-5 [li_&]:mt-1',
)

/**
 * The hosts a link or image may go to, read by the `a` and `img` overrides. A context rather than part of the component
 * set: a set built per host list would give every element a new component type when the list fills in at the end of an
 * answer, and React would remount the whole answer (a drawn diagram would draw again, focus and scroll inside it lost).
 */
export const LinkHostsContext = createContext<readonly string[]>([])
/** The part's tool links (the server's stamp), read by the `a` and `img` overrides; a context for the same reason. */
export const ToolLinksContext = createContext<readonly string[]>([])
/** Inside a link: a picture in it is only its words (a link can't hold another). */
const InLinkContext = createContext(false)

/** An answer's code block; the last one stays plain while its fence is still open (the answer is still writing it). */
function Code({ text, lang, name, last }: { text: string; lang: string; name: string; last: boolean }) {
  const live = useContext(OpenFenceContext) && last
  return <CodeSnippet text={text} lang={lang} live={live} label={name.replace(/^c/, 'C')} copyLabel={`Copy ${name}`} onCopy={t => copyText(t, 'Code copied')} />
}

/** The fence word for a message a person sends themselves (server/prompt/outcome.ts asks for it): its words as written, and Copy. */
const MESSAGE_LANGUAGE = 'message'
function Message({ text, last }: { text: string; last: boolean }) {
  // Copy waits for the whole message: a press while the answer still writes it would take half.
  const live = useContext(OpenFenceContext) && last
  return (
    <section aria-label="Message to send" data-md-message>
      <div className="flex items-center gap-3">
        <span className="flex-1 text-base font-semibold">Message to send</span>
        <Button variant="outline" size="sm" disabled={live} onClick={() => copyText(text, 'Message copied')}><Icon name="content_copy" size={15} />Copy message</Button>
      </div>
      <div className="mt-3 rounded-xl bg-draft-sheet px-4 py-3.5 text-base leading-prose whitespace-pre-wrap text-foreground-2 wrap-anywhere">{text}</div>
    </section>
  )
}

function build(look: Look): Components {
  const page = pageType(look)
  function Link({ href, children, node }: Props<'a'>) {
    const label = textOf(node)
    const unchecked = useContext(UncheckedContext)
    const tool = toolLinkTarget(href, look, useContext(ToolLinksContext), label, unchecked)
    const to = linkTarget(href, look, useContext(LinkHostsContext), label, unchecked)
    if (tool) return <ToolLink to={tool}><InLinkContext value>{children}</InLinkContext></ToolLink>
    if (!to) return <>{children}</>
    return <a href={to.href} {...(to.external ? { target: '_blank', rel: 'noreferrer' } : {})} className={ANCHOR}><InLinkContext value>{children}</InLinkContext></a>
  }
  // A picture on another site never loads (the page's CSP allows only its own: it would be a broken box): a listed host's
  // is its words as a link to it, opened in a new tab; any other is its words. With no words it is its address, which
  // the stored drawn text holds (shared/markdown-pieces.ts `image`).
  function Image({ src, alt }: Props<'img'>) {
    const hosts = useContext(LinkHostsContext)
    const unchecked = useContext(UncheckedContext)
    const inLink = useContext(InLinkContext)
    const url = typeof src === 'string' ? imageSrc(src, look, hosts, unchecked) : null
    const words = alt || (typeof src === 'string' ? src : '')
    const tool = toolLinkTarget(typeof src === 'string' ? src : undefined, look, useContext(ToolLinksContext), words, unchecked)
    if (tool && !inLink) return <ToolLink to={tool} picture>{words}</ToolLink>
    return url && !inLink ? <a href={url} target="_blank" rel="noreferrer" data-md-picture className={ANCHOR}>{words}</a> : <>{words}</>
  }
  // A chart's source line: a web address and nothing else is a link when the answer's own link rules allow it (the
  // `a` override's checks); anything else is its words.
  function ChartSourceLine({ text }: { text: string }) {
    const unchecked = useContext(UncheckedContext)
    const hosts = useContext(LinkHostsContext)
    const toolLinks = useContext(ToolLinksContext)
    if (!SOURCE_ADDRESS.test(text)) return <>{text}</>
    // GFM's autolink reads a bare `www.` address as http; `linkTarget` upgrades it as it does in an answer.
    const href = /^www\./i.test(text) ? `http://${text}` : text
    const tool = toolLinkTarget(href, look, toolLinks, text, unchecked)
    const to = linkTarget(href, look, hosts, text, unchecked)
    if (tool) return <ToolLink to={tool}>{text}</ToolLink>
    if (!to) return <>{text}</>
    return <a href={to.href} {...(to.external ? { target: '_blank', rel: 'noreferrer' } : {})} className={ANCHOR}>{text}</a>
  }
  // On a page, text keeps a readable measure while tables and code blocks use the full width.
  const measure = page && 'max-w-reading-measure'
  const heading = (level: number) => function Heading({ children }: Props<'h2'>) {
    const Tag = (page ? PAGE_TAGS : CHAT_TAGS)[level - 1]
    if (look === 'page') return <Tag className={cn('font-medium tracking-card text-foreground not-first:mt-5.5', measure, level <= 3 ? 'text-doc-heading' : 'text-md')}>{children}</Tag>
    return page
      ? <Tag className={cn('leading-card font-semibold tracking-section not-first:mt-6', measure, level <= 2 ? 'text-xl' : 'text-lg')}>{children}</Tag>
      : <Tag className={`-mb-3 leading-heading ${HEADING_LOOK[Math.min(level, 3) - 1]}`}>{children}</Tag>
  }
  return {
    h1: heading(1), h2: heading(2), h3: heading(3), h4: heading(4), h5: heading(5), h6: heading(6),
    p: ({ children }: Props<'p'>) => <p className={cn(measure)}>{children}</p>,
    strong: ({ children }: Props<'strong'>) => <strong className={look === 'page' ? 'font-medium text-foreground' : 'font-semibold'}>{children}</strong>,
    hr: () => <hr className="border-0 border-t border-divider" />,
    blockquote: ({ children }: Props<'blockquote'>) => <blockquote className={cn('flex flex-col gap-3 border-l-2 border-border-strong pl-3.5 text-foreground-2', measure)}>{children}</blockquote>,
    ul: ({ children }: Props<'ul'>) => <ul className={listClass(look, false)}>{children}</ul>,
    ol: ({ children, start }: Props<'ol'>) => <ol start={start} className={listClass(look, true)}>{children}</ol>,
    li: ({ children }: Props<'li'>) => <li className={cn(page && 'pl-1')}>{children}</li>,
    code: ({ children }: Props<'code'>) => <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-sm">{children}</code>,
    a: Link,
    img: Image,
    // The sanitizer step turns a link or image it blocks into a span of its text: plain text, as the old renderer showed it.
    span: ({ children }: Props<'span'>) => <>{children}</>,
    // A task list's box (`- [ ] x`): shown, not editable, and named.
    input: ({ checked }: Props<'input'>) => <input type="checkbox" checked={!!checked} readOnly disabled aria-label={checked ? 'Done' : 'To do'} className="mr-1.5 align-middle" />,
    // A code block: its text and language come from the tree (the `code` inside), not from rendered children.
    pre: ({ node }: Props<'pre'>) => {
      const code = node?.children.find((c): c is HastNode => c.type === 'element' && c.tagName === 'code')
      // The tree's code text ends with a newline the fence did not hold.
      const text = textOf(code).replace(/\n$/, '')
      const cls = code?.properties?.className
      const lang = (Array.isArray(cls) ? cls.map(String) : []).find(c => c.startsWith('language-'))?.slice('language-'.length) ?? ''
      const n = Number(node?.properties?.dataMdN)
      // A mermaid fence is a diagram (Mermaid loads with the first one drawn); its numbering is its own. While its words are
      // unchecked (live) it is the diagram's box, waiting: it draws once its stored, checked text takes over, in place.
      if (lang === DIAGRAM_LANGUAGE) return <Diagram source={text} n={n} last={node?.properties?.dataMdLast === true} />
      // A chart block draws as a chart card (chart.tsx); its fence word may be its type (```bar).
      if (CHART_FENCE_WORDS.has(lang.toLowerCase())) return <ChartFence source={text} word={lang.toLowerCase()} last={node?.properties?.dataMdLast === true} Source={ChartSourceLine} />
      if (lang === MESSAGE_LANGUAGE) return <Message text={text} last={node?.properties?.dataMdLast === true} />
      const name = `code block ${n}${lang ? `, ${lang}` : ''}`
      return <Code text={text} lang={lang} name={name} last={node?.properties?.dataMdLast === true} />
    },
    table: ({ children, node }: Props<'table'>) => {
      const n = Number(node?.properties?.dataMdN)
      // The first three named columns name the table.
      const head = node?.children.find((c): c is HastNode => c.type === 'element' && c.tagName === 'thead')
      const names = textOfCells(head)
      const cols = names.slice(0, 3).filter(Boolean).join(', ')
      return (
        // Focusable so a keyboard can scroll a wide table sideways.
        <div data-md-table role="region" aria-label={cols ? `Table ${n}: ${cols}` : `Table ${n}`} tabIndex={0} className={cn('min-w-0 overflow-x-auto', look === 'page' ? 'my-1 max-w-reading-measure' : 'rounded-xl border border-border')}>
          <table className={cn('w-full border-collapse tabular-nums', look === 'page' ? cn('text-base', names.length === 2 && 'table-fixed') : 'text-sm')}>{children}</table>
        </div>
      )
    },
    thead: 'thead', tbody: 'tbody',
    tr: ({ children }: Props<'tr'>) => <tr className={cn('border-b', look === 'page' ? 'border-border' : 'border-divider last:border-b-0')}>{children}</tr>,
    th: ({ children }: Props<'th'>) => <th scope="col" className={cn('text-left whitespace-nowrap', look === 'page' ? 'border-b border-border py-2.25 pr-4 text-sm font-normal text-muted-foreground' : 'border-b border-divider px-3 py-2 font-strong')}>{children}</th>,
    // S-51: a text cell wraps at a readable width; a number (an amount, a count, a date) stays on one line.
    td: ({ children, node }: Props<'td'>) => (
      <td data-cell={numberLike(textOf(node)) ? 'number' : 'text'} className={cn('align-top text-foreground-2', look === 'page' ? 'py-2.25 pr-4' : 'px-3 py-2', numberLike(textOf(node)) ? 'whitespace-nowrap' : 'min-w-24 max-w-80 wrap-break-word')}>{children}</td>
    ),
    sub: 'sub', sup: 'sup', section: 'section',
  }
}

/** The text of each header cell of a `thead` node. */
function textOfCells(thead: HastNode | undefined): string[] {
  const row = thead?.children.find((c): c is HastNode => c.type === 'element' && c.tagName === 'tr')
  return (row?.children ?? []).filter(c => c.type === 'element').map(c => textOf(c as never).trim())
}

// One set of components per look, built once, so every element keeps its component type for the life of the page.
const built = { chat: build('chat'), page: build('page'), file: build('file') } satisfies Record<Look, Components>
export function componentsFor(look: Look): Components {
  return built[look]
}
