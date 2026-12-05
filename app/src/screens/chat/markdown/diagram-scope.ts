import { createContext } from 'react'

/**
 * Whose diagrams these are: each chat's are drawn in a diagram frame of their own (diagram-frame.ts), so a figure that
 * found a way to run script in one chat's frame can't read another chat's diagrams. Outside a chat, the page's.
 */
export const DiagramScopeContext = createContext('page')
