// The parts a plugin's own page repeats, whatever the plugin is (a connector, a skill): questions to try as cards, the
// main column beside a side rail, and the rail's titled lists. Pages fill them and never rebuild the look.
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { keepUnitsTogether } from '../agent/clock'
import { Icon } from './index'

/** A titled part of the page. `action` sits at the title's end. */
export function DetailSection({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={className}>
      <div className="mb-3 flex min-h-6 items-center justify-between gap-3">
        <h2 className="text-md font-medium">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** The main column beside the side rail; the rail goes under it when the page is narrow. */
export function DetailColumns({ rail, railLabel, children, className }: { rail: ReactNode; railLabel: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('@container', className)}>
      <div className="flex flex-col gap-8 @4xl:flex-row @4xl:items-start @4xl:gap-7">
        <div className="flex min-w-0 flex-1 flex-col gap-8">{children}</div>
        <aside aria-label={railLabel} className="flex flex-col gap-7 @4xl:w-detail-rail @4xl:flex-none">{rail}</aside>
      </div>
    </div>
  )
}

/** Questions to start a task with, one card each. Nothing at all when there are none. */
export function TryAsking({ questions, onAsk }: { questions: readonly string[]; onAsk: (question: string) => void }) {
  if (questions.length === 0) return null
  return (
    <DetailSection title="Try asking">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {questions.map(q => (
          <button key={q} type="button" data-try-asking onClick={() => onAsk(q)}
            className="flex min-h-29 flex-col justify-between gap-4 rounded-2xl bg-fill p-4 text-left text-md text-pretty transition hover:bg-card hover:shadow-card">
            {keepUnitsTogether(q)}
            <Icon name="arrow_forward" size={18} className="text-muted-foreground" />
          </button>
        ))}
      </div>
    </DetailSection>
  )
}

export interface DetailFact {
  label: string
  value: ReactNode
  /** What can be done about it, under the value. */
  action?: ReactNode
}

/** The rail's key and value rows, a hairline between them. */
export function DetailFacts({ facts }: { facts: readonly DetailFact[] }) {
  return (
    <dl>
      {facts.map((f, i) => (
        <div key={f.label} data-fact={f.label} className={cn('flex justify-between gap-3.5 py-2.25 text-sm', i > 0 && 'border-t border-divider')}>
          <dt className="flex-none text-muted-foreground">{f.label}</dt>
          <dd className="flex min-w-0 flex-col items-end gap-1 text-right wrap-anywhere">{f.value}{f.action}</dd>
        </div>
      ))}
    </dl>
  )
}
