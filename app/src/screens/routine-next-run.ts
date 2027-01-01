// The routine row's "Next run" words, in a file of their own that loads with the Routines page only.
/**
 * The routine row's "Next run": "Off" for a routine switched off (it won't run, so no date), "Paused" for one that is on
 * while the agent is paused, else the date `date` gives. The same order as its details.
 */
export const rowNextRun = (it: { on: boolean }, paused: boolean, date: () => string): string =>
  !it.on ? 'Off' : paused ? 'Paused' : date()
