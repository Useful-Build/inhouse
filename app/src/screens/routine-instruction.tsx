// The instruction a routine runs with, folded: on the chat's card and in the routine's sheet, for whoever may manage it.
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { argsCharProblem } from '../../shared/mcp-args-guard'
import { Icon } from '../ui'

/**
 * `text` is shown exactly as it is stored, never as markdown: a person checks here what the agent will really do, so
 * nothing in it may be styled, hidden or cut. A text holding characters that draw nothing or reorder it can't be read
 * that way, so a warning says so, with the fold closed too.
 */
export function RoutineInstruction({ name, text, className }: { name: string; text: string; className?: string }) {
  return (
    <Collapsible data-routine-instruction className={className}>
      <CollapsibleTrigger className="group flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg text-left">
        <span className="min-w-0 flex-1 text-sm font-semibold">What the agent was told</span>
        <Icon name="expand_more" size={18} className="flex-none text-muted-foreground transition group-hover:text-foreground group-aria-expanded:rotate-180 motion-reduce:transition-none" />
      </CollapsibleTrigger>
      {argsCharProblem({ text }) !== null && (
        <p data-hidden-characters className="m-0 mb-2 text-sm text-pretty text-warning-text">
          {"The instruction has characters you can't see, or that change how it reads. The agent may be told more than this shows."}
        </p>
      )}
      <CollapsibleContent>
        {/* Focusable, so a long text scrolls by keyboard too. */}
        <pre tabIndex={0} role="region" aria-label={`What the agent was told: ${name}`}
          className="m-0 mb-2 max-h-60 overflow-auto rounded-lg border border-border bg-background px-3.5 py-3 font-sans text-sm leading-normal wrap-anywhere whitespace-pre-wrap text-foreground-2">{text}</pre>
      </CollapsibleContent>
    </Collapsible>
  )
}
