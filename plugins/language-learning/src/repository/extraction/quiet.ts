/** Quiet-period processing: once a language chat has had no turn for a while, the host extracts what is uncovered. */
interface QuietDeps {
  /** Read on every (re)start, so a settings change applies to waits started afterwards. */
  delayMs(): number;
  fire(chatId: string): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

interface QuietChat { chatId: string; updatedAt: string }

export class QuietTimers {
  private readonly timers = new Map<string, unknown>();
  private disposed = false;

  constructor(private readonly deps: QuietDeps) {}

  /** A turn ended: (re)start the chat's wait. */
  settled(chatId: string): void { this.wait(chatId, this.deps.delayMs()); }

  /** A quiet run that did not finish waits for another quiet period, unless a turn has
   * already started a new wait. */
  retry(chatId: string): void { if (!this.timers.has(chatId)) this.settled(chatId); }

  /** A turn began: the chat is not quiet. */
  started(chatId: string): void { this.clear(chatId); }

  /** App start: returns the chats quiet for longer than the delay (to run now) and waits for the others. */
  startup(chats: QuietChat[], now: number): string[] {
    const delay = this.deps.delayMs();
    const due: string[] = [];
    for (const chat of chats) {
      const quietFor = now - Date.parse(chat.updatedAt);
      if (!Number.isFinite(quietFor) || quietFor >= delay) due.push(chat.chatId);
      else this.wait(chat.chatId, delay - Math.max(0, quietFor));
    }
    return due;
  }

  dispose(): void {
    this.disposed = true;
    for (const chatId of [...this.timers.keys()]) this.clear(chatId);
  }

  private wait(chatId: string, ms: number): void {
    if (this.disposed) return;
    this.clear(chatId);
    this.timers.set(chatId, this.deps.setTimer(() => {
      this.timers.delete(chatId);
      if (!this.disposed) this.deps.fire(chatId);
    }, ms));
  }

  private clear(chatId: string): void {
    if (!this.timers.has(chatId)) return;
    this.deps.clearTimer(this.timers.get(chatId));
    this.timers.delete(chatId);
  }
}
