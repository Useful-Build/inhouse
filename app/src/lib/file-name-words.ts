// A refused file name in words (U-20): which rule it broke, for the upload's refusal and the saved file's note.
/** A refused file name, said by the rule it breaks (U-20): too long, or a character a file name can't hold. */
export function badNameWhy(name: string): string {
  if (/[#\\]/.test(name)) return 'its name holds # or \\, which a file name here can\'t'
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return 'its name holds a control character'
  if (new TextEncoder().encode(name).length > 200) return 'its name is too long'
  return "its name can't be used"
}
