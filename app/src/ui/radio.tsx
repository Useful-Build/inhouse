// One choice out of a few that each need a line of their own, on the shadcn RadioGroup: rows in a card (`RadioOption`), picture cards
// (`RadioCard`) or a bare dot in a table (`RadioDot`). Keyboard, focus and roles come from there: one Tab stop, and the
// arrow keys move and pick. For two or three short words side by side, use `Segmented`.
import { useId } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { cn } from '@/lib/utils'

export { RadioGroup }

/** The dot alone, named by `label`. Its tap area is bigger than it looks. */
export function RadioDot({ label, className, ...rest }: Omit<ComponentProps<typeof RadioGroupItem>, 'aria-label'> & { label: string }) {
  return <RadioGroupItem aria-label={label} className={cn('hover:border-foreground-3 after:absolute after:-inset-3 after:rounded-full', className)} {...rest} />
}

/** A choice as a whole row: the dot, its name and a line on what it means. The row is the label, so a click anywhere picks it. */
export function RadioOption({ value, title, text, className }: { value: string; title: string; text?: string; className?: string }) {
  const id = useId()
  return (
    <label htmlFor={id} className={cn('group/radio flex cursor-pointer items-start gap-3.5 px-5 py-3.75', className)}>
      <RadioGroupItem id={id} value={value} aria-labelledby={`${id}-t`} aria-describedby={text ? `${id}-d` : undefined} className="group-hover/radio:border-foreground-3 data-[state=checked]:group-hover/radio:border-primary" />
      <span className="min-w-0 flex-1">
        <span id={`${id}-t`} className="block text-base font-medium">{title}</span>
        {text && <span id={`${id}-d`} className="mt-0.5 block text-sm text-pretty text-muted-foreground">{text}</span>}
      </span>
    </label>
  )
}

/** A choice as a card with a picture of it over its name. The picked card's whole edge says so. */
export function RadioCard({ value, title, picture }: { value: string; title: string; picture: ReactNode }) {
  const id = useId()
  return (
    <label htmlFor={id} className="group/radio block cursor-pointer rounded-2xl border border-border bg-card p-1.5 transition hover:border-border-strong has-data-[state=checked]:border-primary has-data-[state=checked]:shadow-picked">
      {picture}
      <span className="flex items-center gap-2.25 px-2 pt-2.25 pb-1.5">
        <RadioGroupItem id={id} value={value} aria-labelledby={`${id}-t`} className="size-4" />
        <span id={`${id}-t`} className="text-sm font-medium">{title}</span>
      </span>
    </label>
  )
}
