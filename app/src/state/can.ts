// What the signed-in person may do, from `me().can` (U-12): each key is tied to the server's own access row
// (server/access-matrix.ts `canRows`), so a control shows only where the server would accept it. False until `me()` is in.
import { useSyncExternalStore } from 'react'
import { agent } from '../agent'
import type { CanKey } from '../../shared/contract/me'

export const canNow = (key: CanKey): boolean => agent.me()?.can[key] === true
export const useCan = (key: CanKey): boolean => useSyncExternalStore(agent.subscribe, () => canNow(key), () => canNow(key))
