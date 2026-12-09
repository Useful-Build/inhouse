// The routine row's "Next run" words, apart from routine-switch.ts so they load with the Routines page only (the chat's
// routine card pulls routine-switch.ts into the first load).
/**
 * The routine row's "Next run": "Paused" while the agent is paused, "Off" for a routine switched off (it won't run, so no
 * date), else the date `date` gives. A locked routine shows the date its stage plans. The same order as its details.
 */
export const rowNextRun = (it: { on: boolean; locked: boolean }, paused: boolean, date: () => string): string =>
  it.locked ? date() : paused ? 'Paused' : it.on ? date() : 'Off'
