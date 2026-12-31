// The routine row's "Next run" words, in a file of their own that loads with the Routines page only.
/**
 * The routine row's "Next run": "Off" for a routine switched off (it won't run, so no date), "Paused" for one that is on
 * while the agent is paused, else the date `date` gives. A locked routine shows the date its stage plans. The same order as its details.
 */
export const rowNextRun = (it: { on: boolean; locked: boolean }, paused: boolean, date: () => string): string =>
  it.locked ? date() : !it.on ? 'Off' : paused ? 'Paused' : date()
