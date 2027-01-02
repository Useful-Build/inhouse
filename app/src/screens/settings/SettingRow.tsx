// One row of a settings card: what it is on the left, its control on the right. Every page uses it; a section drawn as a
// list or as cards (Models.tsx, Themes.tsx, WebAccess.tsx) has its own.
import { useRef } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { agent } from '../../agent'
import { keepUnitsTogether } from '../../agent/clock'
import { useUi } from '../../state/store'
import { Avatar, Button, Icon, IconButton, LogoTile, MenuContent, MenuItem, Switch } from '../../ui'
import { NOT_READABLE, PHOTO_TYPES, PhotoDecodeError, pictureRefusal, squarePhoto } from '../../ui/photo'
import { Select } from '../../ui/select-field'
import { TypedField } from './TypedField'
import type { Question, Row } from './content'
import { useControlSize } from './control-size'
import { readParts } from './read-text'
import { sayWhenSaved, useSaved } from './saved'
import { tell } from './write'

/** A question waiting, and what a yes does. */
export type Ask = Question & { go: () => void }

export const CARD = 'rounded-2xl border border-border bg-card'
export const ROW_TITLE = 'text-base font-medium wrap-anywhere'
export const ROW_TEXT = 'mt-0.5 text-sm text-pretty text-muted-foreground'

/** Saves a row's value and says so in the row. Returns the write, when it is one. */
export function saveRow(row: Row, value: string): Promise<unknown> | undefined {
  const write = row.save ? row.save(value) : agent.setSetting(row.key!, value)
  if (write) {
    tell(write, row)
    sayWhenSaved(row.key!, write)
  }
  row.onChange?.(value)
  return write || undefined
}

/** "Saved", in the room kept for it beside the control. Drawn only: the page's status line reads it out. */
export function SavedMark({ of }: { of: string | undefined }) {
  const on = useSaved(of)
  return (
    <span aria-hidden="true" data-saved={on || undefined} className={cn('pointer-events-none inline-flex flex-none items-center gap-1 text-xs font-medium text-muted-foreground transition duration-240 ease-out', on ? 'opacity-100' : 'translate-x-1 opacity-0')}>
      <Icon name="check" size={14} />Saved
    </span>
  )
}

/** A row's `select`. The rest are for a list that names and sizes its own. */
export function RowSelect({ row, onAsk, label = row.title, minWidth, className, display = row.display, drawn, down }: { row: Row; onAsk: (a: Ask) => void; label?: string; minWidth?: number; className?: string; display?: string; drawn?: ReactNode; down?: boolean }) {
  const { field } = useControlSize()
  // A row with labels shows them and saves the value behind the one picked (an unknown saved value shows as it is).
  const shown = (v: string) => row.labels?.[v] ?? v
  const valueOf = (l: string) => Object.keys(row.labels ?? {}).find(k => row.labels![k] === l) ?? l
  return <Select size={field} label={label} minWidth={row.fit ? 0 : minWidth} className={cn(row.fit && 'font-medium', className)} value={shown(row.value)} options={(row.options ?? []).map(shown)} notes={row.notes && Object.fromEntries(Object.entries(row.notes).map(([v, note]) => [shown(v), note]))} disabled={!row.key || row.busy} display={display} drawn={drawn} down={down} onChange={l => {
    const v = valueOf(l)
    const q = row.confirm?.(v)
    if (q) onAsk({ ...q, go: () => { void saveRow(row, v) } })
    else void saveRow(row, v)
  }} />
}

/** A row's or a page header's button. */
export function RowButton({ row, onAsk }: { row: Row; onAsk: (a: Ask) => void }) {
  const { button } = useControlSize()
  const click = () => {
    const q = row.confirm?.('')
    if (q) onAsk({ ...q, go: () => row.onClick?.() })
    else row.onClick?.()
  }
  return <Button variant={row.main ? 'primary' : 'outline'} aria-label={row.ariaLabel} disabled={!row.onClick || row.busy} onClick={click} {...button}>{row.icon && <Icon name={row.icon} size={16} />}{row.value}</Button>
}

