// The renderer itself, on Streamdown. Heavy (Streamdown with its parsers is about 170 KB gzip), so the app loads it on
// its own (index.tsx), and tests import this file. The agent's text parts and a skill's instructions as markdown (a maintained renderer that also copes
// with half-written markdown while an answer streams). Paragraphs, a single newline as a line break, headings, rules,
// bold, italic, inline code, code blocks (with Copy), quotes, lists, links, images and tables (which scroll sideways when
// wide). Raw HTML is never passed through: it shows as text. Links and images follow policy.ts.
import { useMemo } from 'react'
import { Streamdown, defaultRehypePlugins, defaultRemarkPlugins } from 'streamdown'
import remarkBreaks from 'remark-breaks'
import { cn } from '@/lib/utils'
import { LinkHostsContext, ToolLinksContext, componentsFor } from './components'
import { OpenFenceContext, UncheckedContext } from './open-fence'
import { rehypeBlockedLinkAddress, rehypeLowercaseSchemes, rehypeNumberBlocks, remarkHtmlAsText, remarkTableWidth } from './plugins'
import { endsInOpenFence, hostPrefixes, keepBareGreaterThan, pageType, stripFrontmatter } from './policy'
import type { Look } from './policy'

// The default plugins, filtered rather than rebuilt so a new Streamdown release's change to them shows up here:
// `raw` (HTML passthrough) goes, and `harden` is set up per call below. Whatever else the default holds stays.
const { raw: _raw, harden, ...keptRehype } = defaultRehypePlugins
if (!Array.isArray(harden)) throw new Error('Streamdown changed its harden plugin: update markdown/index.tsx and adopted-libraries.')
const [hardenPlugin] = harden

// The default remark plugins (GFM, code meta), then ours: html as text, a single newline as a line break, wide table rows.
const REMARK = [...Object.values(defaultRemarkPlugins), remarkHtmlAsText, remarkBreaks, remarkTableWidth]
// Only a listed host can pass `harden`; the components check each address again (policy.ts).
const ORIGIN = 'https://app.invalid'

const NO_HOSTS: readonly string[] = []
const single = (markdown: string) => [markdown]
// Streamdown's memo compares these two by identity: made once here, or every redraw of the thread parses every answer again.
const LINK_SAFETY = { enabled: false }
const NO_AUTOLINK = ['mailto']

export interface MarkdownProps { text: string; look?: Look; linkHosts?: readonly string[]; toolLinks?: readonly string[]; live?: boolean; unchecked?: boolean; linksChecked?: boolean; diagramsBefore?: number }

/**
 * `look`: `chat` for an answer, `page` for a document on its own page (frontmatter stripped, larger type, its headings from h2).
 * `file` for a Markdown file the agent saved: a page's type with the chat's link rules (its text is as untrusted as an answer).
 * `linkHosts`: the exact hosts an https link, image or bare address may go to (none by default).
 * `toolLinks`: the addresses in this text a connected tool returned as links of its own (the server's stamp on the part): each
 * is drawn as a tool link (tool-link.tsx), in a chat answer only. None by default.
 * `live`: the text is still being written or revealed, so half-written markdown is closed for the moment (a code fence, a bold).
 * `unchecked`: an answer's words as the model writes them, before the server checked them: inert (UncheckedContext). Turning
 * it off keeps every element (it is a context, not a look), so the stored text carries on in the same nodes.
 * `linksChecked`: the server checked this answer's addresses before it was stored (S-26), so a blocked link may show its
 * address as text; an answer stored before the check shows only the label.
 * `diagramsBefore`: the diagrams of the chat's earlier texts, so this text's first diagram is the next number, not "Diagram 1" again.
 */
