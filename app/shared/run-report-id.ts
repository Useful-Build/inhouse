// The id of a run's report served at the top of its chat's newest page (route 175, a run whose report is kept on the
// run): not a chat message, and the same on every read of that page, running or ended. No zod here: the demo client
// reads it (build-support/csp-imports.test.ts).
export const runReportId = (chatId: string): string => `${chatId}.report`
export const isRunReportId = (id: string, chatId: string): boolean => id === runReportId(chatId)
