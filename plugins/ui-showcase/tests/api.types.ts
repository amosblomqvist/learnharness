/** Compile-only public SDK contract checks; included by strict typecheck.
 * No host implementation imports and no runtime test or provider calls. */
import type {
  PluginBackendContext, PluginBadgeProps, PluginButtonColors, PluginButtonColorState, PluginButtonProps, PluginFrontendContext, PluginKnowledgePickerProps, PluginSettingsRow,
  PluginPdfInfo, PluginPdfRenderOptions, PluginPdfRenderResult,
  PluginPopoverProps, PluginStandardComposerProps, PluginSurfaceProps, PluginSurfaceTarget, PluginTopBarItem, PluginTopBarMountContext, PluginTreeProps, PluginUi, PluginWidgetHandle, PluginWidgetOptions,
  PluginFocusableWidgetHandle, PluginOptionListProps, PluginAnsweredOptionsProps, PluginConfidencePickerProps, PluginConfidenceReadoutProps, PluginInputProps,
} from "learnharness-plugin-api";
import type { mountGallery } from "../src/gallery.ts";
import type { REQUIRED_UI_METHODS } from "../src/main.ts";
import type { ShowcasePanels } from "../src/surfaces.ts";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;

export type GalleryMountContract = Assert<Equal<typeof mountGallery,
  (root: HTMLElement, context: Pick<PluginFrontendContext, "ui">, signal: AbortSignal, panels: ShowcasePanels) => () => void>>;
// The showcase still targets hosts without these newer UI methods.
export type EveryShowcaseWidgetIsRequired = Assert<Equal<Exclude<keyof PluginUi, typeof REQUIRED_UI_METHODS[number]>, "highlightCode" | "registerEditorTabHandler" | "openFloatingWindow">>;
export type EditorTabIsOptionalForShowcase = Assert<Equal<PluginUi["registerEditorTabHandler"],
  (editor: HTMLElement, handle: (event: KeyboardEvent) => boolean, options: PluginWidgetOptions) => { dispose(): void }>>;
export type NativeTargetIsOpaque = Assert<Equal<{} extends PluginSurfaceTarget ? true : false, false>>;
export type PopoverHasOnlyApprovedProps = Assert<Equal<keyof PluginPopoverProps, "title" | "content" | "preferredSide" | "align" | "onClose">>;
export type PopoverIsAnchoredAndControlled = Assert<Equal<PluginUi["openPopover"],
  (anchor: HTMLElement, props: PluginPopoverProps, options: PluginWidgetOptions) => PluginWidgetHandle<PluginPopoverProps>>>;
export type TopBarItemRegistration = Assert<Equal<PluginFrontendContext["registerTopBarItem"], (item: PluginTopBarItem) => () => void>>;
export type TopBarMountLifetime = Assert<Equal<Pick<PluginTopBarMountContext, "signal" | "surfaceTarget">,
  { readonly signal: AbortSignal; readonly surfaceTarget: PluginSurfaceTarget }>>;
