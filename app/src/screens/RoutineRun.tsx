// One routine run, opened from its line in Last runs: what the run wrote (route 175), read-only. The run's chat is the
// team's, so nobody types into it; "Ask about this" starts the person's own chat with the report as its quote. Run
// chats never show in Recent chats: they belong to the routine principal, and this is the one way in.
import { useEffect, useState } from 'react'
import { agent } from '../agent'
import type { StoredMessage } from '../agent/types'
import type { RoutineRunLine } from '../state/derive'
import { Skeleton } from '@/components/ui/skeleton'
import { SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { Button, Icon } from '../ui'
import { AgentPart } from './chat/Parts'
import { ComposerAsksContext } from './chat/composer-asks'
import { RUN_OUTCOME, reportParts, reportQuote } from './routine-run'

interface Page { messages: StoredMessage[]; next: string | null }

/**
 * The run's chat, newest page first and older pages on "Show earlier": undefined while the first page is read,
 * 'failed' when it couldn't be. Read again on Try again (`attempt`).
 */
function useRunChat(routineId: string, chatId: string, attempt: number) {
  const [got, setGot] = useState<{ key: string; page: Page | 'failed' }>()
  const [older, setOlder] = useState<'loading' | 'failed' | null>(null)
  const key = `${routineId}|${chatId}|${attempt}`
  useEffect(() => {
    let live = true
    agent.routineRunChat(routineId, chatId).then(p => { if (live) setGot({ key, page: { messages: p.messages, next: p.nextCursor } }) }, (e: unknown) => {
      console.warn('Inhouse: could not read the run.', e)
      if (live) setGot({ key, page: 'failed' })
    })
    return () => { live = false }
  }, [routineId, chatId, key])
  const page = got?.key === key ? got.page : undefined
  const more = () => {
    if (!page || page === 'failed' || page.next === null) return
    setOlder('loading')
    agent.routineRunChat(routineId, chatId, page.next).then(p => {
      setOlder(null)
      setGot(g => (g?.key === key && g.page !== 'failed' ? { key, page: { messages: [...g.page.messages, ...p.messages], next: p.nextCursor } } : g))
    }, (e: unknown) => { console.warn('Inhouse: could not read the earlier part of the run.', e); setOlder('failed') })
  }
  return { page, older, more }
}

export function RoutineRun({ routineId, name, line, tap, onBack, onAsk, onSteps }: {
  routineId: string; name: string; line: RoutineRunLine & { chatId: string }; tap?: string
  onBack: () => void; onAsk: (quote: string) => void; onSteps?: () => void
}) {
  const [attempt, setAttempt] = useState(0)
  const { page, older, more } = useRunChat(routineId, line.chatId, attempt)
  const parts = page && page !== 'failed' ? reportParts(page.messages) : []
  const quote = reportQuote(parts)
  return (
    <>
      <Button variant="ghost" size="sm" onClick={onBack} className={cn('-ml-2.5 gap-1 px-2.5 text-muted-foreground', tap)}>
        <Icon name="arrow_back" size={16} />{name}
      </Button>
      <SheetTitle className="mt-2 text-2xl leading-heading font-semibold tracking-heading">{name}</SheetTitle>
      <p data-run-meta className="mt-1.5 text-base text-foreground-3 tabular-nums">{line.when} · {RUN_OUTCOME[line.outcome]}</p>

      <div className="mt-5 border-t border-divider pt-5">
        {page === 'failed' ? (
          <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-foreground-3">
            {"Couldn't load this run."}
            <Button variant="ghost" size="sm" onClick={() => setAttempt(n => n + 1)}>Try again</Button>
          </div>
        ) : page === undefined ? (
          <div role="status" data-run-loading className="flex flex-col gap-2.5">
            <span className="sr-only">Loading the run</span>
            <Skeleton aria-hidden="true" className="h-4 w-4/5 animate-none rounded-sm" />
            <Skeleton aria-hidden="true" className="h-4 w-3/5 animate-none rounded-sm" />
            <Skeleton aria-hidden="true" className="h-4 w-2/3 animate-none rounded-sm" />
          </div>
        ) : (
          <>
            {page.next !== null && (
              <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-foreground-3">
                <Button variant="ghost" size="sm" disabled={older === 'loading'} onClick={more} className="-ml-2.5">Show earlier</Button>
                {older === 'failed' && "Couldn't load the earlier part."}
              </div>
            )}
            {parts.length === 0
              ? <p className="text-base text-foreground-3">This run didn't write a report.</p>
              : (
                <div data-run-report className="flex flex-col gap-4">
                  {/* No composer here: an open question the run asked is drawn as its card (composer-asks.ts). */}
                  <ComposerAsksContext.Provider value={false}>
                    {/* A step line opens route 33, which shows a run's steps only to whom the line names `trace` for. */}
                    {parts.map(p => p.part.type === 'workRow' && line.trace === undefined
                      ? <p key={p.id} className="flex items-center gap-2 text-sm text-foreground-3"><Icon name="check" size={16} />{p.part.text}</p>
                      : <AgentPart key={p.id} id={p.id} part={p.part} trace={p.trace} chat={line.chatId} />)}
                  </ComposerAsksContext.Provider>
                </div>
              )}
          </>
        )}
      </div>

      <div className="mt-6 flex flex-wrap gap-2">
        {quote && <Button size="lg" className={tap} onClick={() => onAsk(quote)}><Icon name="chat_bubble" size={17} />Ask about this</Button>}
        {onSteps && <Button variant="outline" size="lg" className={tap} onClick={onSteps}>Steps<Icon name="chevron_right" size={16} /></Button>}
      </div>
      <p className="mt-3 text-sm text-pretty text-muted-foreground">Your team can read this run. Ask about this starts your own task.</p>
    </>
  )
}
