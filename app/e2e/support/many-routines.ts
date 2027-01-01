// A team with many routines, as the demo saves routines made in tasks: with the sample's own six, 24 team routines on
// the page and 12 deleted ones, past what either list shows before its Show all.
const TEAM = [
  'Low review alert', 'Wholesale heads-up', 'Ad spend watch', 'Discount code clean-up', 'Out of stock emails', 'Late supplier check',
  'Gift order notes', 'Draft order follow-up', 'Returns waiting a week', 'Bundle stock check', 'Abandoned cart summary', 'Shipping cost check',
  'New customer count', 'Price match list', 'Photo gaps', 'Warehouse hours', 'Repeat buyer list', 'Month end close',
]
const DELETED = [
  'Old stock email', 'Daily order count', 'Tuesday ads recap', 'Supplier price watch', 'Instagram mention list', 'VIP birthday tags',
  'Holiday shipping note', 'Sample order check', 'Returns by size', 'Staff order list', 'Summer sale recap', 'Old payout check',
]
export const TEAM_ROUTINES = 24
export const DELETED_ROUTINES = DELETED.length
/** The eleventh deleted one: the first that Show all brings. */
export const FIRST_DELETED_HIDDEN = DELETED[10]!

const idAt = (i: number) => `routine-chat-${i + 1}`
/** For `fx.seedSaved`. */
export const MANY_ROUTINES = {
  routinesExtra: [...TEAM, ...DELETED].map((name, i) => ({
    id: idAt(i), name, freq: 'Daily', day: 'Every day', time: { hour: 8, minute: 0 }, next: 'Next run Tue, Nov 17 at 8:00 AM', note: '', what: `${name} every day at 8`,
  })),
  routinesDeleted: Object.fromEntries(DELETED.map((_, i) => [idAt(TEAM.length + i), true])),
}
