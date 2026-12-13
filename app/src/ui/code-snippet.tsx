// A fenced block of code or other plain text (an answer's code block): the base CodeBlock (size sm) in the app's look,
// with its always-visible Copy button. A block in a language the app knows is highlighted once it's finished (the
// highlighter loads with the first one, ui/use-highlight.ts); until then, and for any other block, it's plain text.
// Screens use this, not the base file.
import { Fragment } from 'react'
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block'
import { langOf } from '@/lib/highlight-lang'
import { IconButton } from './index'
import type { Token } from '@/lib/highlight'
import { useHighlight } from './use-highlight'

/**
 * `label` names the scrollable region (a keyboard can scroll a long line sideways); `copyLabel` names the Copy button;
 * `onCopy` runs with the block's text. `lang` is the fence's language; `live` is true while the block is still being
 * written (it stays plain until it closes). `data-md-code` marks the block for the specs.
 */
export function CodeSnippet({ text, label, copyLabel, onCopy, lang = '', live = false }: {
  text: string; label: string; copyLabel: string; onCopy: (text: string) => void; lang?: string; live?: boolean
}) {
  const lines = useHighlight(text, langOf(lang), !live)
  return (
    <CodeBlock size="sm" data-md-code data-highlighted={lines ? '' : undefined} className="rounded-xl border-0 data-[size=sm]:text-sm">
      <CodeBlockContent role="region" aria-label={label}
        className="py-3 group-data-[size=sm]/code-block:py-3 group-data-[size=sm]/code-block:pr-11 group-data-[size=sm]/code-block:pl-3.5 leading-prose">
        {lines ? <span>{lines.map((l, i) => <Fragment key={i}>{i > 0 && '\n'}<TokenLine line={l} /></Fragment>)}</span> : text}
      </CodeBlockContent>
      <IconButton icon="content_copy" label={copyLabel} tip="Copy" size={16} box="icon-sm" className="absolute top-1.5 right-1.5 bg-muted hover:bg-fill-hover" onClick={() => onCopy(text)} />
    </CodeBlock>
  )
}

/** Highlighted lines as text and coloured runs; the text is the code exactly, so copying and finding it are unchanged. */
export function TokenLine({ line }: { line: Token[] }) {
  return line.map((t, i) => (t.kind ? <span key={i} data-tok={t.kind}>{t.text}</span> : t.text))
}
