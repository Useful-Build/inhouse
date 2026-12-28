// One row of the Access card on a connector's Permissions: a title, where it stands in a sentence, and its switch. Someone
// who can't change it reads On or Off in the switch's place.
import { Switch } from '../../../ui'

export function AccessRow({ hooks, title, text, on, label, onChange }: {
  hooks: Record<`data-${string}`, string>
  title: string; text: string; on: boolean
  /** The switch's name. */
  label: string
  /** Undefined: this person can't change it, so no switch. A switch that is saving gives a function that does nothing. */
  onChange: (() => void) | undefined
}) {
  const word = on ? 'On' : 'Off'
  return (
    <div {...hooks} className="flex items-center gap-7 border-t border-border px-5 py-4 first:border-t-0">
      <div className="min-w-0 flex-1">
        <h3 className="text-base font-medium">{title}</h3>
        <p className="mt-px text-sm leading-normal text-pretty text-muted-foreground">{`${word}. ${text}`}</p>
      </div>
      {onChange !== undefined ? <Switch on={on} label={label} onChange={onChange} /> : <span data-access-word aria-hidden="true" className="flex-none text-base text-muted-foreground">{word}</span>}
    </div>
  )
}
