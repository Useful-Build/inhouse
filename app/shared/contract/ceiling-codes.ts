// Stage 1 M3-C (N26): the ceiling's refusal reason, for the Settings page (src/screens/settings/ceiling-words.ts). Its own
// file with no runtime imports, like error-codes.ts, so no snake_case string is in src/ (check-icons) and it loads with
// the Settings screen, not with Today (error-codes.ts loads with Today, under its size budget).
import type { ErrorReason } from './common.ts'

/** A change to the Inhouse ceiling while editing is switched off (`CEILING_EDIT_ON` false, route 151). */
export const WRITES_OFF = 'writes_off' satisfies ErrorReason
/** An admin's change to the Inhouse ceiling: the access matrix's refusal of an admin's write on a technical row (route 151, rows are the Inhouse team's alone). */
export const ADMIN_READ_ONLY = 'admin_read_only' satisfies ErrorReason
