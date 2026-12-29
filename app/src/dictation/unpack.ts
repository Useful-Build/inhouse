// The model's weights are downloaded packed: cut into 1 MiB blocks, each block's bytes regrouped (all first bytes of
// every 4, then all second bytes, and so on) so gzip packs them tighter. This undoes it while the file streams in.

const BLOCK = 1024 * 1024

/** The unpacked weights. `size` is the length the file list promises: anything else means a broken file. */
export async function unpack(packed: ReadableStream<Uint8Array<ArrayBuffer>>, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(size)
  const block = new Uint8Array(BLOCK)
  let held = 0
  let written = 0
  const flush = () => {
    if (written + held > size) throw new Error('A dictation file is longer than its list says.')
    const quarter = held >> 2
    for (let i = 0; i < quarter; i++) {
      const at = written + i * 4
      out[at] = block[i]!
      out[at + 1] = block[quarter + i]!
      out[at + 2] = block[2 * quarter + i]!
      out[at + 3] = block[3 * quarter + i]!
    }
    out.set(block.subarray(quarter * 4, held), written + quarter * 4)
    written += held
    held = 0
  }
  const reader = packed.pipeThrough(new DecompressionStream('gzip')).getReader()
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    for (let from = 0; from < next.value.length;) {
      const take = Math.min(BLOCK - held, next.value.length - from)
      block.set(next.value.subarray(from, from + take), held)
      held += take
      from += take
      if (held === BLOCK) flush()
    }
  }
  flush()
  if (written !== size) throw new Error('A dictation file is shorter than its list says.')
  return out
}
