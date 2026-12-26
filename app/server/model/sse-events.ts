/** Splits an event stream (`text/event-stream`) into its events: the push it returns calls `onEvent` with each whole event's text. */
export function sseEvents(onEvent: (block: string) => void): (chunk: Uint8Array) => void {
  const decoder = new TextDecoder()
  let buffer = ''
  return chunk => {
    buffer += decoder.decode(chunk, { stream: true })
    for (;;) {
      const m = /\r?\n\r?\n/.exec(buffer)
      if (!m) break
      onEvent(buffer.slice(0, m.index))
      buffer = buffer.slice(m.index + m[0].length)
    }
  }
}
