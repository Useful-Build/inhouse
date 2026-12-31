// Whether the sidebar shows as its icon rail: when the person collapsed it, and as Settings opens, whose own menu takes the
// room beside it. Expanded there, it stays so until they leave, which brings back whatever they had chosen for the rest of
// the app. Never on a phone, where it's a drawer.
import type { UiState } from '../state/store-types'

export const isRail = (s: Pick<UiState, 'page' | 'phone' | 'sideCollapsed' | 'settingsSideOpen'>): boolean => !s.phone && (s.page === 'settings' ? !s.settingsSideOpen : s.sideCollapsed)
