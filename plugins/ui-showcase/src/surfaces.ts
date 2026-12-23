import type { PluginUi, PluginSurfaceTarget, PluginSurfaceProps, PluginSidePanelProps, PluginWidgetHandle, PluginConfidenceValue, PluginFrontendContext, PluginSidePanelRegistration } from "learnharness-plugin-api";
import { Scope, button, element, example, family, note, readout, row } from "./dom.ts";

/** Shared ordinary overlays, always using the real host stack and keyboard policy. */
export function mountOverlayExamples(ui: PluginUi, body: HTMLElement, life: Scope, kind: "menus" | "dialogs"): void {
  let selection: string | null = null;
  let lastCallback = "none";
  let opens = 0;
  const show = readout(body, kind);
  const render = () => show({ selection, opens, lastCallback });
  if (kind === "menus") {
    note(body, "Enabled and disabled items, local selection, and preferred opening sides. The host owns positioning, dismissal, Escape and focus return.");
    const actions = row(body);
    for (const preferredSide of ["down", "up"] as const) {
      const anchor = example(actions, `menu-${preferredSide}`);
      life.widget(ui.mountButton(anchor, { label: `Open menu (${preferredSide})`, variant: "outline", onClick() {
        if (life.signal.aborted) return;
        opens++; lastCallback = `openMenu (${preferredSide})`; render();
        life.widget(ui.openMenu(anchor.querySelector("button") ?? anchor, {
          label: `Showcase menu (${preferredSide})`, preferredSide,
          items: [
            { key: "first", label: "Select first example", onSelect() { selection = "first"; lastCallback = "first.onSelect"; render(); } },
            { key: "disabled", label: "Disabled example", disabled: true, onSelect() { throw new Error("Disabled menu item must not run"); } },
            { key: "second", label: "Select second example", onSelect() { selection = "second"; lastCallback = "second.onSelect"; render(); } },
          ],
          onClose() { if (!life.signal.aborted) { lastCallback = "menu.onClose"; render(); } },
        }, { signal: life.signal }));
      } }, { signal: life.signal }));
    }
  } else {
    note(body, "Ordinary, long-scroll and nested host dialogs. Covered parents retain their local text and scroll. No plugin keyboard handlers or focus overrides are installed.");
    const actions = row(body);
    for (const mode of ["ordinary", "long", "nested"] as const) {
      button(ui, actions, life, `dialog-${mode}`, { label: mode === "long" ? "Open long-scroll dialog" : `Open ${mode} dialog`, variant: "outline", onClick() {
        opens++; lastCallback = `openDialog (${mode})`; render();
        openDialog(ui, life, mode, () => { if (!life.signal.aborted) { lastCallback = `${mode}.onClose`; render(); } });
      } });
    }
  }
  render();
}

function openDialog(ui: PluginUi, owner: Scope, mode: "ordinary" | "long" | "nested", onClose: () => void): void {
  owner.widget(ui.openDialog({
    title: mode === "long" ? "Long-scroll example" : mode === "nested" ? "Parent dialog example" : "Ordinary dialog example",
    content(container, signal) {
      const life = new Scope(signal);
      if (signal.aborted) return life.dispose;
      const root = element("div", undefined, "ui-showcase ui-showcase-overlay");
      root.dataset.showcase = `dialog-${mode}`;
      container.append(root); life.own(() => root.remove());
      note(root, "This is plugin-owned content inside the real host dialog. Use its X or Escape to close it.");
      retainedField(ui, root, life, `dialog-${mode}`);
      if (mode === "ordinary") {
        let checked = false;
        const show = readout(root, "dialog-standalone-control");
        const control = life.widget(ui.mountToggle(example(root, "dialog-toggle", "Standalone dialog switch"), {
          label: "Standalone dialog switch", checked, onChange(value) { checked = value; control.update({ checked }); show({ checked }); },
        }, { signal: life.signal }));
        show({ checked });
        knowledgeExample(ui, root, life, "dialog-ordinary-knowledge");
      }
      if (mode === "long") {
        for (let index = 1; index <= 32; index++) {
          note(root, `Paragraph ${index}. This static content makes the dialog scroll naturally. Scroll position belongs to this mounted dialog and remains intact while a child is open.`);
        }
      }
      if (mode !== "ordinary") {
        button(ui, root, life, `dialog-${mode}-child`, { label: "Open child dialog", onClick() { openDialog(ui, life, "ordinary", () => {}); } });
      }
      return life.dispose;
    },
    onClose,
  }, { signal: owner.signal }));
}

