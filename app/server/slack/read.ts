// A Slack message's text as a person reads it. Slack writes mentions, channels and links in angle brackets and escapes its
// three control characters: https://docs.slack.dev/messaging/formatting-message-text (read 2026-12-23).
const MENTION = /<@([UW][A-Z0-9]{2,20})(?:\|[^>]*)?>/g

export const mentioned = (text: string): string[] => [...text.matchAll(MENTION)].map(m => m[1]!)

export const plainAsk = (text: string, names: ReadonlyMap<string, string>): string => text
  .replace(MENTION, (_, id: string) => `@${names.get(id) ?? 'someone'}`)
  .replace(/<#[A-Z0-9]+(?:\|([^>]*))?>/g, (_, name?: string) => `#${name || 'a channel'}`)
  .replace(/<!([a-z]+)[^>]*>/g, (_, group: string) => `@${group}`)
  .replace(/<((?:https?|mailto|tel):[^|>]+)(?:\|([^>]*))?>/g, (_, url: string, label?: string) => (label && label !== url && !url.endsWith(`:${label}`) ? `${label} (${url})` : url))
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
  .trim()
