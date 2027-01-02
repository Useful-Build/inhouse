// Search box, tap areas and the confirm dialog, on the shadcn Input. Keyboard, focus and roles come from there.
// The dropdown lives in select-field.tsx.
import { useEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { isPluginsPage } from '../shell/nav'
import { useUi } from '../state/store'
import { Button, Icon, IconButton, Window } from './index'

/**
 * A 44px tap area on a phone for a control drawn smaller (a 28 or 32px icon button): an invisible box around it takes
 * the tap. Add it on a phone only; `row` grows it up and down only, for controls that sit side by side.
 */
export const TAP = 'relative after:absolute after:top-1/2 after:left-1/2 after:size-full after:min-h-11 after:min-w-11 after:-translate-x-1/2 after:-translate-y-1/2'
export const TAP_ROW = 'relative after:absolute after:inset-x-0 after:-inset-y-1.5'
/** A 44px-tall tap area as wide as the control: for small controls packed in a row (a message's 28px actions), so the areas never overlap. */
export const TAP_Y = 'relative after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2'

const SEARCH_SIZE = {
  sm: 'h-8 gap-2 pr-0.5 pl-2.5 text-sm',
  default: 'h-9.5 gap-2.5 pr-1.5 pl-3.5 text-base',
  plugin: 'h-10 gap-1.75 rounded-plugin-control border-border pr-1 pl-3 text-base transition-shadow hover:border-border-strong focus-within:shadow-plugin-lift',
}
/**
 * The one search box: a card-coloured field with an input's border, 38px like the large buttons beside it. A field,
 * never a fill, so it can't read as the selected row under it (the Settings and Library menus). `className` places it
 * in its row (`basis-55`, `flex-none`), never restyles it. `sm` is 32px, over a menu of small rows (Settings). `plugin` is
 * a Plugins page's, 40px beside its 40px buttons. With `onClose` the box is one that opened from an icon: it takes the
 * focus as it opens, its x always shows, and the x and Escape both clear and close it.
 */
export function SearchBox({ value, onChange, placeholder, label, size = 'default', onKeyDown, onClose, className }: {
  value: string; onChange: (v: string) => void; placeholder: string; label: string; size?: 'default' | 'sm' | 'plugin'; className?: string
  /** Keys the box doesn't use itself (Escape clears it): the arrow into the results, Enter on the first one. */
  onKeyDown?: (e: ReactKeyboardEvent<HTMLInputElement>) => void
  onClose?: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const opens = onClose !== undefined
  useEffect(() => { if (opens) input.current?.focus() }, [opens])
  const clear = () => { onChange(''); if (onClose) onClose(); else input.current?.focus() }
  const phone = useUi(s => s.phone)
  return (
    <div className={cn('flex min-w-0 flex-1 items-center rounded-lg border border-input bg-card text-muted-foreground focus-within:border-border-strong focus-within:shadow-halo', SEARCH_SIZE[size], className)}>
      <Icon name="search" size={{ sm: 15, default: 17, plugin: 18 }[size]} />
      <Input ref={input} type="search" value={value} placeholder={placeholder} aria-label={label} autoComplete="off" spellCheck={false}
        onChange={e => onChange(e.target.value)} onKeyDown={e => { if (e.key === 'Escape' && (value || onClose)) { e.stopPropagation(); onChange(''); onClose?.() } else onKeyDown?.(e) }}
        className="h-full flex-1 rounded-none border-0 bg-transparent p-0 text-parent focus:shadow-none [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none" />
      {(value || onClose) && <IconButton icon="close" label="Clear search" tip={false} size={16} box="icon-sm" className={cn(phone && TAP)} onClick={clear} />}
    </div>
  )
}

/**
 * Escape for a question or a dialog: the window leaves it to the screens, so each listens for it here. One listener for
 * its life: the screen re-renders while Escape is on its way to the window, and a listener swapped in mid-dispatch would
 * miss it.
 */
export function useEscape(onEscape: () => void): void {
  const latest = useRef(onEscape)
  useEffect(() => { latest.current = onEscape })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') latest.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/**
 * The one question before a change that takes something away (Delete, Replace, removing a role): a title, a line on
 * what happens and Cancel or the action. Cancel has focus first, and Escape cancels. On a Plugins page it takes those
 * pages' own dialog look. `tone="primary"`: the action allows something and takes nothing away (Trust it, Share).
 */
export function Confirm({ label, title, children, action, tone = 'destructive', onCancel, onConfirm, closeFocus }: {
  label: string; title: string; children: ReactNode; action: string; tone?: 'destructive' | 'primary'; onCancel: () => void; onConfirm: () => void
  /** On close, focus this instead of what opened the question. */
  closeFocus?: () => HTMLElement | null
}) {
  useEscape(onCancel)
  const plugin = useUi(s => isPluginsPage(s.page))
  return (
    <Window onClose={onCancel} label={label} size={plugin ? 'question' : 'sm'} layer="confirm" initialFocus="[data-cancel]" closeFocus={closeFocus}>
      <div className={plugin ? 'overflow-y-auto p-6' : 'px-5.5 pt-5.5 pb-5'}>
        <h2 className="text-xl font-semibold tracking-stat">{title}</h2>
        <p className={cn('mb-0 text-base leading-prose', plugin ? 'mt-1.5 text-pretty text-muted-foreground' : 'mt-2 text-foreground-3')}>{children}</p>
        <div className={cn('flex justify-end gap-2', plugin ? 'mt-6' : 'mt-5')}>
          <Button variant={plugin ? 'ghost' : 'outline'} size="lg" className={plugin ? 'text-foreground' : undefined} data-cancel onClick={onCancel}>Cancel</Button>
          <Button variant={tone} size="lg" onClick={onConfirm}>{action}</Button>
        </div>
      </div>
    </Window>
  )
}
