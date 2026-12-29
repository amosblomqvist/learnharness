/** Create an element with a class and optional text. */
export function element<K extends keyof HTMLElementTagNameMap>(document: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A page id from the problem id, safe in a selector. */
export const idOf = (prefix: string, problemId: string) => `${prefix}-${problemId.replace(/[^A-Za-z0-9_-]/g, "_")}`;

let nextDomId = 0;
/** Unique for each mounted control, including on plain HTTP where randomUUID is unavailable. */
export const newDomId = (prefix: string) => `${prefix}-${++nextDomId}`;
