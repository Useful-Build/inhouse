// What the shell's frame shows in place of the page while the first read is in flight (App.tsx `Shell`): each page that
// has a loading shape of its own shows that one, so the page arrives in the same places; any other page the page skeleton.
import { useEffect, useState } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import type { Page } from '../state/store'
import { Page as PageBox } from '../ui'
import { TodayFrame } from '../screens/Today'
import { ChatLoadingPage } from '../screens/chat/ThreadLoading'
import { NewTaskLoadingPage } from '../screens/chat/new-task'

/** What a lazy page shows while its chunk loads: the Library's loading look (skeleton blocks, a hidden status line). */
export function PageFallback() {
  // The live region is on screen first and its text arrives a moment later, so a screen reader announces it.
  const [text, setText] = useState('')
  useEffect(() => { const t = setTimeout(() => setText('Loading'), 50); return () => clearTimeout(t) }, [])
  return (
    <PageBox width="wide" role="status" data-page-loading>
      <span className="sr-only">{text}</span>
      <Skeleton className="h-9 w-44 animate-none rounded-sm bg-fill-hover" />
      <Skeleton className="mt-4 h-4 w-80 max-w-full animate-none rounded-sm" />
      <Skeleton className="mt-7 h-40 animate-none rounded-2xl" />
    </PageBox>
  )
}

/** The frame's page: an open chat's skeleton, New Task's title and composer, Today's loading cards, else the page skeleton. */
export function FramePage({ page, chatList, fresh }: { page: Page; chatList: boolean; fresh: boolean }) {
  if (page === 'today') return <TodayFrame />
  if (page === 'chats' && !chatList) return fresh ? <NewTaskLoadingPage /> : <ChatLoadingPage />
  return <PageFallback />
}