/** A row's switch. `on` comes from the toggles, or the row's default. */
export function RowSwitch({ row, on }: { row: Row; on: boolean }) {
  return <Switch on={on} label={row.title} onChange={() => {
    // Left enabled while its save is on the way (a disabled switch drops the keyboard's focus); a second press waits.
    if (row.save) { if (!row.busy) void saveRow(row, on ? 'off' : 'on'); return }
    const write = agent.setToggle(row.key!, !on)
    tell(write, row)
    sayWhenSaved(row.key!, write)
  }} />
}

/** "Change photo", which becomes a menu with Remove once there is one. Saved through the agent, so every avatar updates at once. */
function PhotoControl({ personId }: { personId: string }) {
  const input = useRef<HTMLInputElement>(null)
  const showToast = useUi(s => s.showToast)
  const { button } = useControlSize()
  const has = !!(agent.read().people.members.find(m => m.id === personId)?.photo ?? agent.me()?.photoUrl)
  const pick = async (file: File | undefined) => {
    if (!file) return
    const refused = pictureRefusal(file)
    if (refused) return showToast(refused, { icon: 'info', tier: 'error' })
    try { tell(agent.setPhoto(personId, await squarePhoto(file))) }
    catch (e) {
      if (e instanceof PhotoDecodeError) return showToast(NOT_READABLE, { icon: 'info', tier: 'error' })
      console.error('Inhouse: could not add the photo.', e)
      showToast("Couldn't add the photo.", { icon: 'info', tier: 'error' })
    }
  }
  const upload = () => input.current?.click()
  return (
    <>
      <input ref={input} type="file" accept={PHOTO_TYPES.join(',')} aria-label="Photo file" hidden
        onChange={e => { void pick(e.target.files?.[0]); e.target.value = '' }} />
      {has ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild><Button variant="outline" {...button}>Change photo</Button></DropdownMenuTrigger>
          <MenuContent align="end" aria-label="Photo" aria-labelledby={undefined}>
            <MenuItem onSelect={upload}>Upload a photo</MenuItem>
            <MenuItem variant="destructive" onSelect={() => tell(agent.setPhoto(personId, null))}>Remove photo</MenuItem>
          </MenuContent>
        </DropdownMenu>
      ) : <Button variant="outline" onClick={upload} {...button}>Add a photo</Button>}
    </>
  )
}

/** The "..." at a row's end, holding what takes the row away. */
function RemoveMenu({ row, onAsk }: { row: Row; onAsk: (a: Ask) => void }) {
  const r = row.remove!
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild><IconButton icon="more_horiz" label={`More for ${row.title}`} tip={false} /></DropdownMenuTrigger>
      <MenuContent align="end" aria-label={`More for ${row.title}`} aria-labelledby={undefined}>
        <MenuItem variant="destructive" onSelect={() => onAsk({ title: r.title, text: r.text, action: r.action, go: r.go })}>{r.label}</MenuItem>
      </MenuContent>
    </DropdownMenu>
  )
}

function Control({ row, on, onAsk }: { row: Row; on: boolean; onAsk: (a: Ask) => void }) {
  switch (row.kind) {
    case 'select': return <RowSelect row={row} onAsk={onAsk} />
    case 'text': return <TypedField key={row.key} row={row} type={row.type!} disabled={!row.key} />
    case 'value': return row.value ? <span className="text-right text-base text-foreground-2 tabular-nums">{row.value}</span> : null
    case 'button': return <RowButton row={row} onAsk={onAsk} />
    case 'toggle': return <RowSwitch row={row} on={on} />
    case 'photo': return <PhotoControl personId={row.avatar!.who} />
    // A model's switch and its level are on its card or line (Models.tsx); on a phone they are read as text. The logo's row is its own (LogoRow.tsx).
    case 'mode': case 'logo': return null
  }
}

