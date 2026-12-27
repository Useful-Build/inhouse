// What `me().can` lets a settings row's control do: a control the person's role doesn't allow shows as
// read-only text, and an action only an Admin may take isn't offered. A setting follows its scope in the registry:
// brand settings need `editBrandSettings`, technical ones `editTechnical`; a person's own settings (and photo) are theirs.
import type { Can, ResourceKey } from '../../agent/types'
import { settingRow } from '../../../shared/contract/settings-table'
import type { Row } from './content'

/**
 * Whether a row's control works for this person. With no `me()` yet, the demo allows everything (its Loading scenario) and the product allows
 * nothing (`failClosed`): a control must never show for a person whose role isn't known.
 */
export function allowance(row: Row, can: Can | undefined, failClosed = false): boolean {
  if (!can) return !failClosed
  // A model row's switch and effort picker are both technical settings.
  if (row.kind === 'mode') return can.editTechnical
  if (row.can) return can[row.can]
  const scope = row.key ? settingRow(row.key)?.scope : undefined
  return scope === 'brand' ? can.editBrandSettings : scope === 'technical' ? can.editTechnical : true
}

/** Whether this person may add and remove websites (`t:webfetch`, a brand setting): the same rule as any brand row. */
export const mayEditWebsites = (can: Can | undefined, failClosed = false): boolean =>
  allowance({ title: '', desc: '', kind: 'text', value: '', need: 0, key: 't:webfetch' }, can, failClosed)

/** Whether this person may change the Slack notice channels (route 75): the `editBrandSettings` key, never a role name. */
export const mayEditNotify = (can: Can | undefined): boolean => !!can?.editBrandSettings


/** Whether a row's Remove button shows: the key the row names (a channel: `editBrandSettings`), else a member's removal. */
export const showsRemove = (row: Row, can: Can | undefined): boolean => !!row.remove && can?.[row.remove.can ?? 'remove'] !== false

/** The lists a settings page stands on: it says so while one is read, and what couldn't load when a read fails. */
export function pageResources(tab: string): ResourceKey[] {
  switch (tab) {
    case 'team-members': return ['members']
    case 'team-audit': return ['audit']
    case 'team-data': return ['members']
    case 'you-memory': case 'team-memory': return ['memory']
    case 'team-agent': return ['memory', 'skills']
    case 'team-modes': return ['models']
    case 'team-spend': return ['usage']
    case 'team-slack': return ['tools']
    default: return []
  }
}