export function Markdown({ text, look = 'chat', linkHosts = NO_HOSTS, toolLinks = NO_HOSTS, live = false, unchecked = false, linksChecked = false, diagramsBefore = 0 }: MarkdownProps) {
  const page = pageType(look)
  // Only a team-written page links to any https address; a chat answer and a saved file keep to the listed hosts.
  const anyHttps = look === 'page'
  const hosts = linkHosts.join(',')
  // One list per set of hosts (a host name holds no comma), so a new array with the same hosts keeps the steps below.
  const hostList = useMemo<readonly string[]>(() => (hosts === '' ? NO_HOSTS : hosts.split(',')), [hosts])
  // The same for the tool links: an address holds no space. Only a checked answer has any (the stamp is the check's own).
  const tools = look === 'chat' && linksChecked ? toolLinks.join(' ') : ''
  const toolList = useMemo<readonly string[]>(() => (tools === '' ? NO_HOSTS : tools.split(' ')), [tools])
  const rehype = useMemo(() => {
    // A page is written by the team: any https address may pass here (the components still allow no image on it). In chat only the listed hosts do.
    // A tool link passes as a prefix of itself; the components hold each address to the exact list again.
    const prefixes = anyHttps ? ['*'] : [...hostPrefixes(hostList), ...toolList]
    return [
      rehypeLowercaseSchemes,
      // S-26: in chat a blocked web link of a checked answer keeps its address as text (the sanitizer below would drop it).
      // A saved file's blocked link shows its address too: nothing checked it, so what it would send is left in view.
      ...(anyHttps || !(linksChecked || look === 'file') ? [] : [[rehypeBlockedLinkAddress, { linkHosts: hostList, toolLinks: toolList }]]),
      ...Object.values(keptRehype),
      [hardenPlugin, {
        defaultOrigin: ORIGIN, allowedLinkPrefixes: prefixes, allowedImagePrefixes: prefixes, allowedProtocols: [], allowDataImages: false,
        linkBlockPolicy: 'text-only', imageBlockPolicy: 'text-only', blockedLinkClass: '', blockedImageClass: '',
      }],
      // Ours last, once the sanitizer and `harden` are done with the tree.
      [rehypeNumberBlocks, { diagramsBefore }],
    ]
  }, [anyHttps, look, hostList, toolList, linksChecked, diagramsBefore])
  // The same component set for the life of the page: hosts reach the link and image overrides through a context (components.tsx).
  const components = componentsFor(look)
  // A diagram waits for its closing fence: while the text streams and ends inside an open one, its last code block is unfinished.
  const openFence = live && endsInOpenFence(text)
  return (
    <LinkHostsContext value={hostList}>
      <ToolLinksContext value={toolList}>
      <UncheckedContext value={unchecked}>
      <OpenFenceContext value={openFence}>
        <Streamdown
          // One block, so the numbering and the quote and table rules see the whole text. Always `streaming`: Streamdown's
          // `static` mode is a different tree, so switching to it when the answer finishes would remount the whole answer (a
          // drawn diagram would draw again). Once the text is done, `parseIncompleteMarkdown` off leaves it as it is.
          mode="streaming" isAnimating={live} parseIncompleteMarkdown={live} parseMarkdownIntoBlocksFn={single}
          skipHtml controls={false} lineNumbers={false} linkSafety={LINK_SAFETY} disableAutolinkProtocols={NO_AUTOLINK}
          remarkPlugins={REMARK} rehypePlugins={rehype as never} components={components}
          // Streamdown's memo compares the text, the components and `data-*` props, not the rehype plugins: the host list
          // (the checked mark and the diagram count too) as a `data-*` prop makes a new list (and so a new `harden` step) render.
          // The tool links by their count: a stored part's never change, and they arrive only once its words are all there.
          data-link-hosts={hosts}
          data-links-checked={linksChecked ? 'true' : undefined}
          data-tool-links={toolList.length > 0 ? toolList.length : undefined}
          data-diagrams-before={diagramsBefore}
          // The default root is `space-y-4`: ours is a column with its own gap.
          className={cn('flex min-w-0 flex-col space-y-0', look === 'page' ? 'gap-2 text-md leading-doc text-foreground-2' : page ? 'gap-4 text-lg leading-reading' : 'gap-6')}
        >
          {keepBareGreaterThan(page ? stripFrontmatter(text) : text)}
        </Streamdown>
      </OpenFenceContext>
      </UncheckedContext>
      </ToolLinksContext>
    </LinkHostsContext>
  )
}