export type SurfaceSupportsBothPublicOverloads = Assert<PluginUi["openSurface"] extends {
  (surface: PluginSurfaceProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginSurfaceProps>;
  (target: PluginSurfaceTarget, surface: PluginSurfaceProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginSurfaceProps>;
} ? true : false>;
export type SurfaceBackgroundHasOnlyApprovedPresets = Assert<Equal<PluginSurfaceProps["background"], "dimmed" | "opaque" | undefined>>;
export type BackgroundIsAnOptionalProperty = Assert<Equal<{} extends Pick<PluginSurfaceProps, "background"> ? true : false, true>>;
export type BackgroundUpdatesStayPublic = Assert<Equal<Parameters<ReturnType<PluginUi["openSurface"]>["update"]>[0], Partial<PluginSurfaceProps>>>;
export type CustomButtonVariantIsPublic = Assert<Equal<Extract<PluginButtonProps["variant"], "custom">, "custom">>;
export type ButtonColorStatesUseCssStrings = Assert<Equal<PluginButtonColorState["background"], string | undefined>>;
export type ButtonPaletteIsOptional = Assert<Equal<PluginButtonProps["colors"], PluginButtonColors | undefined>>;
export type ButtonFocusRingIsOptional = Assert<Equal<NonNullable<PluginButtonColors["focusVisible"]>["ring"], string | undefined>>;
export type ButtonIconsUseTrustedSvgStrings = Assert<Equal<PluginButtonProps["icon"], string | undefined>>;
export type ButtonIconOnlyIsExplicit = Assert<Equal<PluginButtonProps["iconOnly"], boolean | undefined>>;
export type ButtonLabelStaysRequired = Assert<Equal<{} extends Pick<PluginButtonProps, "label"> ? true : false, false>>;
export type ButtonUpdatesRemainControlled = Assert<Equal<Parameters<ReturnType<PluginUi["mountButton"]>["update"]>[0], Partial<PluginButtonProps>>>;
export type BadgeHasOnlyTextAndColor = Assert<Equal<keyof PluginBadgeProps, "text" | "color">>;
export type BadgeTextStaysRequired = Assert<Equal<{} extends Pick<PluginBadgeProps, "text"> ? true : false, false>>;
export type BadgeColorIsOptional = Assert<Equal<PluginBadgeProps["color"], string | undefined>>;
export type BadgeUpdatesRemainControlled = Assert<Equal<Parameters<ReturnType<PluginUi["mountBadge"]>["update"]>[0], Partial<PluginBadgeProps>>>;
export type KnowledgeSelectionUsesStableIds = Assert<Equal<PluginKnowledgePickerProps["value"], readonly string[]>>;
export type KnowledgeContextRemainsHostOwned = Assert<Equal<keyof PluginKnowledgePickerProps, "value" | "onChange" | "disabled">>;
export type SettingsCoverFiveTypes = Assert<Equal<PluginSettingsRow["type"], "toggle" | "text" | "dropdown" | "number" | "slider">>;
export type PresetReadinessRemainsOptional = Assert<Equal<PluginStandardComposerProps["composer"]["canSend"], boolean | undefined>>;
export type TreeMountConsumesPublicProps = Assert<Equal<Parameters<PluginUi["mountTree"]>[1], PluginTreeProps>>;
export type TreeUpdatesRemainControlled = Assert<Equal<Parameters<ReturnType<PluginUi["mountTree"]>["update"]>[0], Partial<PluginTreeProps>>>;
export type ChoicesAreFocusableAndControlled = Assert<Equal<ReturnType<PluginUi["mountOptionList"]>, PluginFocusableWidgetHandle<PluginOptionListProps>>>;
export type ChoiceKeysAreReadonly = Assert<Equal<PluginOptionListProps["selected"], readonly string[]>>;
export type AnsweredChoicesOnlyPresent = Assert<Equal<ReturnType<PluginUi["mountAnsweredOptions"]>, PluginWidgetHandle<PluginAnsweredOptionsProps>>>;
export type ConfidenceSelectionHasSixNativeStops = Assert<Equal<PluginConfidencePickerProps["value"], 0 | 30 | 50 | 70 | 90 | 100>>;
export type ReadoutAllowsAnyPercentage = Assert<Equal<PluginConfidenceReadoutProps["value"], number>>;
export type NumberInputUsesStringValue = Assert<Equal<PluginInputProps["value"], string>>;
export type InteractiveNewMounts = "mountToggle" | "mountSelect" | "mountSlider" | "mountSegmentedControl" | "mountCheckbox" | "mountInput" | "mountTextarea" | "mountDisclosure" | "mountOptionList" | "mountConfidencePicker";
export type AllNewControlsHaveFocus = Assert<Equal<{ [K in InteractiveNewMounts]: ReturnType<PluginUi[K]> extends { focus(): void } ? true : false }[InteractiveNewMounts], true>>;

export type DocumentsHaveOnlyTheApprovedHelper = Assert<Equal<keyof PluginFrontendContext["documents"], "toMarkdown" | "pdfInfo" | "renderPdfPage">>;
export type DocumentConversionHasExactAsyncShape = Assert<Equal<PluginFrontendContext["documents"]["toMarkdown"],
  (file: File, options?: { signal?: AbortSignal }) => Promise<{ name: string; markdown: string; notices: string[] }>>>;
export type PdfInfoHasExactAsyncShape = Assert<Equal<PluginFrontendContext["documents"]["pdfInfo"],
  (file: File | Blob, options?: { signal?: AbortSignal }) => Promise<PluginPdfInfo>>>;
export type PdfRenderHasExactAsyncShape = Assert<Equal<PluginFrontendContext["documents"]["renderPdfPage"],
  (file: File | Blob, options: PluginPdfRenderOptions) => Promise<PluginPdfRenderResult>>>;
export type DocumentsAreFrontendOnly = Assert<Equal<"documents" extends keyof PluginBackendContext ? true : false, false>>;

// File/Blob and optional caller cancellation only; no host implementation imports.
export function publicDocumentExamples(frontend: PluginFrontendContext, backend: PluginBackendContext, file: File, signal: AbortSignal): void {
  const blob = new Blob(["text"]);
  void frontend.documents.toMarkdown(file);
  void frontend.documents.toMarkdown(file, {});
  void frontend.documents.toMarkdown(file, { signal });
  void frontend.documents.pdfInfo(file);
  void frontend.documents.pdfInfo(blob);
  void frontend.documents.pdfInfo(blob, {});
  void frontend.documents.pdfInfo(blob, { signal });
  void frontend.documents.renderPdfPage(file, { page: 1 });
  void frontend.documents.renderPdfPage(blob, { page: 1, scale: 1.5, signal });
  // @ts-expect-error The documents context member is readonly.
  frontend.documents = frontend.documents;
  // @ts-expect-error A disk path is not a browser File.
  void frontend.documents.toMarkdown("/tmp/document.txt");
  // @ts-expect-error A Blob lacks the required File identity.
  void frontend.documents.toMarkdown(blob);
  // @ts-expect-error URLs are not uploaded Files.
  void frontend.documents.toMarkdown(new URL("https://example.invalid/document.txt"));
  // @ts-expect-error No path option or filesystem access.
  void frontend.documents.toMarkdown(file, { path: "/tmp/document.txt" });
  // @ts-expect-error No URL-fetch option.
  void frontend.documents.toMarkdown(file, { url: "https://example.invalid/document.txt" });
  // @ts-expect-error Caller cancellation must be an AbortSignal.
  void frontend.documents.toMarkdown(file, { signal: "abort" });
  // @ts-expect-error Conversion has no model selection or inference options.
  void frontend.documents.toMarkdown(file, { model: { provider: "fixture", id: "fixture" } });
  // @ts-expect-error A disk path is not a PDF File or Blob.
  void frontend.documents.pdfInfo("/tmp/document.pdf");
  // @ts-expect-error URLs are not PDF Files or Blobs.
  void frontend.documents.pdfInfo(new URL("https://example.invalid/document.pdf"));
  // @ts-expect-error No path option or filesystem access.
  void frontend.documents.pdfInfo(blob, { path: "/tmp/document.pdf" });
  // @ts-expect-error No URL-fetch option.
  void frontend.documents.pdfInfo(blob, { url: "https://example.invalid/document.pdf" });
  // @ts-expect-error Caller cancellation must be an AbortSignal.
  void frontend.documents.pdfInfo(blob, { signal: "abort" });
  // @ts-expect-error A disk path is not a PDF File or Blob.
  void frontend.documents.renderPdfPage("/tmp/document.pdf", { page: 1 });
  // @ts-expect-error URLs are not PDF Files or Blobs.
  void frontend.documents.renderPdfPage(new URL("https://example.invalid/document.pdf"), { page: 1 });
  // @ts-expect-error Rendering requires an explicit options object with a page number.
  void frontend.documents.renderPdfPage(blob);
  // @ts-expect-error Rendering requires a numeric page option.
  void frontend.documents.renderPdfPage(blob, {});
  // @ts-expect-error Page numbers must be numeric, not strings.
  void frontend.documents.renderPdfPage(blob, { page: "1" });
  // @ts-expect-error Render scale must be numeric, not a string.
  void frontend.documents.renderPdfPage(blob, { page: 1, scale: "1.5" });
  // @ts-expect-error Caller cancellation must be an AbortSignal.
  void frontend.documents.renderPdfPage(blob, { page: 1, signal: "abort" });
  // @ts-expect-error No path option or filesystem access.
  void frontend.documents.renderPdfPage(blob, { page: 1, path: "/tmp/document.pdf" });
  // @ts-expect-error No URL-fetch option.
  void frontend.documents.renderPdfPage(blob, { page: 1, url: "https://example.invalid/document.pdf" });
  // @ts-expect-error Conversion is not exposed to plugin backends.
  void backend.documents;
}

// No host implementation imports: icon markup is data, never a renderer or DOM node.
export function publicButtonExamples(ui: PluginUi, container: HTMLElement, signal: AbortSignal): void {
  const icon = '<svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>';
  ui.mountButton(container, { label: "Settings", icon, onClick() {} }, { signal });
  const gear = ui.mountButton(container, { label: "Settings", icon, iconOnly: true, size: "icon-sm", onClick() {} }, { signal });
  gear.update({ iconOnly: false, label: "Open settings" });
  const colors: PluginButtonColors = { background: "var(--plugin-fill)", text: "white", border: "transparent",
    hover: { background: "rgb(1 2 3 / .2)" }, active: { text: "black" },
    focusVisible: { border: "currentColor", ring: "var(--plugin-ring)" }, disabled: { text: "gray" } };
  const custom = ui.mountButton(container, { label: "Custom", variant: "custom", colors, onClick() {} }, { signal });
  custom.update({ colors: { hover: { text: "white" } } });
  custom.update({ variant: "outline" }); // Valid palette is retained, but ignored.
  custom.update({ variant: "custom", colors: undefined }); // Native custom defaults.
  // Current Flashcards consumer palette, expressed entirely through public props.
  for (const label of ["Again", "Hard", "Good", "Easy"]) {
    const color = `var(--fc-rating-${label.toLowerCase()})`;
    const tint = (percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
    ui.mountButton(container, { label, variant: "custom", colors: {
      background: tint(12), text: color, border: tint(55),
      hover: { background: tint(20), border: tint(75) },
      active: { background: tint(28), border: color },
      focusVisible: { border: color, ring: tint(50) },
    }, onClick() {} }, { signal });
  }
  // @ts-expect-error No arbitrary CSS properties or geometry overrides.
  custom.update({ colors: { position: "fixed" } });
  // @ts-expect-error CSS colors are strings, not style objects or numbers.
  custom.update({ colors: { background: 42 } });
  // @ts-expect-error Ring colors belong to focusVisible only.
  custom.update({ colors: { hover: { ring: "white" } } });
  // @ts-expect-error State slots contain color objects, not arbitrary CSS strings.
  custom.update({ colors: { disabled: "opacity: 0" } });
  // @ts-expect-error An icon-only button still requires its accessible label.
  ui.mountButton(container, { icon, iconOnly: true, onClick() {} }, { signal });
  // @ts-expect-error Icons accept trusted SVG strings, not custom renderers.
  gear.update({ icon: () => document.createElement("span") });
  // @ts-expect-error Icons are not DOM injection slots.
  gear.update({ icon: document.createElement("span") });
  // @ts-expect-error Icon-only presentation is a boolean, not a size or label.
  gear.update({ iconOnly: "icon" });
}

// Generic display only: no status enum, grading result, event or background override.
export function publicBadgeExamples(ui: PluginUi, container: HTMLElement, signal: AbortSignal): void {
  const badge = ui.mountBadge(container, { text: "Tests passed", color: "var(--plugin-accent)" }, { signal });
  badge.update({ text: "Any outcome", color: "#123456" });
  badge.update({ color: undefined });
  badge.dispose();
  ui.mountBadge(container, { text: "Neutral" }, { signal });
  // @ts-expect-error Text is required, not inferred from a grade.
  ui.mountBadge(container, { color: "green" }, { signal });
  // @ts-expect-error Badge content is plain text, not rich content.
  badge.update({ text: document.createElement("span") });
  // @ts-expect-error One CSS color, not an independent background override.
  badge.update({ background: "red" });
  // @ts-expect-error No grading semantics or mandatory status vocabulary.
  badge.update({ status: "correct" });
  // @ts-expect-error Every widget has an explicit mount lifetime.
  ui.mountBadge(container, { text: "Missing lifetime" });
}

// Positive SDK-only fixture: strings, rich content, hierarchy, metadata and
// independent controlled callbacks must compile without implementation imports.
export const publicTreeExample: PluginTreeProps = {
  label: "Compile-only tree", header: "Name",
  columns: [{ key: "kind", header: "Kind", width: "5rem" }, { key: "count", header: "Count", width: 56, align: "right" }],
  rows: [{
    key: "parent", content: "Folder", cells: { kind: "Folder", count: "1" },
    disclosure: { label: "Toggle folder", expanded: true, onChange(expanded: boolean) { void expanded; } },
    selection: { label: "Select folder", checked: false, onChange(checked: boolean) { void checked; } },
    children: [{ key: "parent/child", content(container, signal) {
      const input = document.createElement("input"); input.disabled = signal.aborted; container.append(input);
      return () => input.remove();
    } }],
  }],
};
