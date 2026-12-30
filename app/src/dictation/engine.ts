// What the composer talks to when someone dictates. The product's engine runs the speech model on this computer
// (device-engine.ts); the demo and the tests run a scripted one (scripted-engine.ts) behind the same interface.

/**
 * `none`: not set up here. `down`: downloading. `open`: everything is here and the model is loading. `offline`,
 * `failed`, `full`: a download that stopped, and why. `ready`: set up.
 */
export type ModelState = 'none' | 'down' | 'open' | 'offline' | 'failed' | 'full' | 'ready'

export interface ModelStatus {
  state: ModelState
  /** How much of the download is here, 0 to 1. */
  share: number
  /** "about 10 seconds left", while it downloads. '' until there's enough of it to tell. */
  left: string
}

/** Someone talking. */
export interface Listening {
  /** How loud it is now, 0 to 1. */
  level(): number
  /** Turns the microphone off and answers everything that was said, '' for nothing. */
  finish(): Promise<string>
  /** Turns the microphone off and drops the sound. */
  cancel(): void
}

export interface DictationEngine {
  /** Whether this browser can run it at all. */
  canRun(): boolean
  /** Whether the model gets one thread here, which makes the text take about three times as long. */
  slow(): boolean
  /** Asks this computer whether the model is here. Settles before the first press is answered. */
  ready(): Promise<void>
  status(): ModelStatus
  subscribe(changed: () => void): () => void
  /** Starts the download, or carries on with one that stopped. */
  download(): void
  /** Stops the download and deletes what arrived. */
  cancelDownload(): void
  /** Deletes the model from this computer. Rejects when it's still here (another tab is using it). */
  remove(): Promise<void>
  /** Opens the microphone. Rejects with the browser's own error. `onEnd` hears a microphone that went away by itself. */
  listen(onEnd: () => void): Promise<Listening>
}
