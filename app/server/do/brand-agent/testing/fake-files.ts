// A fake FileLedgerPort (p3-design section 12) until W3's real one lands, and the files anchor's answer in compose.ts
// until then. `inputs` holds each chat's input rows; `pending` holds outputs waiting for `confirm`.
import type { ChosenFile } from '../../../files-io/store.ts'
import type { ChatFile, FileLedgerPort } from '../ports.ts'

export class FakeFileLedger implements FileLedgerPort {
  calls: { method: keyof FileLedgerPort; args: unknown[] }[] = []
  inputs = new Map<string, ChatFile[]>()
  /** Keyed `<chatId> <turnId> <path> <sha256>`. */
  pending = new Map<string, ChatFile>()

  async confirm(chatId: string, turnId: string, path: string, sha256: string, nowMs: number, parts?: number): Promise<ChatFile | null> {
    this.calls.push({ method: 'confirm', args: [chatId, turnId, path, sha256, nowMs] })
    const f = this.pending.get(`${chatId} ${turnId} ${path} ${sha256}`)
    return f ? { ...f, ...(parts === undefined ? {} : { parts }) } : null
  }
  async previewed(chatId: string, turnId: string, path: string, sha256: string, pages: number | null): Promise<ChatFile | null> {
    this.calls.push({ method: 'previewed', args: [chatId, turnId, path, sha256, pages] })
    const f = this.pending.get(`${chatId} ${turnId} ${path} ${sha256}`)
    return f ? { ...f, previewPages: pages ?? 0 } : null
  }
  async inputsOf(chatId: string, fileIds: readonly string[]): Promise<{ ok: true; files: ChatFile[] } | { missing: string[] }> {
    this.calls.push({ method: 'inputsOf', args: [chatId, fileIds] })
    const have = (this.inputs.get(chatId) ?? []).filter(f => f.kind === 'input')
    const missing = fileIds.filter(id => !have.some(f => f.id === id))
    return missing.length === 0 ? { ok: true, files: fileIds.map(id => have.find(f => f.id === id)!) } : { missing }
  }
  async choose(chatId: string, turnId: string, results: readonly ChosenFile[], nowMs: number): Promise<{ results: ChatFile[]; drafts: string[] }> {
    this.calls.push({ method: 'choose', args: [chatId, turnId, results, nowMs] })
    const named = results.map(r => `${chatId} ${turnId} ${r.path} ${r.sha256}`)
    for (const [key, f] of this.pending) if (f.turnId === turnId) this.pending.set(key, { ...f, pick: named.indexOf(key) + 1 })
    return this.chosenOf(chatId, turnId)
  }
  async chosenOf(chatId: string, turnId: string): Promise<{ results: ChatFile[]; drafts: string[] }> {
    this.calls.push({ method: 'chosenOf', args: [chatId, turnId] })
    const picked = [...this.pending.values()].filter(f => f.chatId === chatId && f.turnId === turnId && f.pick !== undefined).sort((a, b) => a.pick! - b.pick!)
    return { results: picked.filter(f => f.pick !== 0), drafts: picked.filter(f => f.pick === 0).map(f => f.id) }
  }
  async holdsAny(chatId: string): Promise<boolean> {
    this.calls.push({ method: 'holdsAny', args: [chatId] })
    return (this.inputs.get(chatId) ?? []).length > 0 || [...this.pending.keys()].some(k => k.startsWith(`${chatId} `))
  }
}
