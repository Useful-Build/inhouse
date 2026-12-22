// Where "Change something" opens: the form in place of the answers, on the card and in its panels. The form itself
// (ChangeForm.tsx) loads with its first opening, outside Today's first load.
import { lazy, Suspense } from 'react'
import type { ComponentProps } from 'react'
import type { CardButton } from './ask-card'

const Form = lazy(async () => {
  const m = await import('./ChangeForm')
  // A module Vite's preload-error handling left undefined never settles, so the space stays until the reload.
  return m === undefined ? new Promise<never>(() => {}) : { default: m.ChangeForm }
})

/** The answer the form sends. */
export const CHANGE: CardButton = { kind: 'change', label: 'Change something', primary: false, key: 'change' }

/** The form, its height kept while it loads. */
export const ChangeSlot = (p: ComponentProps<typeof Form>) => <Suspense fallback={<div className="h-50" />}><Form {...p} /></Suspense>

/** What was typed, kept by the card over a Cancel, a refusal and its panels; `open`: the form stands in the answers' place. */
export interface ChangeDraft { open: boolean; text: string }

/** For a settled card's panel, which offers no answer. */
export const NO_CHANGE = { change: { open: false, text: '' }, onChange: () => {} }

/** Back from the form, the keyboard is on the answer that opened it. */
export const focusChange = (within: HTMLElement | null) => within?.querySelector<HTMLElement>('[data-card-answer="change"]')?.focus()
