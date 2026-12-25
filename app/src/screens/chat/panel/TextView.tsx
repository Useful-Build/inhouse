// A Markdown file as a page of text (the app's own renderer, its `file` look: a page's type with the chat's link rules,
// so a web link to a listed host opens in a new tab, any other address stays text, and no picture loads), and code, JSON or plain text with line numbers, highlighted by the app's shared highlighter (a file in a
// language it knows; JSON is laid out first). A Markdown file is read to MARKDOWN_BYTES_READ, the others to
// TEXT_BYTES_READ and TEXT_LINES_SHOWN lines (text-cut.ts), each with a note when it was cut.
import { useMemo } from 'react'
import { parseHostlist } from '../../../../shared/contract/settings-table'
import { useCtx } from '../../../state/store'
import { CodeBlock, CodeBlockContent, CodeBlockLine } from '@/components/ui/code-block'
import { langOf } from '@/lib/highlight-lang'
import type { Lang } from '@/lib/highlight-lang'
import { TokenLine } from '../../../ui/code-snippet'
import { useHighlight } from '../../../ui/use-highlight'
import { Markdown } from '../markdown'
import { prettyJson } from './json'
import { Failed, PanelNote } from './parts'
import { useRead } from './use-read'
import { panelDownload } from './download'
import type { PanelSource } from './download'
import { LINES_NOTE, bytesNote, firstLines, readCapped } from './text-cut'
import { MARKDOWN_BYTES_READ, TEXT_BYTES_READ } from './limits'
import { PreviewLoading } from '../../library/Previews'

const readText = async (fileId: string, _signal: AbortSignal, source: PanelSource) => readCapped((await panelDownload(fileId, source)).blob, TEXT_BYTES_READ)
const readMarkdown = async (fileId: string, _signal: AbortSignal, source: PanelSource) => readCapped((await panelDownload(fileId, source)).blob, MARKDOWN_BYTES_READ)

export function MarkdownView({ fileId, name, source }: { fileId: string; name: string; source: PanelSource }) {
  const file = useRead(fileId, readMarkdown, source)
  // The chat's link rules: a link goes only to a host the brand lists for web fetches.
  const webFetchHosts = useCtx().agent.settings['t:webfetch']
  if (file.state === 'loading') return <PreviewLoading />
  if (file.state === 'failed') return <Failed what="file" onRetry={file.retry} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <article aria-label={name} data-panel-markdown className="min-h-0 flex-1 overflow-auto px-6 py-5">
        <Markdown text={file.value.text} look="file" linkHosts={parseHostlist(webFetchHosts ?? '') ?? []} />
      </article>
      {file.value.cut && <PanelNote>{bytesNote(MARKDOWN_BYTES_READ)}</PanelNote>}
    </div>
  )
}

export function CodeView({ fileId, name, json, source }: { fileId: string; name: string; json: boolean; source: PanelSource }) {
  const file = useRead(fileId, readText, source)
  if (file.state === 'loading') return <PreviewLoading />
  if (file.state === 'failed') return <Failed what="file" onRetry={file.retry} />
  const { text, cut } = file.value
  return <Code text={json && !cut ? prettyJson(text) : text} lang={json ? 'json' : langOf(name)} name={name} cut={cut} />
}

function Code({ text, lang, name, cut }: { text: string; lang: Lang | null; name: string; cut: boolean }) {
  const shown = useMemo(() => firstLines(text), [text])
  const tokens = useHighlight(useMemo(() => shown.lines.join('\n'), [shown]), lang)
  const { lines } = shown
  const note = shown.cut ? LINES_NOTE : cut ? bytesNote(TEXT_BYTES_READ) : null
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CodeBlock data-panel-code data-highlighted={tokens ? '' : undefined} className="min-h-0 flex-1 rounded-none border-0 bg-card">
        <CodeBlockContent lineNumbers role="region" aria-label={`Contents of ${name}`} className="h-full px-4 py-3 leading-prose">
          {lines.map((l, i) => {
            const t = tokens?.[i]
            return <CodeBlockLine key={i}>{t && t.length > 0 ? <TokenLine line={t} /> : l}</CodeBlockLine>
          })}
        </CodeBlockContent>
      </CodeBlock>
      {note && <PanelNote>{note}</PanelNote>}
    </div>
  )
}
