// The tools a slot was made to leave out, read back from its stored submit (render.ts `StoredSubmit.toolsOff`). Its own
// file with no imports: the end handler reads it, and so does Today's view, which stays pure.

/** The tools a stored slot leaves out, by name; none for a slot made without any. */
export function toolsOffOf(submitJson: string): string[] {
  const off = (JSON.parse(submitJson) as { toolsOff?: unknown }).toolsOff
  if (off === undefined) return []
  if (!Array.isArray(off) || !off.every(t => typeof t === 'string')) throw new Error('a slot\'s left-out tools are not a list of names')
  return off as string[]
}
