// Every task, for a screen that searches or lists them all. The app starts with the newest page only; this reads the rest
// when a screen needs them, so "No tasks match" is only ever said of the whole list.
import { useEffect, useState } from 'react'
import { agent, AgentError } from '../agent'
import type { AgentErrorCode } from '../agent/types'
import { useCtx } from './store'

export interface AllChats { state: 'loading' | 'error' | 'ready'; error?: AgentErrorCode; onRetry: () => void }

/** While `wanted`, reads the pages of tasks not read yet, one after another. `ready`: nothing more to read, or not wanted. */
export function useAllChats(wanted: boolean): AllChats {
  const more = useCtx().data.more.chats
  const [error, setError] = useState<AgentErrorCode | null>(null)
  const reading = wanted && more && error === null
  useEffect(() => {
    if (!reading) return
    let on = true
    const rest = async () => { while (on && agent.read().more.chats) await agent.loadMore('chats') }
    rest().catch((e: unknown) => {
      console.warn('Inhouse: could not read the older tasks.', e)
      if (on) setError(e instanceof AgentError ? e.code : 'unknown')
    })
    return () => { on = false }
  }, [reading])
  const onRetry = () => setError(null)
  if (!wanted || !more) return { state: 'ready', onRetry }
  return error === null ? { state: 'loading', onRetry } : { state: 'error', error, onRetry }
}
