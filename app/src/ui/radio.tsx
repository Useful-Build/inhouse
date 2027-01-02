// One choice out of a few that each need a line of their own, on the shadcn RadioGroup: rows in a card (`RadioOption`), picture cards
// (`RadioCard`) or short rows with a tick (`RadioTick`). Keyboard, focus and roles come from there: one Tab stop, and the
// arrow keys move and pick. For two or three short words side by side, use `Segmented`.
import { useId } from 'react'
import type { ReactNode } from 'react'
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { cn } from '@/lib/utils'
import { Icon } from '.'

export { RadioGroup }

/** A choice as one short row: its name, a quiet word on it at the end, and a tick on the picked one. On the Radix item itself: the base's always draws a dot. */
export function RadioTick({ value, title, text }: { value: string; title: string; text?: string }) {
  const id = useId()
  return (
    <RadioGroupPrimitive.Item value={value} aria-label={title} aria-describedby={text ? id : undefined}
      className="group/tick flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 px-4 py-2.25 text-left text-base transition-colors first:rounded-t-2xl last:rounded-b-2xl hover:bg-accent focus-visible:-outline-offset-2">
      <span className="min-w-0 flex-1 font-medium">{title}</span>
      {text && <span id={id} className="text-sm text-muted-foreground">{text}</span>}
      <Icon name="check" size={18} className="invisible flex-none group-data-[state=checked]/tick:visible" />
    </RadioGroupPrimitive.Item>
  )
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
