import type { PluginFrontendContext, PluginSurfaceTarget, PluginUi } from "learnharness-plugin-api";
import { Scope } from "./dom.ts";
import { registerCalculator } from "./calculator.ts";
import { mountGallery } from "./gallery.ts";
import { openSurfaceDemo, registerPanelDemos } from "./surfaces.ts";

export const REQUIRED_UI_METHODS = [
  "mountModelPicker", "mountThinkingPicker", "mountKnowledgePicker", "mountComposer",
  "mountDictation", "mountStandardComposer", "mountButton", "mountBadge", "mountSettingsRows",
  "mountToggle", "mountSelect", "mountSlider", "mountSegmentedControl", "mountCheckbox", "mountInput", "mountTextarea", "mountDisclosure",
  "mountOptionList", "mountAnsweredOptions", "mountConfidencePicker", "mountConfidenceReadout",
  "mountMarkdown", "mountTree", "mountWorkerResult", "openMenu", "openPopover", "openDialog", "openSurface", "openSidePanel",
] as const satisfies readonly (keyof PluginUi)[];

export function activate(ctx: PluginFrontendContext): () => void {
  const missing = REQUIRED_UI_METHODS.filter(method => typeof ctx.ui?.[method] !== "function");
  for (const method of ["registerView", "registerSidePanel", "registerAction", "placeAction", "registerTopBarItem"] as const) {
    if (typeof ctx[method] !== "function") missingCapabilities(method);
  }
  if (missing.length) missingCapabilities(missing.map(method => `ui.${method}`).join(", "));
  const scope = new Scope(ctx.signal);
  if (scope.signal.aborted) return scope.dispose;
  // Targets identify mounted page lifetimes. Retired pages must not be retained.
  const surfaces = new WeakMap<PluginSurfaceTarget, ReturnType<typeof openSurfaceDemo>>();
  const panels = registerPanelDemos(ctx);
  scope.own(ctx.registerView({ id: "gallery", name: "UI Showcase", mount: (root, signal) => mountGallery(root, ctx, signal, panels) }));
  scope.own(ctx.registerAction({ id: "open-gallery", name: "UI Showcase", run: () => ctx.app.openView("gallery") }));
  scope.own(ctx.placeAction({ id: "gallery-sidebar", actionId: "open-gallery", location: "sidebar" }));
  scope.own(ctx.registerAction({
    id: "open-surface", name: "UI Showcase surface",
    run(context) {
      if (context.placement !== "top-bar" || context.surface !== "session") {
        throw new Error("UI Showcase surface requires a native session top-bar context.");
      }
      if (scope.signal.aborted) return;
      const target = context.surfaceTarget, existing = surfaces.get(target);
      if (existing) {
        surfaces.delete(target);
        existing.dispose();
        return;
      }
      const handle = openSurfaceDemo(ctx.ui, target, scope.signal, () => {
        if (surfaces.get(target) === handle) surfaces.delete(target);
      });
      // The host owns disposal on target retirement and scope abort; no strong
      // activation-wide handle list is needed for these page-owned surfaces.
      surfaces.set(target, handle);
    },
  }));
  scope.own(ctx.placeAction({ id: "surface-topbar", actionId: "open-surface", location: "top-bar", sessions: ["teaching", "practice"] }));
  scope.own(ctx.registerAction({ id: "open-panel", name: "UI Showcase panel", run(context) {
    if (scope.signal.aborted) return;
    if (context.surface === "session") panels.reader.open(context.surfaceTarget);
    // Gallery and graph actions have no explicit target; capture their live view now.
    else panels.reader.open();
  } }));
  scope.own(ctx.placeAction({ id: "panel-topbar", actionId: "open-panel", location: "top-bar", sessions: ["teaching", "practice"], views: ["gallery"] }));
  scope.own(ctx.placeAction({ id: "panel-graph", actionId: "open-panel", location: "graph" }));
  scope.own(registerCalculator(ctx));
  return scope.dispose;
}

function missingCapabilities(names: string): never {
  throw new Error(`UI Showcase requires the current feature/plugin-architecture public UI API. Missing capabilities: ${names}. No fallback UI is provided.`);
}
