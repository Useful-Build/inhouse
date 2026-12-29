// Opening the microphone, and what a person is told when it doesn't open.

/** Rejects with the browser's own error. */
export function openMicrophone(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(new DOMException('No microphone here', 'NotFoundError'))
  return navigator.mediaDevices.getUserMedia({ audio: true })
}

export const closeMicrophone = (stream: MediaStream): void => { for (const track of stream.getTracks()) track.stop() }

export const COULD_NOT = "Couldn't turn that into text. Try again."

export function microphoneProblem(e: unknown): string {
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return "The microphone is blocked. Allow it in your browser's site settings, then try again."
    if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return "Couldn't find a microphone. Plug one in and try again."
    if (e.name === 'NotReadableError') return 'The microphone is in use by another app. Close that app and try again.'
  }
  return COULD_NOT
}

/** Whether the browser would open the microphone without a question. Some browsers can't say. */
export async function microphonePermission(): Promise<PermissionState | 'unknown'> {
  try {
    return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state
  } catch {
    return 'unknown' // Firefox and Safari have refused this name: treated as "would ask", so nothing opens by itself.
  }
}
