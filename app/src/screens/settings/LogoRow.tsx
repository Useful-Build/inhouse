// General's first row: the brand's own logo, or the letter that stands in for it. A file it can't take is refused here, beside
// the button; a save that failed is told by the agent's own notice, and the logo there was comes back.
import { useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../../agent'
import type { AgentData } from '../../agent/types'
import { BrandTile, Button } from '../../ui'
import { NOT_READABLE, PHOTO_TYPES, PhotoDecodeError, fittedLogo, pictureRefusal } from '../../ui/photo'
import { ROW_TEXT, ROW_TITLE, SavedMark } from './SettingRow'
import type { Row } from './content'
import { useControlSize } from './control-size'
import { sayWhenSaved } from './saved'
import { tell } from './write'

/** The row's name for its "Saved" mark: the logo is no setting, so the row has no key. */
const SAVED = 'logo'

export function LogoRow({ row, brand, editable }: { row: Row; brand: AgentData['meta']['brand']; editable: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState<string | null>(null)
  const { button } = useControlSize()
  const save = (dataUrl: string | null) => {
    const write = agent.setBrandLogo(dataUrl)
    tell(write)
    sayWhenSaved(SAVED, write)
  }
  const pick = async (file: File | undefined) => {
    if (!file) return
    const refused = pictureRefusal(file)
    setError(refused)
    if (refused) return
    try { save(await fittedLogo(file)) }
    catch (e) {
      if (!(e instanceof PhotoDecodeError)) console.error('Inhouse: could not read the logo.', e)
      setError(e instanceof PhotoDecodeError ? NOT_READABLE : "Couldn't read that image. Try another one.")
    }
  }
  // In a narrow window the buttons go under the words, at the row's end, instead of squeezing them.
  return (
    <div data-setting={row.title} className="flex flex-wrap items-center gap-x-7 gap-y-3.5 rounded-t-2xl px-5 py-3.75">
      <div className="flex min-w-0 grow basis-65 items-center gap-3.5">
        <BrandTile brand={brand} size="lg" />
        <div className="min-w-0 flex-1">
          <div className={ROW_TITLE}>{row.title}</div>
          {editable && <div className={ROW_TEXT}>{row.desc}</div>}
          {/* Always in the page, so a refusal that appears is read out. */}
          <p role="alert" className={cn('m-0 text-sm text-pretty text-destructive-text', error && 'mt-0.5')}>{error}</p>
        </div>
      </div>
      {editable && (
        <div className="ml-auto flex flex-none items-center gap-2.5">
          <SavedMark of={SAVED} />
          <input ref={input} type="file" accept={PHOTO_TYPES.join(',')} aria-label="Logo file" hidden
            onChange={e => { void pick(e.target.files?.[0]); e.target.value = '' }} />
          <Button ref={upload} variant="outline" onClick={() => input.current?.click()} {...button}>{brand.logoUrl === null ? 'Upload logo' : 'Change logo'}</Button>
          {/* It goes with the logo, so the keyboard's place moves to the button that stays. */}
          {brand.logoUrl !== null && <Button variant="outline" aria-label="Remove logo" onClick={() => { setError(null); upload.current?.focus(); save(null) }} {...button}>Remove</Button>}
        </div>
      )}
    </div>
  )
}