/** A setting's value as text, on a phone: on its own line under the row's description, whatever the kind. */
function ReadValue({ row, on }: { row: Row; on: boolean }) {
  // A part never breaks inside, and the dot goes with the part after it, so no line starts or ends on a stranded dot.
  const parts = (p: string[]) => p.map((t, i) => <span key={t} className="whitespace-nowrap">{i > 0 && '\u00b7 '}{t}</span>).flatMap((e, i) => i > 0 ? [' ', e] : [e])
  const text = readParts(row, on)
  const shown = typeof text === 'string' ? text : parts(text)
  return shown ? <div className="mt-1.5 text-base text-pretty text-foreground-2">{shown}</div> : null
}

/** A description whose every separator dot is held to the word before it, so a line never starts with one. */
export const descNode = (desc: string): ReactNode => keepUnitsTogether(desc).replaceAll(' \u00b7 ', '\u00a0\u00b7 ')

/** Kinds whose control is an action: never shown as text, and left out for someone whose role can't take it. */
const isAction = (row: Row) => row.kind === 'button' || row.kind === 'photo'

/**
 * In a narrow window the control goes under the words, at the row's end, instead of squeezing them.
 * `readOnly`: a team page on a phone, where settings are read. `denied`: this person's role can't change it. Either way the
 * value shows as text under the description. `known`: the row's person is on the team, so there is an avatar to draw.
 */
export function SettingRow({ row, on, phone, readOnly, denied, known, removable, dense, onAsk }: {
  row: Row; on: boolean; phone: boolean; readOnly: boolean; denied: boolean; known: boolean; removable: boolean; dense?: boolean; onAsk: (a: Ask) => void
}) {
  const asText = (readOnly || denied) && !isAction(row)
  const control = !asText && !(denied && isAction(row))
  const photo = row.kind === 'photo'
  // A change history sentence with a subject of its own doesn't start with the person.
  const title = row.who && row.title.startsWith(row.who) ? <><span className="font-medium">{row.who}</span>{row.title.slice(row.who.length)}</> : row.title
  return (
    <div data-setting={row.title} className={cn(
      'flex gap-x-7 gap-y-3.5 border-t border-divider px-5 first:rounded-t-2xl first:border-t-0 last:rounded-b-2xl',
      photo ? 'py-5' : dense ? 'min-h-13 py-3' : 'min-h-16 py-3.75',
      asText ? 'items-start' : 'items-center', !asText && 'flex-wrap', row.warn && 'bg-warning-tint')}>
      <div className={cn('flex min-w-0 grow items-center', photo ? 'gap-4.5' : 'gap-3.5', asText ? 'basis-0' : 'basis-65')}>
        {row.avatar && known && <span className="flex flex-none"><Avatar who={row.avatar.who} size={row.avatar.size} /></span>}
        {row.logo && <LogoTile k={row.logo} size="md" />}
        <div className="min-w-0 flex-1">
          {photo ? <>
            <div className="text-lg font-semibold tracking-stat wrap-anywhere">{row.also}</div>
            {row.desc && <div className="text-sm text-muted-foreground">{row.desc}</div>}
          </> : <>
            <div className={cn('flex flex-wrap items-center gap-x-2 gap-y-1', row.who ? 'text-base wrap-anywhere' : ROW_TITLE)}>
              <span className="min-w-0">{title}{row.also && <span className="ml-1.75 font-normal text-muted-foreground">{row.also}</span>}</span>
              {row.tag && <Badge variant="secondary">{row.tag}</Badge>}
            </div>
            {row.desc && <div className={cn(ROW_TEXT, row.warn && 'text-warning-text')}>{descNode(row.desc)}</div>}
          </>}
          {asText && <ReadValue row={row} on={on} />}
        </div>
      </div>
      {control && (
        <div className={cn('flex max-w-full flex-none flex-wrap items-center gap-2.5 empty:hidden', !phone && 'ml-auto')}>
          {(row.kind === 'select' || row.kind === 'text' || row.kind === 'toggle') && !phone && <SavedMark of={row.key} />}
          <Control row={row} on={on} onAsk={onAsk} />
          {row.remove && removable && !readOnly && <RemoveMenu row={row} onAsk={onAsk} />}
        </div>
      )}
    </div>
  )
}