function retainedField(ui: PluginUi, root: HTMLElement, life: Scope, id: string,
  description = "Edit this before opening a child. Closing the child does not remount this field."): void {
  let value = "Retained local text";
  let lastCallback = "none";
  const show = readout(root, id);
  const schema = () => ({ rows: [{ key: "retained", type: "text" as const, label: "Retained text", description, value,
    onChange(next: string) { if (!life.signal.aborted) { value = next; lastCallback = "retained.onChange"; field.update(schema()); render(); } },
  }] });
  const field = life.widget(ui.mountSettingsRows(example(root, `${id}-retained-field`), schema(), { signal: life.signal }));
  function render() { show({ value, lastCallback }); }
  render();
}

function knowledgeExample(ui: PluginUi, root: HTMLElement, life: Scope, id: string): void {
  note(root, "Selection stays local to this demo. The host picker also offers source-management actions; those affect your real sources.");
  let value: readonly string[] = [];
  const show = readout(root, id);
  const picker = life.widget(ui.mountKnowledgePicker(example(root, `${id}-picker`, "Knowledge selection"), {
    value, onChange(next) {
      if (life.signal.aborted) return;
      value = [...next]; picker.update({ value }); show({ value });
    },
  }, { signal: life.signal }));
  show({ value });
}

function panelControls(ui: PluginUi, root: HTMLElement, life: Scope): void {
  note(root, "These standalone widgets keep Space and arrow keys local. Tab stays within the active companion's same-document controls. Ctrl+Tab switches companion tabs when delivered to the app; in a browser, click a tab or use Left/Right/Home/End on the focused tab instead. All choices are local examples.");
  const options = { signal: life.signal };
  let checked = false, selected: readonly string[] = ["a"], confidence: PluginConfidenceValue = 50;
  const show = readout(root, "panel-controls");
  const toggle = life.widget(ui.mountToggle(example(root, "panel-toggle"), { label: "Reader switch", checked, onChange(value) { checked = value; render(); } }, options));
  const choices = life.widget(ui.mountOptionList(example(root, "panel-options", "Reader choices"), {
    label: "Reader choices", mode: "single", options: [{ key: "a", letter: "A", label: "First" }, { key: "b", letter: "B", label: "Second" }], selected,
    onChange(value) { selected = value; render(); },
  }, options));
  const picker = life.widget(ui.mountConfidencePicker(example(root, "panel-confidence"), { label: "Reader confidence", value: confidence, onChange(value) { confidence = value; render(); } }, options));
  button(ui, root, life, "panel-focus", { label: "Focus reader choices", variant: "outline", onClick() { choices.focus(); } });
  function render() { toggle.update({ checked }); choices.update({ selected }); picker.update({ value: confidence }); show({ checked, selected, confidence }); }
  render();
}

export type ShowcasePanels = Record<"reader" | "notes", Pick<PluginSidePanelRegistration, "open">>;

/** Register stable identities during activation; the host owns their lifetime.
 * Do not explicitly unregister on page departure: that would forget openings. */
export function registerPanelDemos(ctx: PluginFrontendContext): ShowcasePanels {
  const ui = ctx.ui;
  const register = (id: keyof ShowcasePanels, title: string) => ctx.registerSidePanel({
    id, title,
    mount(container, { signal }) { return mountPanelDemo(ui, container, signal, title, false); },
  });
  return { reader: register("reader", "Showcase reader"), notes: register("notes", "Showcase notes") };
}

/** One ad hoc example for content that should disappear when this page is left. */
export function openTemporaryPanelDemo(ui: PluginUi, signal: AbortSignal): PluginWidgetHandle<PluginSidePanelProps> {
  const title = "Showcase temporary panel";
  return ui.openSidePanel({
    title,
    content(container, mountSignal) { return mountPanelDemo(ui, container, mountSignal, title, true); },
  }, { signal });
}

function mountPanelDemo(ui: PluginUi, container: HTMLElement, signal: AbortSignal, title: string, temporary: boolean): () => void {
  const life = new Scope(signal);
  if (life.signal.aborted) return life.dispose;
  const root = element("div", undefined, "ui-showcase ui-showcase-overlay");
  root.dataset.showcase = "right-panel";
  container.append(root); life.own(() => root.remove());
  root.append(element("h2", title));
  note(root, temporary
    ? "This temporary tab and its draft disappear when you leave the page."
    : "This tab can reopen when you return, but its draft is not saved. Close the tab with X to forget it.");
  retainedField(ui, root, life, "panel-draft", "Resize, hide the pane or switch tabs without losing this draft during the visit.");
  family(ui, root, life, "panel-controls", "Panel controls", (body, scope) => panelControls(ui, body, scope));
  family(ui, root, life, "menus", "Panel menus", (body, scope) => mountOverlayExamples(ui, body, scope, "menus"));
  knowledgeExample(ui, root, life, "panel-knowledge");
  return life.dispose;
}

