import { flush } from "../repository/words-dom.ts";

/** The host's popover for a test page, and a reader that drives voice rows through it. */
export function popovers(document: Document) {
  let shown: HTMLElement | undefined;
  const openPopover = (_anchor: HTMLElement, props: { content(container: HTMLElement): void }) => {
    const node = document.createElement("div");
    document.body.append(node);
    shown = node;
    props.content(node);
    return { update() {}, dispose: () => { node.remove(); if (shown === node) shown = undefined; } };
  };
  const click = (node: Element) => node.dispatchEvent(new document.defaultView!.Event("click", { bubbles: true }));
  const read = (node: HTMLElement) => {
    const trigger = node.querySelector<HTMLButtonElement>(".lh-voice-trigger")!;
    const open = () => {
      click(trigger);
      return [...(shown?.querySelectorAll<HTMLElement>(".lh-voice-option") ?? [])];
    };
    const close = () => { shown?.remove(); shown = undefined; };
    return {
      node, trigger,
      label: node.querySelector(".lh-row__label")!.textContent,
      value: node.dataset.value,
      description: node.querySelector<HTMLElement>(".lh-row__hint")!.textContent || undefined,
      disabled: trigger.disabled,
      /** Each option's value and its lines. */
      options() {
        const found = open().map(item => [item.dataset.value, ...[...item.querySelectorAll(".lh-voice__name, .lh-voice__traits")].map(line => line.textContent)]);
        close();
        return found;
      },
      async onChange(value: string) {
        click(open().find(item => item.dataset.value === value)!);
        await flush();
      },
    };
  };
  return { openPopover, read, shown: () => shown };
}
