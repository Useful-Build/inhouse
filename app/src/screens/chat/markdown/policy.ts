// What an answer's markdown may link to and show, and the one rewrite of its text before it is parsed. Pure, so a test
// can load it. The WebFetch setting can be empty and allow public web reads, but an answer's text is untrusted: chat uses
// only the hosts the caller lists (exact host, no port, no credentials, https only), plus in-app hash routes. A page (a
// skill's instructions, written by the team) may link to any https address. A file the agent saved reads like a page but
// is as untrusted as an answer, so it takes the chat's link rules.

/**
 * `page`: a document read on its own page (a skill's instructions), in larger type with room between sections. `file`: a
 * Markdown file the agent saved, shown in the side panel: a page's type with the chat's link rules, and no picture.
 * An answer's words as the model writes them are the chat look, `unchecked` (renderer.tsx).
 */
export type Look = 'chat' | 'page' | 'file'

/** Whether the look sets text as a page (larger type, its headings from h2, frontmatter left out). */
export const pageType = (look: Look): boolean => look === 'page' || look === 'file'

import { readsAsAddress, toolLinkShape } from '../../../../shared/protocol/tool-links'

const HASH_ROUTE = /^#\//
const HTTPS = /^https:\/\//i
const PAGE_HREF = /^(https?:|mailto:|#)/i

/** A listed https address as the browser will fetch it, or null when it is not one. */
export function chatUrl(href: string, linkHosts: readonly string[]): string | null {
  if (!HTTPS.test(href) || /[\\\s]/.test(href)) return null
  try {
    const url = new URL(href)
    if (url.port || url.username || url.password || !linkHosts.includes(url.hostname)) return null
    return url.href
  } catch {
    return null // A malformed destination is ordinary text.
  }
}

/**
 * Where a link goes, or null when it stays text. `label` is the link's text: a bare `www.` address is read as https
 * (GFM's autolink writes http for it). `unchecked`: words the server hasn't checked yet link nowhere, `#/` included.
 */
export function linkTarget(href: string | undefined, look: Look, linkHosts: readonly string[], label: string, unchecked = false): { href: string; external: boolean } | null {
  if (!href || unchecked) return null
  if (look === 'page') {
    if (/^https?:/i.test(href)) return { href, external: true }
    return PAGE_HREF.test(href) ? { href, external: false } : null
  }
  const asWritten = /^www\./i.test(label) && /^http:\/\//i.test(href) ? `https://${href.slice('http://'.length)}` : href
  const external = chatUrl(asWritten, linkHosts)
  if (external) return { href: external, external: true }
  return HASH_ROUTE.test(href) ? { href, external: false } : null
}

/** An address as a person reads it: no scheme, no trailing slash, any case. */
export const asRead = (address: string) => address.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()

/** Whether a label reads as a web address (`https://`, `http://`, `www.`) on a host other than `host`. One that can't be read counts. */
function namesOtherHost(label: string, host: string): boolean {
  if (!readsAsAddress(label)) return false
  const text = label.trim()
  try {
    return new URL(/^www\./i.test(text) ? `https://${text}` : text).hostname !== host
  } catch {
    return true
  }
}

/** A tool link as drawn (tool-link.tsx): where it goes, its host, and whether the host shows after the label. */
export interface ToolLinkTarget { href: string; host: string; showHost: boolean }

/** A rendered node (hast), read by shape. */
interface DrawnNode { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: DrawnNode[] }
/**
 * The text the renderer draws of a node and everything inside it, as a link's label is read. A picture draws as its
 * words: its alt, or its address when it has none (components.tsx `Image`, and the leak check's drawn text,
 * shared/markdown-pieces.ts `image`), so a link whose label is a picture is read by what that picture shows.
 */
export const textOf = (node: DrawnNode): string => {
  if (node.type === 'text') return node.value ?? ''
  if (node.type === 'element' && node.tagName === 'img') {
    const { alt, src } = node.properties ?? {}
    return typeof alt === 'string' && alt !== '' ? alt : typeof src === 'string' ? src : ''
  }
  return (node.children ?? []).map(textOf).join('')
}

/**
 * The tool link an address is, or null. Only in a chat answer's checked words, and only an address that is exactly one
 * of the part's `toolLinks` (the server's stamp) and keeps the link rule's shape here too. `label` is the link's text:
 * one that reads as an address on another host is no tool link (the link stays text, its real address after it), and
 * the host shows unless the label already starts with it.
 */
export function toolLinkTarget(href: string | undefined, look: Look, toolLinks: readonly string[], label: string, unchecked = false): ToolLinkTarget | null {
  if (!href || unchecked || look !== 'chat' || toolLinks.length === 0) return null
  const key = toolLinkShape(href)
  if (key === null || !toolLinks.includes(key)) return null
  const host = new URL(key).hostname
  if (namesOtherHost(label, host)) return null
  const read = asRead(label)
  return { href: key, host, showHost: read !== host && !read.startsWith(`${host}/`) }
}

/** The address a picture links to (its words in the chat, never loaded), or null when only its words show. A page or a file links none (neither is a place for a remote picture), nor do unchecked words. */
export function imageSrc(src: string | undefined, look: Look, linkHosts: readonly string[], unchecked = false): string | null {
  return src && look === 'chat' && !unchecked ? chatUrl(src, linkHosts) : null
}

/** The prefixes the sanitizer step lets through: each listed host over https (and http, for the `www.` rewrite above, which `linkTarget` upgrades). */
export const hostPrefixes = (linkHosts: readonly string[]): string[] => linkHosts.flatMap(h => [`https://${h}/`, `http://${h}/`])

// The one rewrite of the text before it is parsed lives in shared/, so the answer link check parses the same text (S-26).
export { keepBareGreaterThan } from '../../../../shared/markdown-quote'

/** A SKILL.md's frontmatter (a `---` block at the very top): not part of what a person reads. */
const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/
export const stripFrontmatter = (text: string) => text.replace(FRONTMATTER, '')

/**
 * Whether the text ends inside a code fence that is still open (a half-written block while an answer streams). Loose about
 * indentation and quote marks: a fence inside a list or quote counts. A wrong guess only changes what a diagram shows
 * for a moment, never what the answer says.
 */
export function endsInOpenFence(text: string): boolean {
  let open: { char: string; length: number } | null = null
  for (const line of text.split('\n')) {
    const m = /^[ \t>]*(`{3,}|~{3,})(.*)$/.exec(line)
    if (!m) continue
    const char = m[1][0], length = m[1].length
    if (!open) { if (char !== '`' || !m[2].includes('`')) open = { char, length } }
    else if (char === open.char && length >= open.length && m[2].trim() === '') open = null
  }
  return open !== null
}

/** The fence language that draws a diagram. */
export const DIAGRAM_LANGUAGE = 'mermaid'

/** How many diagram fences the text holds, read the same way `endsInOpenFence` reads fences (an unclosed one counts: it is a diagram once it closes). */
export function countDiagrams(text: string): number {
  let open: { char: string; length: number } | null = null
  let n = 0
  for (const line of text.split('\n')) {
    const m = /^[ \t>]*(`{3,}|~{3,})(.*)$/.exec(line)
    if (!m) continue
    const char = m[1][0], length = m[1].length
    if (!open) {
      if (char === '`' && m[2].includes('`')) continue
      open = { char, length }
      if (m[2].trim().split(/\s+/)[0] === DIAGRAM_LANGUAGE) n++
    } else if (char === open.char && length >= open.length && m[2].trim() === '') open = null
  }
  return n
}
