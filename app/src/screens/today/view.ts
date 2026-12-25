// Which of the day's cards the page shows, and the ids that tie the switch's tabs to the cards under it.
export type TodayView = 'todo' | 'handled'
export const VIEW_PANEL = 'today-cards'
export const tabId = (v: TodayView): string => `today-tab-${v}`
