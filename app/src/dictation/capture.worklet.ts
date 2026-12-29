// Runs on the browser's audio thread: hands every slice of sound to the page, mixed to one channel.

declare const registerProcessor: (name: string, processor: unknown) => void
declare const AudioWorkletProcessor: new () => { readonly port: MessagePort }

class Capture extends AudioWorkletProcessor {
  process([channels]: Float32Array[][]): boolean {
    const first = channels?.[0]
    if (first) {
      const mono = first.slice()
      for (const other of channels.slice(1)) for (let i = 0; i < mono.length; i++) mono[i]! += other[i]!
      if (channels.length > 1) for (let i = 0; i < mono.length; i++) mono[i]! /= channels.length
      this.port.postMessage(mono, [mono.buffer])
    }
    return true
  }
}

registerProcessor('inhouse-capture', Capture)
