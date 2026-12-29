import type { parseHTML } from "linkedom";

// Model the capture phases (Linkedom has no capture) and let React and the
// application handle their real bubble listeners. The only simulated default
// action here is Enter/Space clicking a button (no browser is being used).
export function keyDom(dom: ReturnType<typeof parseHTML>) {
  const win = dom.window as Window & typeof globalThis;
  const doc = win.document;
  const restore: (() => void)[] = [];
  const capture = new Map<EventTarget, Map<string, Set<EventListener>>>();
  for (const owner of [win, doc]) {
    const add = owner.addEventListener, remove = owner.removeEventListener;
    const handlers = new Map<string, Set<EventListener>>(); capture.set(owner, handlers);
    const handles = (type: string, opts: unknown) => ["keydown", "keyup", "focusin", "focusout"].includes(type) && (opts === true || !!(opts as AddEventListenerOptions | undefined)?.capture);
    owner.addEventListener = ((type: string, fn: EventListener, opts?: boolean | AddEventListenerOptions) => {
      if (!handles(type, opts)) return add.call(owner, type, fn, opts);
      if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type)!.add(fn);
    }) as typeof owner.addEventListener;
    owner.removeEventListener = ((type: string, fn: EventListener, opts?: boolean | AddEventListenerOptions) => {
      if (!handles(type, opts)) return remove.call(owner, type, fn, opts);
      handlers.get(type)?.delete(fn);
    }) as typeof owner.removeEventListener;
    restore.push(() => { owner.addEventListener = add; owner.removeEventListener = remove; });
  }
  function fire(target: EventTarget, type: string, extra?: object) {
    const path: EventTarget[] = [];
    for (let node: Node | null = target as Node; node; node = node.parentNode) path.push(node);
    if (!path.includes(win)) path.push(win);
    const event = Object.assign(new win.Event(type, { bubbles: true, cancelable: true }), extra);
    Object.defineProperties(event, { composedPath: { value: () => path }, target: { get: () => target, set() {} } });
    for (const owner of [win, doc]) for (const fn of capture.get(owner)?.get(type) ?? []) {
      fn.call(owner, event); if (event.cancelBubble) return event;
    }
    target.dispatchEvent(event);
    return event;
  }
  const proto = win.HTMLElement.prototype;
  const focus = proto.focus;
  proto.focus = function () {
    if (doc.activeElement === this) return;
    const before = doc.activeElement;
    if (before) fire(before, "focusout");
    focus.call(this);
    fire(this, "focusin");
  };
  restore.push(() => { proto.focus = focus; });
  return { restore() { restore.reverse().forEach(fn => fn()); }, fire,
    press(target: HTMLElement, key: string, extra?: object) {
      const ev = fire(target, "keydown", { key, ...extra });
      if (key === "Enter" && !ev.defaultPrevented && target.matches("button:not([disabled])") && !(extra as Record<string, unknown> | undefined)?.ctrlKey) fire(target, "click");
      const release = fire(doc.activeElement ?? doc.body, "keyup", { key, ...extra });
      if (key === " " && !ev.defaultPrevented && !release.defaultPrevented && doc.activeElement === target && target.matches("button:not([disabled])")) fire(target, "click");
      return ev;
    },
  };
}
