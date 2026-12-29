// Turns the model's token ids back into text, by the rules in its own tokenizer.json: "▁" is a space, "<0x41>" is a raw
// byte (for letters outside the vocabulary), and the special tokens are never text.

export interface TokenizerFile { model: { vocab: Record<string, number> }; added_tokens: { id: number; special: boolean }[] }

const BYTE = /^<0x([0-9A-F]{2})>$/

export function readTokenizer(file: TokenizerFile): (ids: readonly number[]) => string {
  const pieces: string[] = []
  for (const [piece, id] of Object.entries(file.model.vocab)) pieces[id] = piece
  const special = new Set(file.added_tokens.filter(t => t.special).map(t => t.id))
  const utf8 = new TextEncoder()
  return ids => {
    const bytes: number[] = []
    for (const id of ids) {
      if (special.has(id)) continue
      const piece = pieces[id]
      if (piece === undefined) throw new Error(`The dictation model gave token ${id}, which its vocabulary doesn't have.`)
      const raw = BYTE.exec(piece)
      if (raw) bytes.push(parseInt(raw[1]!, 16))
      else bytes.push(...utf8.encode(piece.replaceAll('▁', ' ')))
    }
    return new TextDecoder().decode(Uint8Array.from(bytes)).trim()
  }
}
