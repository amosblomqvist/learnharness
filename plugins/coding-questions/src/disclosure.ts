export interface DisclosureOptions {
  hideLabel?: string;
  getLabels?: () => { show: string; hide: string };
  subscribeLocale?: (listener: () => void) => () => void;
}

/** A tucked text-only control, matching the native quiz's Why button. */
export function mountDisclosure(
  container: HTMLElement,
  kind: "test-output" | "model-solution",
  label: string,
  signal: AbortSignal,
  render: (body: HTMLElement) => void | (() => void),
  options?: DisclosureOptions,
): () => void {
  const document = container.ownerDocument;
  const root = document.createElement("div");
  root.className = `lh-coding-disclosure lh-coding-${kind}`;
  const button = document.createElement("button");
  button.type = "button";
  const currentLabels = () =>
    options?.getLabels?.() ?? { show: label, hide: options?.hideLabel ?? `Hide ${label.toLowerCase()}` };
  button.textContent = currentLabels().show;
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
  const syncLabel = () => {
    const labels = currentLabels();
    button.textContent = open ? labels.hide : labels.show;
  };
  const close = () => {
    open = false;
    syncLabel();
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
    syncLabel();
    button.setAttribute("aria-expanded", "true");
    root.append(body);
    try {
      const cleanup = render(body);
      // A widget can synchronously abort its owning mount while rendering.
      if (disposed || !open) cleanup?.();
      else contentCleanup = cleanup;
    } catch (error) { close(); throw error; }
  };
  const unsubscribeLocale = options?.subscribeLocale?.(() => {
    if (!disposed && !signal.aborted) syncLabel();
  }) ?? (() => {});
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unsubscribeLocale();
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
