// The Library's header on a computer: an icon while it rests, its word once it's doing something. Search opens in place,
// the folder menu picks where files came from ("Recently deleted" is in it), then Sort, Select, Upload and the view.
import { Fragment, useEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { LibraryView } from '../../state/store'
import { DropdownMenu, DropdownMenuRadioGroup, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { Icon, IconButton, MenuContent, MenuPick, Segmented } from '../../ui'
import { SearchBox } from '../../ui/fields'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

const VIEWS: [LibraryView, string, string][] = [['gallery', 'Gallery', 'grid_view'], ['list', 'List', 'menu']]

/** One of a menu's choices: its id, its words, and an icon and a count for a place. */
export interface ToolChoice { id: string; name: string; icon?: string; count?: number; /** Below a line, apart from the rest. */ apart?: boolean }

const TOOL = 'inline-flex h-9 min-w-9 flex-none cursor-pointer items-center justify-center gap-1.75 rounded-lg px-2 text-sm font-strong text-foreground-3 transition-colors hover:bg-fill hover:text-foreground aria-expanded:bg-fill aria-expanded:text-foreground'
/** Doing something: a dark pill with its word. */
const TOOL_ON = 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground aria-expanded:bg-primary aria-expanded:text-primary-foreground'

/** An icon that opens a menu of choices. Anything but the `rest` choice shows as a dark pill with its word and an x that goes back to it. */
function ToolMenu({ icon, label, tip, menuLabel, value, rest, choices, onPick, clearLabel, check, width }: {
  icon: string; label: string; tip: string; menuLabel: string; value: string; rest: string; choices: ToolChoice[]; onPick: (id: string) => void
  clearLabel: string; check?: boolean; width: string
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const name = choices.find(c => c.id === value)?.name ?? value
  const on = value !== rest
  return (
    <span className="inline-flex flex-none">
      <DropdownMenu modal={false}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button ref={trigger} type="button" aria-label={`${label}: ${name}`} className={cn(TOOL, on && TOOL_ON, on && 'rounded-r-none pr-1 pl-2.25')}>
                <Icon name={icon} size={18} />{on && <span>{name}</span>}
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          {!on && <TooltipContent>{tip}</TooltipContent>}
        </Tooltip>
        <MenuContent align="end" collisionPadding={16} aria-label={menuLabel} aria-labelledby={undefined} className={cn('max-w-screen-gutter', width)}>
          <DropdownMenuRadioGroup value={value} onValueChange={onPick} aria-label={menuLabel}>
            {choices.map(c => (
              <Fragment key={c.id}>
                {c.apart && <DropdownMenuSeparator className="mx-2.5 my-1.5" />}
                <MenuPick value={c.id} check={check}>
                  {c.icon && <Icon name={c.icon} size={18} />}{c.name}
                  {c.count !== undefined && <span className="ml-auto text-sm text-muted-foreground tabular-nums">{c.count}</span>}
                </MenuPick>
              </Fragment>
            ))}
          </DropdownMenuRadioGroup>
        </MenuContent>
      </DropdownMenu>
      {on && (
        // The x goes with the pill, so the focus goes to the icon that's left.
        <button type="button" aria-label={clearLabel} onClick={() => { onPick(rest); trigger.current?.focus() }}
          className="flex h-9 w-7.5 cursor-pointer items-center justify-center rounded-r-lg bg-primary text-primary-foreground focus-visible:z-raised">
          <Icon name="close" size={14} />
        </button>
      )}
    </span>
  )
}

/** The search: an icon that opens into a box in its place. Closing it gives the focus back to the icon. */
function SearchTool({ open, onOpen, q, onSearch, button }: { open: boolean; onOpen: (open: boolean) => void; q: string; onSearch: (q: string) => void; button: RefObject<HTMLButtonElement | null> }) {
  const was = useRef(open)
  useEffect(() => {
    if (was.current && !open) button.current?.focus()
    was.current = open
  }, [open, button])
  return (
    <div className={cn('flex min-w-9 transition-all duration-320 ease-out motion-reduce:transition-none', open ? 'w-62.5' : 'w-9 flex-none')}>
      {open
        ? <SearchBox value={q} onChange={onSearch} onClose={() => onOpen(false)} placeholder="Search library" label="Search library" />
        : <IconButton ref={button} icon="search" label="Search library" tip="Search" shortcut={{ label: '/', aria: '/' }} size={18} box="icon-lg" className="hover:bg-fill hover:text-foreground" onClick={() => onOpen(true)} />}
    </div>
  )
}

export function LibraryTools({ search, place, sort, selecting, onSelect, onUpload, view, onView }: {
  search: { open: boolean; onOpen: (open: boolean) => void; q: string; onSearch: (q: string) => void; button: RefObject<HTMLButtonElement | null> }
  place: { value: string; choices: ToolChoice[]; onPick: (id: string) => void }
  sort: { value: string; choices: ToolChoice[]; onPick: (id: string) => void }
  selecting: boolean; onSelect: () => void
  /** Absent: nothing can be added here (the demo, and the deleted files). */
  onUpload?: () => void
  view: LibraryView; onView: (v: LibraryView) => void
}): ReactNode {
  const icon = 'hover:bg-fill hover:text-foreground'
  return (
    // As tall as the open search, so opening it moves nothing under the header.
    <div className="flex min-h-9.5 min-w-0 flex-wrap items-center justify-end gap-1.5">
      <SearchTool {...search} />
      <ToolMenu icon="folder_open" label="Where files came from" menuLabel="Where files came from" tip="Where from" value={place.value} rest="all" choices={place.choices} onPick={place.onPick} clearLabel="Show files from everywhere" width="w-64.5" />
      <ToolMenu icon="sort" label="Sort" menuLabel="Sort" tip="Sort" value={sort.value} rest="Newest" choices={sort.choices} onPick={sort.onPick} clearLabel="Sort by newest" check width="w-44.5" />
      <IconButton icon="check_circle" label="Select" size={18} box="icon-lg" aria-pressed={selecting} className={selecting ? cn(TOOL_ON, 'rounded-lg') : icon} onClick={onSelect} />
      {onUpload && <IconButton icon="upload_file" label="Upload" size={18} box="icon-lg" className={icon} onClick={onUpload} />}
      <span aria-hidden="true" className="mx-1.5 h-5 w-px flex-none bg-border-strong/60" />
      <Segmented label="View" value={view} options={VIEWS} onChange={onView} className="flex-none *:h-7 *:w-8.5 *:px-0 *:py-0" />
    </div>
  )
}
