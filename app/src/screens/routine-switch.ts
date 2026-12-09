// A routine's on/off switch, on its row and in its details. The agent's global pause doesn't move it: the switch shows
// the routine's own setting, and the pause shows apart in plain words ("Paused" for the next run).

/** What the switch shows (`on`) and what a click saves (`turnsTo`), whether or not the agent is paused. */
export const routineSwitch = (it: { on: boolean }, _paused: boolean): { on: boolean; turnsTo: boolean } => ({ on: it.on, turnsTo: !it.on })

/**
 * The routine row's "Next run": "Paused" while the agent is paused, "Off" for a routine switched off (it won't run, so no
 * date), else the date `date` gives. A locked routine shows the date its stage plans. The same order as its details.
 */
export const rowNextRun = (it: { on: boolean; locked: boolean }, paused: boolean, date: () => string): string =>
  it.locked ? date() : paused ? 'Paused' : it.on ? date() : 'Off'
