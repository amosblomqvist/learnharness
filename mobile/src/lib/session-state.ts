import type { SessionSummary, ChatKind } from "./contracts";
export function filterSessions(
  sessions: SessionSummary[],
  filter: ChatKind | "all",
  query: string,
) {
  const needle = query.trim().toLocaleLowerCase();
  return sessions
    .filter(
      (session) =>
        (filter === "all" || session.kind === filter) &&
        (!needle || session.title.toLocaleLowerCase().includes(needle)),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
export function toggleValue(
  values: string[],
  value: string,
  multi: boolean,
): string[] {
  return values.includes(value)
    ? values.filter((v) => v !== value)
    : multi
      ? [...values, value]
      : [value];
}
/** Only clear the exact version sent; text added during a request remains. */
export function draftAfterSend(current: string, sent: string): string {
  return current === sent ? "" : current;
}
export function appendDictation(prefix: string, transcript: string): string {
  return [prefix.trimEnd(), transcript.trim()].filter(Boolean).join(" ");
}
