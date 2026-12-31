// Each theme choice by name, wherever it's offered: Settings and the account menu. Apart from theme.ts, which reads the
// page as it's imported, so Settings' content stays usable without one.
import type { Theme } from './theme'

export const THEME_LABELS: Record<Theme, string> = { system: 'Match my computer', light: 'Light', dark: 'Dark' }
