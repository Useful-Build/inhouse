// The messages between the app and the frame that draws diagrams (S-02b). Mermaid runs only inside that frame: a
// sandboxed iframe (`allow-scripts`, never `allow-same-origin`) whose page carries a CSP with no network, so whatever a
// diagram makes Mermaid try (an image, an address in its style) never leaves the browser, and nothing in the frame can
// read the app's page, cookies or storage. The frame's page sends one `ready` on its window, carrying a MessagePort; every
// draw and every answer then goes over that port, which belongs to that page alone (a page the frame navigated to holds
// no end of it). The app sends one draw request at a time; the frame answers with the figure's markup or why it failed.
// P6: when the frame reports a load after `ready`, the app sends a `check`, and the page that holds the port answers
// `here` (a page the frame was navigated to can't, so the app ends the frame).
// Each side checks a message's size before sending it, and reads the other's only through these readers, which take
// exactly the shapes below and nothing else (no extra keys, every value its type, within its size).
import type { DiagramTheme } from './diagram-theme'

export { DIAGRAM_FRAME_SCRIPT, DIAGRAM_WRAPPER_PAGE } from '../../../../shared/diagram-types'

/** A figure's id as diagram.tsx makes it: Mermaid's root id, and what ties an answer to its request. */
const ID = /^ih-diagram-\d{1,9}$/
/**
 * The largest figure the app takes (characters of markup). Mermaid caps a source at 50,000 characters; the biggest figures
 * the chat draws (a long gantt, a flowchart of a few hundred nodes) are a few hundred thousand.
 */
export const MAX_SVG = 2_000_000
/** The longest source the app sends. */
export const MAX_SOURCE = 200_000
/** The longest failure message the app takes (it is only logged). */
export const MAX_MESSAGE = 2_000

/** App to frame: draw `source` as figure `id` in `theme`. */
export interface DrawRequest { type: 'inhouse:diagram:draw'; id: string; source: string; theme: DiagramTheme }
/** App to frame: answer `here` if this page still holds the port (the frame reported a load). */
export interface CheckRequest { type: 'inhouse:diagram:check' }
/** Everything the app sends over the port. */
export type AppMessage = DrawRequest | CheckRequest

/** Frame to app. */
export type FrameMessage =
  /** Mermaid and the font are loaded: the frame takes requests, over the one port this message carries. Sent once, on the window. */
  | { type: 'inhouse:diagram:ready' }
  | { type: 'inhouse:diagram:drawn'; id: string; svg: string }
  /** `stage`: `parse` when Mermaid couldn't read the source, `draw` when it read it but couldn't lay it out. */
  | { type: 'inhouse:diagram:failed'; id: string; stage: 'parse' | 'draw'; message: string }
  /** The answer to a CheckRequest. */
  | { type: 'inhouse:diagram:here' }

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
const hasKeys = (v: Record<string, unknown>, keys: string[]) => {
  const own = Object.keys(v)
  return own.length === keys.length && keys.every(k => Object.hasOwn(v, k))
}
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max

/** A frame's message, or null when it is not exactly one of FrameMessage's shapes. */
export function readFrameMessage(data: unknown): FrameMessage | null {
  if (!isRecord(data)) return null
  switch (data.type) {
    case 'inhouse:diagram:ready':
    case 'inhouse:diagram:here':
      return hasKeys(data, ['type']) ? { type: data.type } : null
    case 'inhouse:diagram:drawn':
      return hasKeys(data, ['type', 'id', 'svg']) && text(data.id, 40) && ID.test(data.id) && text(data.svg, MAX_SVG)
        ? { type: data.type, id: data.id, svg: data.svg }
        : null
    case 'inhouse:diagram:failed':
      return hasKeys(data, ['type', 'id', 'stage', 'message']) && text(data.id, 40) && ID.test(data.id) &&
        (data.stage === 'parse' || data.stage === 'draw') && text(data.message, MAX_MESSAGE)
        ? { type: data.type, id: data.id, stage: data.stage, message: data.message }
        : null
    default:
      return null
  }
}

/** A theme value: a string, a boolean, or one level of strings (Mermaid's `xyChart`). */
const themeValue = (v: unknown) => typeof v === 'string' || typeof v === 'boolean' ||
  (isRecord(v) && Object.values(v).every(x => typeof x === 'string'))

/** The app's request, or null when it is not exactly DrawRequest's shape. */
export function readDrawRequest(data: unknown): DrawRequest | null {
  if (!isRecord(data) || data.type !== 'inhouse:diagram:draw' || !hasKeys(data, ['type', 'id', 'source', 'theme'])) return null
  const { id, source, theme } = data
  if (!text(id, 40) || !ID.test(id) || !text(source, MAX_SOURCE) || !isRecord(theme) || !hasKeys(theme, ['dark', 'fontFamily', 'themeVariables'])) return null
  if (typeof theme.dark !== 'boolean' || !text(theme.fontFamily, 500) || !isRecord(theme.themeVariables)) return null
  if (!Object.values(theme.themeVariables).every(themeValue)) return null
  return { type: 'inhouse:diagram:draw', id, source, theme: theme as unknown as DiagramTheme }
}

/** The app's message, or null when it is not exactly one of AppMessage's shapes. */
export function readAppMessage(data: unknown): AppMessage | null {
  if (isRecord(data) && data.type === 'inhouse:diagram:check') return hasKeys(data, ['type']) ? { type: data.type } : null
  return readDrawRequest(data)
}
