/** A tucked text-only control, matching the native quiz's Why button.
 *  `hideLabel` overrides the opened-state button text; when omitted the English
 *  mechanical composition "Hide " + label.toLowerCase() is preserved byte-for-byte
 *  (fixture safety). Production callers always pass the catalog-resolved value. */
export function mountDisclosure(container: HTMLElement, kind: "test-output" | "model-solution", label: string, signal: AbortSignal, render: (body: HTMLElement) => void | (() => void), hideLabel?: string): () => void {
  const document = container.ownerDocument;
  const root = document.createElement("div");
  root.className = `lh-coding-disclosure lh-coding-${kind}`;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.setAttribute("aria-expanded", "false");
  const body = document.createElement("div");
  body.className = "lh-coding-disclosure__body";
  // Keep the UUID v4 shape on plain HTTP, where randomUUID is unavailable.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  body.id = `lh-coding-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  button.setAttribute("aria-controls", body.id);
  root.append(button);
  container.append(root);
  let open = false, disposed = false;
  let contentCleanup: void | (() => void);
  const close = () => {
    open = false;
    button.textContent = label;
    button.setAttribute("aria-expanded", "false");
    const cleanup = contentCleanup;
    contentCleanup = undefined;
    try { cleanup?.(); }
    finally { body.replaceChildren(); body.remove(); }
  };
  const toggle = () => {
    if (disposed || signal.aborted) return;
    if (open) { close(); return; }
    open = true;
    button.textContent = hideLabel ?? `Hide ${label.toLowerCase()}`;
    button.setAttribute("aria-expanded", "true");
    root.append(body);
    try {
      const cleanup = render(body);
      // A widget can synchronously abort its owning mount while rendering.
      if (disposed || !open) cleanup?.();
      else contentCleanup = cleanup;
    } catch (error) { close(); throw error; }
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    button.removeEventListener("click", toggle);
    try { close(); }
    finally { root.remove(); }
  };
  button.addEventListener("click", toggle);
  if (signal.aborted) dispose();
  else signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
