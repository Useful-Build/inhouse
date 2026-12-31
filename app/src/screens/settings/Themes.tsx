// Light, dark or whatever the computer says, each as a small picture of the app in it. Saved in this browser only.
import { cn } from '@/lib/utils'
import type { Theme } from '@/lib/theme'
import { THEME_LABELS } from '@/lib/theme-labels'
import { RadioCard, RadioGroup } from '../../ui/radio'

/** The app in one look: its sidebar, a title and a card. `theme-light` and `theme-dark` set that look's colours whatever the page's own is (index.css). */
function Picture({ look, className }: { look: 'light' | 'dark'; className?: string }) {
  return (
    <span className={cn('grid h-24 grid-cols-theme overflow-hidden rounded-xl border border-border bg-background', look === 'dark' ? 'theme-dark' : 'theme-light', className)}>
      <span className="flex flex-col gap-1.25 border-r border-border px-2 py-2.25">
        <i className="mb-0.5 size-2.25 rounded-xs bg-mark" />
        <i className="h-1 rounded-full bg-fill-strong" /><i className="h-1 w-7/10 rounded-full bg-fill-strong" /><i className="h-1 w-17/20 rounded-full bg-fill-strong" />
      </span>
      <span className="flex flex-col gap-1.5 px-2.75 py-3">
        <i className="h-1.5 w-9/20 rounded-full bg-foreground" />
        <i className="h-10.5 rounded-md border border-border bg-card" />
      </span>
    </span>
  )
}

const PICTURES = {
  system: (
    <span className="relative block h-24 overflow-hidden rounded-xl border border-border">
      <Picture look="light" className="absolute inset-0 h-auto rounded-none border-0" />
      <Picture look="dark" className="theme-half absolute inset-0 h-auto rounded-none border-0" />
    </span>
  ),
  light: <Picture look="light" />,
  dark: <Picture look="dark" />,
}

export function Themes({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  return (
    <RadioGroup value={theme} onValueChange={v => setTheme(v as Theme)} aria-label="Theme" data-setting="Theme" className="grid-cols-3">
      {(Object.keys(THEME_LABELS) as Theme[]).map(t => <RadioCard key={t} value={t} title={THEME_LABELS[t]} picture={<span aria-hidden="true" className="block">{PICTURES[t]}</span>} />)}
    </RadioGroup>
  )
}
