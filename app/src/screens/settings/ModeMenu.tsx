// A mode's one menu, on its card: the model it runs on, then how hard it thinks as five bars. A pick is saved at once and the
// menu stays open, as the two are often set together.
import { cn } from '@/lib/utils'
import { DropdownMenu, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { OWN_MARK } from '../../components/menu-mark'
import { Button, Icon, MenuContent } from '../../ui'
import { stepAlong } from '../../ui/menu-keys'
import type { Row } from './content'
import { saveRow } from './SettingRow'

const stay = (e: Event) => e.preventDefault()
const save = (row: Row) => (v: string) => { if (v !== row.value) void saveRow(row, v) }

/** `level`: the row of the mode's thinking level. `model`: the row of its model. */
export function ModeMenu({ level, model }: { level: Row; model: Row }) {
  const levels = level.options ?? []
  const at = levels.indexOf(level.value)
  // A model this version doesn't offer still shows as what the mode runs on.
  const models = model.options?.includes(model.value) ? model.options : [model.value, ...(model.options ?? [])]
  const nameOf = (key: string) => model.labels?.[key] ?? key
  const label = `Model and thinking for ${level.title}`
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="lg" aria-label={`${label}: ${nameOf(model.value)} ${level.value}`} className="w-full justify-start px-3 text-sm font-normal data-[state=open]:bg-accent">
          <span className="whitespace-nowrap">{nameOf(model.value)}</span>{' '}
          <span className="ellipsis min-w-0 text-muted-foreground">{level.value}</span>
          <Icon name="expand_more" size={16} className="ml-auto flex-none text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <MenuContent align="start" aria-label={label} aria-labelledby={undefined} className="w-68">
        <DropdownMenuLabel>Model</DropdownMenuLabel>
        <DropdownMenuRadioGroup aria-label="Model" value={model.value} onValueChange={save(model)}>
          {models.map(key => (
            <DropdownMenuRadioItem key={key} value={key} textValue={nameOf(key)} onSelect={stay} className={OWN_MARK}>
              <span className="min-w-0 flex-1">
                <span className="block text-base">{nameOf(key)}</span>
                {model.notes?.[key] && <span className="block text-xs text-muted-foreground">{model.notes[key]}</span>}
              </span>
              <Icon name="check" size={18} className={cn(key !== model.value && 'invisible')} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup aria-label="Thinking" value={level.value} onValueChange={save(level)} onKeyDown={stepAlong} className="px-2.5 pt-1 pb-1.5">
          <div className="flex justify-between text-sm font-medium"><span className="text-muted-foreground">Thinking</span><span>{level.value}</span></div>
          <div className="-mx-1 mt-1 flex">
            {levels.map((l, i) => (
              <DropdownMenuRadioItem key={l} value={l} aria-label={l} textValue={l} onSelect={stay} className={cn(OWN_MARK, 'h-7 flex-1 rounded-md p-0 px-0.5')}>
                <span data-bar={i <= at ? 'on' : 'off'} className={cn('h-1.75 flex-1 rounded-full transition-colors', i <= at ? 'bg-primary' : 'bg-fill-strong')} />
              </DropdownMenuRadioItem>
            ))}
          </div>
          <div className="flex justify-between text-xs text-muted-foreground"><span>Quicker</span><span>Deeper</span></div>
        </DropdownMenuRadioGroup>
      </MenuContent>
    </DropdownMenu>
  )
}
