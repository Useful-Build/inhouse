// A Markdown file as a page of text (the app's own renderer, its `file` look: a page's type with the chat's link rules,
// so a web link to a listed host opens in a new tab, any other address stays text, and no picture loads), and code, JSON or plain text with line numbers, highlighted by the app's shared highlighter (a file in a
// language it knows; JSON is laid out first). Each reads at most TEXT_BYTES_READ.
import { useMemo } from 'react'
import { agent } from '../../../agent'
import { parseHostlist } from '../../../../shared/contract/settings-table'
import { useCtx } from '../../../state/store'
import { CodeBlock, CodeBlockContent, CodeBlockLine } from '@/components/ui/code-block'
import { Skeleton } from '@/components/ui/skeleton'
import { langOf } from '@/lib/highlight-lang'
import type { Lang } from '@/lib/highlight-lang'
import { TokenLine } from '../../../ui/code-snippet'
import { useHighlight } from '../../../ui/use-highlight'
import { Markdown } from '../markdown'
import { prettyJson } from './json'
import { Failed, PanelNote } from './parts'
import { useRead } from './use-read'
import { TEXT_BYTES_READ } from './limits'

interface Text { text: string; cut: boolean }

async function readText(fileId: string): Promise<Text> {
  const { blob } = await agent.downloadFile(fileId)
  return { text: await blob.slice(0, TEXT_BYTES_READ).text(), cut: blob.size > TEXT_BYTES_READ }
}

const CUT_NOTE = 'Showing the first 2 MB. Download to see all.'

export function MarkdownView({ fileId, name }: { fileId: string; name: string }) {
  const file = useRead(fileId, readText)
  // The chat's link rules: a link goes only to a host the brand lists for web fetches.
  const webFetchHosts = useCtx().agent.settings['t:webfetch']
  if (file.state === 'loading') return <Skeleton aria-hidden="true" className="h-full w-full rounded-none" />
  if (file.state === 'failed') return <Failed what="file" />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <article aria-label={name} data-panel-markdown className="min-h-0 flex-1 overflow-auto px-6 py-5">
        <Markdown text={file.value.text} look="file" linkHosts={parseHostlist(webFetchHosts ?? '') ?? []} />
      </article>
      {file.value.cut && <PanelNote>{CUT_NOTE}</PanelNote>}
    </div>
  )
}

export function CodeView({ fileId, name, json }: { fileId: string; name: string; json: boolean }) {
  const file = useRead(fileId, readText)
  if (file.state === 'loading') return <Skeleton aria-hidden="true" className="h-full w-full rounded-none" />
  if (file.state === 'failed') return <Failed what="file" />
  const { text, cut } = file.value
  return <Code text={json && !cut ? prettyJson(text) : text} lang={json ? 'json' : langOf(name)} name={name} cut={cut} />
}

function Code({ text, lang, name, cut }: { text: string; lang: Lang | null; name: string; cut: boolean }) {
  const tokens = useHighlight(text, lang)
  const lines = useMemo(() => text.replace(/\r\n?/g, '\n').split('\n'), [text])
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
      {cut && <PanelNote>{CUT_NOTE}</PanelNote>}
    </div>
  )
}
