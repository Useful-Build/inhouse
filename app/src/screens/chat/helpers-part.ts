// The helpers' parts of the chat's lines (HelpersLine.tsx), outside Today's first load: one loader for both, so the
// chunk is fetched once, the first time a turn has a helper.
import { lazy } from 'react'

const load = () => import('./HelpersLine')
export const HelpersLine = lazy(async () => ({ default: (await load()).HelpersLine }))
export const SettledWords = lazy(async () => ({ default: (await load()).SettledWords }))
