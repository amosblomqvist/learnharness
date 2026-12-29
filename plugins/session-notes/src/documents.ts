import { t, type Locale } from "./i18n.ts";
import type { NoteSnapshot, NoteStorage } from "./storage.ts";

export const AUTOSAVE_MS = 500;
export const CONFLICT_MESSAGE = t("en", "error.conflict");
export function conflictMessage(locale: Locale = "en"): string { return t(locale, "error.conflict"); }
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
  readonly reloading: boolean;
  readonly reset: number;
  readonly error: { readonly kind: "read" | "save" | "conflict"; readonly message: string; readonly loadError?: string } | null;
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
  private reloading = false;
  private reset = 0;

  constructor(private readonly id: string, private readonly storage: NoteStorage, private readonly idle: () => void,
    private readonly schedule: Schedule, private readonly signal: AbortSignal, private readonly changed: () => void,
    private readonly getLocale: () => Locale = () => "en") {}

  get dirty() { return this.version !== this.saved; }

  private state(): DocumentState {
    return { text: this.text, dirty: this.dirty, saving: this.writing !== null, reloading: this.reloading, reset: this.reset, error: this.error };
  }

  private publish(): void {
    if (this.signal.aborted) return;
    this.changed();
    const state = this.state();
    for (const listener of this.listeners) listener(state);
  }

  private maybeIdle(): void {
    if (!this.listeners.size && !this.loading && !this.writing && !this.reloading && !this.cancelTimer && !this.dirty) this.idle();
  }

  observe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state());
    if (!this.error) void this.load().catch(() => {});
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (this.dirty && this.error?.kind !== "conflict") void this.flush().catch(() => {});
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
    this.cancelTimer = this.error?.kind === "conflict" ? null : this.schedule(() => { void this.flush().catch(() => {}); }, AUTOSAVE_MS);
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
    if (this.error?.kind === "conflict") { this.publish(); return Promise.reject(new Error(this.error.message)); }
    const target = this.version;
    if (target !== this.saved) this.requested = { version: target, text: this.text };
    const wait = (job: Promise<void>) => job.catch(error => { if (this.saved < target || target === 0) throw error; });
    if (this.writing) { this.publish(); return wait(this.writing); }
    const write = async () => {
      try {
        if (this.text === null) await this.load();
        while (this.requested) {
          this.signal.throwIfAborted();
          const captured = this.requested;
          const text = captured.text!; // A successful load materializes any queued append first.
          let result;
          try { result = await this.storage.save(this.id, text, this.revision); }
          catch (error) { this.error = { kind: "save", message: message(error) }; throw error; }
          if (result.status === "conflict") {
            const text = conflictMessage(this.getLocale());
            this.error = { kind: "conflict", message: text };
            throw new Error(text);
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
    let start!: () => void;
    const job = new Promise<void>((resolve, reject) => { start = () => { void write().then(resolve, reject); }; });
    this.writing = job;
    this.publish();
    // Start the SDK call in this turn for an already loaded note. In a page
    // dismissal callback even initial dispatch is best-effort, not a drain.
    start();
    return wait(job);
  }

  async loadSaved(draft: string): Promise<void> {
    if (this.error?.kind !== "conflict" || this.reloading || this.writing || this.text !== draft) return;
    const version = this.version;
    this.reloading = true;
    this.publish();
    try {
      const snapshot = await this.storage.read(this.id);
      this.signal.throwIfAborted();
      if (this.version !== version) return; // A later edit/append was not confirmed for replacement.
      this.text = snapshot.text;
      this.revision = snapshot.revision;
      this.saved = version;
      this.requested = null;
      this.error = null;
      this.reset++;
    } catch (error) {
      const detail = message(error);
      const locale = this.getLocale();
      const conflict = conflictMessage(locale);
      this.error = { kind: "conflict", message: t(locale, "error.conflictLoadFailed", { conflict, detail }), loadError: detail };
    } finally {
      this.reloading = false;
      this.publish();
      this.maybeIdle();
    }
  }

  stop(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.listeners.clear();
  }
}

export function createDocuments(storage: NoteStorage, signal: AbortSignal, schedule = scheduleTimeout, dirtyChanged?: (dirty: boolean) => void,
  getLocale: () => Locale = () => "en") {
  const documents = new Map<string, NoteDocument>();
  let dirty = false;
  function changed() {
    const next = Array.from(documents.values()).some(document => document.dirty);
    if (dirty !== next) { dirty = next; dirtyChanged?.(dirty); }
  }
  signal.addEventListener("abort", () => {
    for (const document of documents.values()) document.stop();
    documents.clear();
  }, { once: true });
  function open(id: string) {
    signal.throwIfAborted();
    const existing = documents.get(id);
    if (existing) return existing;
    const document = new NoteDocument(id, storage, () => { if (documents.get(id) === document) documents.delete(id); }, schedule, signal, changed, getLocale);
    documents.set(id, document);
    return document;
  }
  return Object.assign(open, {
    flushPending() {
      if (signal.aborted) return;
      for (const document of documents.values()) if (document.dirty) void document.flush().catch(() => {});
    },
  });
}
