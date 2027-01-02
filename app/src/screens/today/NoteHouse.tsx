// The logo's house on a card's suggestion: Inhouse offering to do it. It's the helpers' house (the same shapes and colours,
// src/index.css "A helper's house") standing still. HelperFace.tsx draws the one that moves and loads with the chat's helper
// rows; this one is in Today's first load.
import { MARK } from '../../shell/mark-shapes'

export function NoteHouse() {
  return (
    <svg viewBox="0 -1 64 64" aria-hidden="true" data-note-house data-still className="helper-face -my-0.5 size-5 flex-none self-center">
      <path className="hf-wall" d={MARK.house} />
      <path className="hf-line" d={MARK.house} />
      <path className="hf-eye" d={MARK.windows} />
    </svg>
  )
}
