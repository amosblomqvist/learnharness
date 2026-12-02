/** A malformed or refused input event (the honest 400 — the orphan-trap
 *  discipline). Lives in its own file so the pure input builders that
 *  input-events calls can throw it without an import cycle. */
export class ChatInputError extends Error {}
