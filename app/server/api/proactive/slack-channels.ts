// Routes 189 and 190 (Stage 1 M5-K, N64): the public Slack channels background work may read. Admins only. M5-R landed
// the rows; until M5-K fills this file each answers `not_built` (kit.ts).
import { notBuilt } from './kit.ts'

/** Route 189, `GET /api/proactive/slack-channels`. */
export const listProactiveSlackChannels = notBuilt
/** Route 190, `PUT /api/proactive/slack-channels`: public channels only, checked at Slack. */
export const putProactiveSlackChannels = notBuilt
