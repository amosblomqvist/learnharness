export interface NoteSnapshot {
  text: string;
  /** Content identity, not persisted metadata. null denotes a missing note. */
  revision: string | null;
}

export type SaveResult = { status: "saved"; revision: NoteSnapshot["revision"] } | { status: "conflict" };

export interface NoteStorage {
  read(sessionId: string): Promise<NoteSnapshot>;
  save(sessionId: string, text: string, expected: NoteSnapshot["revision"]): Promise<SaveResult>;
}