/** The target is passed through unchanged from the native action context. */
export function openSurfaceDemo(ui: PluginUi, target: PluginSurfaceTarget, signal: AbortSignal, onClose?: () => void): PluginWidgetHandle<PluginSurfaceProps> {
  return openDemo(ui, signal, target, onClose);
}

/** Direct opening captures the current page body through the public host API. */
export function openPageSurfaceDemo(ui: PluginUi, signal: AbortSignal, onClose: () => void): PluginWidgetHandle<PluginSurfaceProps> {
  return openDemo(ui, signal, undefined, onClose);
}

function openDemo(ui: PluginUi, signal: AbortSignal, target?: PluginSurfaceTarget, onClose?: () => void): PluginWidgetHandle<PluginSurfaceProps> {
  const open = (surface: PluginSurfaceProps, lifetime: AbortSignal) => target === undefined
    ? ui.openSurface(surface, { signal: lifetime })
    : ui.openSurface(target, surface, { signal: lifetime });
  let handle: PluginWidgetHandle<PluginSurfaceProps> | undefined;
  handle = open({
    title: "UI Showcase surface",
    content(container, contentSignal) {
      const scope = new Scope(contentSignal);
      if (contentSignal.aborted) return scope.dispose;
      const root = element("div", undefined, "ui-showcase ui-showcase-surface");
      root.dataset.showcase = "surface";
      container.append(root); scope.own(() => root.remove());
      family(ui, root, scope, "surfaces", "Surface examples", (body, life) => {
        note(body, "This real nonmodal host surface covers the page body, leaving its top bar or floating sidebar control outside. The sidebar and global dialogs remain available. Visible headings belong to this plugin; the host supplies only a floating X and an accessible name. Local text is retained while a nested surface covers it. Reset clears this demo's local examples and restores the dimmed background.");
        retainedField(ui, body, life, "surface-parent");
        knowledgeExample(ui, body, life, "surface-knowledge");
        let opened = 0; let closed = 0; let lastCallback = "none";
        let background: NonNullable<PluginSurfaceProps["background"]> = "dimmed";
        handle?.update({ background });
        const show = readout(body, "surfaces");
        const render = () => show({ background, nestedOpened: opened, nestedClosed: closed, lastCallback });
        const backgrounds = row(body);
        for (const preset of ["dimmed", "opaque"] as const) {
          button(ui, backgrounds, life, `surface-background-${preset}`, { label: `${preset === "dimmed" ? "Dimmed" : "Opaque"} background`, variant: "outline", onClick() {
            if (life.signal.aborted) return;
            background = preset; handle?.update({ background }); lastCallback = `surface.update (${preset})`; render();
          } });
        }
        button(ui, body, life, "surface-nested", { label: "Open nested surface", onClick() {
          if (life.signal.aborted) return;
          opened++; lastCallback = target === undefined ? "openSurface (current page body)" : "openSurface (same opaque native target)"; render();
          life.widget(open({
            title: "Nested UI Showcase surface",
            content(childContainer, childSignal) {
              const child = new Scope(childSignal);
              if (childSignal.aborted) return child.dispose;
              const content = element("div", undefined, "ui-showcase ui-showcase-surface");
              content.dataset.showcase = "surface-nested";
              childContainer.append(content); child.own(() => content.remove());
              note(content, "The parent remains mounted underneath. Close this surface with its host X or Escape, then check the parent's retained text. Menus and dialogs below open above this surface.");
              retainedField(ui, content, child, "surface-child");
              family(ui, content, child, "menus", "Menus above surface", (area, lifetime) => mountOverlayExamples(ui, area, lifetime, "menus"));
              family(ui, content, child, "dialogs", "Dialogs above surface", (area, lifetime) => mountOverlayExamples(ui, area, lifetime, "dialogs"));
              return child.dispose;
            },
            onClose() { if (!life.signal.aborted) { closed++; lastCallback = "nested surface.onClose"; render(); } },
          }, life.signal));
        } });
        family(ui, body, life, "menus", "Menus above surface", (area, lifetime) => mountOverlayExamples(ui, area, lifetime, "menus"));
        family(ui, body, life, "dialogs", "Dialogs above surface", (area, lifetime) => mountOverlayExamples(ui, area, lifetime, "dialogs"));
        render();
      });
      return scope.dispose;
    },
    onClose,
  }, signal);
  return handle;
}
