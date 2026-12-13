import type { NoteSnapshot, NoteStorage } from "./storage.ts";

export const AUTOSAVE_MS = 500;
export const CONFLICT_MESSAGE = "This note changed outside this editor. Your text is still here, but it was not saved.";
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

type Schedule = (run: () => void, delay: number) => () => void;
const scheduleTimeout: Schedule = (run, delay) => {
  const timer = setTimeout(run, delay);
  return () => clearTimeout(timer);
};

export interface DocumentState {
  readonly text: string | null;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly error: { readonly kind: "read" | "save" | "conflict"; readonly message: string } | null;
}

type Listener = (state: DocumentState) => void;

/** Add the exact projection, supplying only the missing paragraph break. */
export function appendParagraph(note: string, selection: string): string {
  if (!note) return selection;
  if (/(?:\r\n|\n|\r(?!\n))[\t ]*(?:\r\n|\n|\r)$/.test(note)) return note + selection;
  const ending = /(\r\n|\n|\r)[\t ]*$/.exec(note)?.[1];
  return note + (ending ?? "\n\n") + selection;
}

/** One ordered document per exact session in this activation. A panel is just
 * a subscriber; its departure cannot cancel an accepted save or append. */
export class NoteDocument {
  private text: string | null = null;
  private revision: NoteSnapshot["revision"] = null;
  private version = 0;
  private saved = 0;
  private requested: { version: number; text: string | null } | null = null;
  private additions: string[] = [];
  private listeners = new Set<Listener>();
  private loading: Promise<void> | null = null;
  private writing: Promise<void> | null = null;
  private cancelTimer: (() => void) | null = null;
  private error: DocumentState["error"] = null;

  constructor(private readonly id: string, private readonly storage: NoteStorage, private readonly idle: () => void,
    private readonly schedule: Schedule, private readonly signal: AbortSignal) {}

  private state(): DocumentState {
    return { text: this.text, dirty: this.version !== this.saved, saving: this.writing !== null, error: this.error };
  }

  private publish(): void {
    if (!this.signal.aborted) for (const listener of this.listeners) listener(this.state());
  }

  private maybeIdle(): void {
    if (!this.listeners.size && !this.loading && !this.writing && !this.cancelTimer && this.version === this.saved) this.idle();
  }

  observe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state());
    if (!this.error) void this.load().catch(() => {});
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (this.version !== this.saved) void this.flush().catch(() => {});
      this.maybeIdle();
    };
  }

  private load(): Promise<void> {
    if (this.text !== null) return Promise.resolve();
    if (this.loading) return this.loading;
    const read = async () => {
      try {
        this.signal.throwIfAborted();
        const snapshot = await this.storage.read(this.id);
        this.signal.throwIfAborted();
        this.revision = snapshot.revision;
        this.text = this.additions.reduce(appendParagraph, snapshot.text);
        this.additions = [];
        if (this.requested?.text === null) this.requested.text = this.text;
        this.error = null;
      } catch (error) {
        this.error = { kind: "read", message: message(error) };
        throw error;
      } finally {
        this.loading = null;
        this.publish();
        this.maybeIdle();
      }
    };
    return this.loading = Promise.resolve().then(read);
  }

  edit(text: string): void {
    if (this.signal.aborted || this.text === null || this.text === text) return;
    this.text = text;
    this.version++;
    this.cancelTimer?.();
    this.cancelTimer = this.schedule(() => { void this.flush().catch(() => {}); }, AUTOSAVE_MS);
    this.publish();
  }

  append(selection: string): Promise<void> {
    this.signal.throwIfAborted();
    if (selection.trim() === "") { this.maybeIdle(); return Promise.resolve(); }
    if (this.text === null) this.additions.push(selection);
    else this.text = appendParagraph(this.text, selection);
    this.version++;
    return this.flush();
  }

  flush(): Promise<void> {
    this.cancelTimer?.();
    this.cancelTimer = null;
    const target = this.version;
    if (target !== this.saved) this.requested = { version: target, text: this.text };
    const wait = (job: Promise<void>) => job.catch(error => { if (this.saved < target || target === 0) throw error; });
    if (this.writing) { this.publish(); return wait(this.writing); }
    const write = async () => {
      try {
        await this.load();
        while (this.requested) {
          this.signal.throwIfAborted();
          const captured = this.requested;
          const text = captured.text!; // A successful load materializes any queued append first.
          let result;
          try { result = await this.storage.save(this.id, text, this.revision); }
          catch (error) { this.error = { kind: "save", message: message(error) }; throw error; }
          if (result.status === "conflict") {
            this.error = { kind: "conflict", message: CONFLICT_MESSAGE };
            throw new Error(CONFLICT_MESSAGE);
          }
          this.revision = result.revision;
          this.saved = captured.version;
          if (this.requested === captured || this.requested?.version === this.saved) this.requested = null;
          this.error = null;
        }
      } finally {
        this.writing = null;
        this.publish();
        this.maybeIdle();
      }
    };
    this.writing = Promise.resolve().then(write);
    this.publish();
    return wait(this.writing);
  }

  stop(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.listeners.clear();
  }
}

export function createDocuments(storage: NoteStorage, signal: AbortSignal, schedule = scheduleTimeout) {
  const documents = new Map<string, NoteDocument>();
  signal.addEventListener("abort", () => {
    for (const document of documents.values()) document.stop();
    documents.clear();
  }, { once: true });
  return (id: string) => {
    signal.throwIfAborted();
    const existing = documents.get(id);
    if (existing) return existing;
    const document = new NoteDocument(id, storage, () => { if (documents.get(id) === document) documents.delete(id); }, schedule, signal);
    documents.set(id, document);
    return document;
  };
}
