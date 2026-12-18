// The demo's check-backs (the product's check_back tool, server/do/brand-agent/check-back.ts): one waits per chat, and
// when due the chat opens again by itself. Kept with real timers, as the demo's other holds are, so a page clock or a
// test's fake timers move them.

export class CheckBacks {
  private due = new Map<string, ReturnType<typeof setTimeout>>()

  /** Sets the chat's check-back, in place of one already waiting there: `open` runs once, `afterMs` from now. */
  set(chatId: string, afterMs: number, open: () => void): void {
    this.drop(chatId)
    this.due.set(chatId, setTimeout(() => { this.due.delete(chatId); open() }, afterMs))
  }

  /** Cancels the chat's waiting check-back, if any. */
  drop(chatId: string): void {
    clearTimeout(this.due.get(chatId))
    this.due.delete(chatId)
  }

  /** Reset demo: none waits anywhere. */
  clear(): void {
    this.due.forEach(t => clearTimeout(t))
    this.due.clear()
  }
}
