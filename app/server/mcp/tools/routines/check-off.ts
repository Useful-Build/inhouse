// The one brand setting a tool may change: the tools the built-in store check leaves out (`t:check_off`). A tool gets
// this door and never the settings store, so no handler can name another key, owner or scope. The door is the store's
// own read and write for that one setting: route 10's Admin rule (in the write's statement) and its audit line.
import type { At } from '../../../db/members.ts'
import { BRAND_OWNER } from '../../../db/settings.ts'
import type { SettingStore } from '../../../db/settings.ts'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS, checkToolsOff } from '../../../../shared/contract/settings-table.ts'
import type { CheckOffTool } from '../../../../shared/contract/settings-table.ts'

export interface CheckOffDoor {
  /** The tools left out now, and the setting's revision (0: never written). */
  read(): Promise<{ off: CheckOffTool[]; rev: number }>
  /** Stores `off` as the whole set when the setting is still at `ifRev` and the writer is an active Admin. */
  write(off: readonly CheckOffTool[], ifRev: number, at: At): Promise<'ok' | 'conflict' | 'not_admin'>
}

export function checkOffDoor(settings: Pick<SettingStore, 'list' | 'write'>): CheckOffDoor {
  return {
    async read() {
      const stored = (await settings.list(BRAND_OWNER, 'brand')).find(s => s.key === CHECK_OFF_SETTING)
      return { off: checkToolsOff(stored?.value), rev: stored?.rev ?? 0 }
    },
    async write(off, ifRev, at) {
      // Each tool once, in the check's order: the only text the setting takes.
      const value = CHECK_OFF_TOOLS.filter(t => off.includes(t)).join('\n')
      const done = await settings.write({ owner: BRAND_OWNER, scope: 'brand', key: CHECK_OFF_SETTING, value, ifRev }, at)
      if ('ok' in done) return 'ok'
      if ('conflict' in done) return 'conflict'
      if (done.refused === 'not_admin') return 'not_admin'
      throw new Error(`the store check's tools setting was refused (${done.refused})`)
    },
  }
}
