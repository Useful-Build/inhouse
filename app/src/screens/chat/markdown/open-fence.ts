import { createContext } from 'react'

/** True while the text is streaming and ends inside an open fence: its last code block is still being written. */
export const OpenFenceContext = createContext(false)

/**
 * True while the text is an answer's words as the model writes them, before the server has checked them: inert (no link of
 * any kind, `#/` included, no picture loaded, no diagram drawn: its box waits). A context, not a look of its own, so the
 * same elements carry on when the stored, checked text takes over (a new component set would remount the whole answer).
 */
export const UncheckedContext = createContext(false)
