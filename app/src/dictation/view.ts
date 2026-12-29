// What the composer draws of a dictation. The composer itself loads this file; everything that changes it
// (control.ts) loads on the first press of the mic.

/** The parts or the worker didn't come up. */
export const COULD_NOT_START = "Couldn't start recording. Check your connection and try again."

/** `asking`: the browser's microphone question is open. `finishing`: the text is on its way. */
export type DictationPhase = 'idle' | 'asking' | 'recording' | 'finishing'
/** The setup panel's steps. */
export type SetupStep = 'ask' | 'permission' | 'down' | 'open' | 'go' | 'offline' | 'failed' | 'full'
export interface Problem { text: string; /** Nothing went wrong, there was just nothing to write. */ plain: boolean }

export interface DictationView {
  phase: DictationPhase
  /** Keeps the box that opens open: text is on its way. */
  held: boolean
  /** The field's words are drawn by the layer over it. `inkHeight` is how tall they are there. */
  layered: boolean
  inkHeight: number
  /** The resting pill's own line, in the field's place. */
  slot: { kind: 'hint'; text: string; traced: boolean } | { kind: 'problem'; problem: Problem } | null
  /** Beside the tools, in an open box. */
  foot: string | null
  /** The row over the field. */
  row: { kind: 'problem'; problem: Problem } | { kind: 'setup'; step: SetupStep } | null
  timer: string
  /** The last 10 seconds: how much of them is left, 1 to 0. Null before. */
  lastTen: number | null
  /** The model's download on the mic, for a composer whose panel is closed. */
  ring: { kind: 'going' | 'waiting' | 'stopped'; share: number } | null
  share: number
  left: string
  /** They pressed Download and start and haven't typed since. */
  waiting: boolean
  /** Set up while they were doing something else: the mic is tinted until it's pressed. */
  armed: boolean
  micLabel: string
  /** For a screen reader. */
  said: string
}

export const IDLE_VIEW: DictationView = {
  phase: 'idle', held: false, layered: false, inkHeight: 0, slot: null, foot: null, row: null, timer: '0:00', lastTen: null,
  ring: null, share: 0, left: '', waiting: false, armed: false, micLabel: 'Dictate', said: '',
}

/** The composer, as a dictation sees it. */
export interface DictationHost {
  /** The box that opens, not a started task's. */
  flex: () => boolean
  open: () => boolean
  box: () => HTMLElement | null
  field: () => HTMLTextAreaElement | null
  value: () => string
  set: (value: string) => void
  /** Which conversation the field is in: a dictation belongs to the one it started in. */
  scope: () => string | null
  /** Names that keep their capital inside a sentence, in small letters. */
  names: () => ReadonlySet<string>
}
