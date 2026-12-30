// Whether the sidebar shows as its icon rail: when the person collapsed it, and always on Settings, whose own menu takes
// the room beside it. Leaving Settings brings back whatever they had chosen. Never on a phone, where it's a drawer.
import type { UiState } from '../state/store-types'

export const isRail = (s: Pick<UiState, 'page' | 'phone' | 'sideCollapsed'>): boolean => !s.phone && (s.sideCollapsed || s.page === 'settings')
