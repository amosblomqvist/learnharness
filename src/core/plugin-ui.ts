/** Framework-neutral, controlled host UI. No widget reads or writes plugin storage. */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { PluginTreeProps } from "./plugin-tree.ts";

/** Host-invoked interaction callback; async failures are reported, not accepted as
 * successful persistence. Callbacks do not change controlled values by themselves. */
export type PluginUiCallback<T = void> = (value: T) => void | Promise<void>;
/** Required caller lifetime, combined with plugin activation and any owning host
 * surface lifetime. Pass a per-mount signal for UI inside a view. */
export interface PluginWidgetOptions { signal: AbortSignal }
/** Opening-time options for a covering surface or floating window only. */
export interface PluginDockableWidgetOptions extends PluginWidgetOptions {
	/** Opt in to the host's Pin control when the owning page can show its right panel. Defaults to false. */
	dockable?: boolean;
}
/** Control one registration/mount; handles do not persist plugin values. */
export interface PluginWidgetHandle<Props> {
	/** Shallow-merge props and callbacks; replace whole nested objects/arrays.
	 * Publish accepted values explicitly. Disposed handles ignore updates; where
	 * props are validated, invalid updates throw before replacing current props. */
	update(props: Partial<Props>): void;
	/** Idempotently release this registration/mount and its scoped resources.
	 * UI content signals abort and cleanup runs; explicit overlay disposal is not
	 * a user close notification and does not call onClose. */
	dispose(): void;
}
/** Interactive widget focus, suitable for a question/problem editor's focus hook.
 * Does nothing before render, after disposal, or when disabled or covered. */
export interface PluginFocusableWidgetHandle<Props> extends PluginWidgetHandle<Props> { focus(): void }

export interface PluginToggleProps {
	/** Accessible name; supply any visible label in your own layout. */
	label: string;
	checked: boolean;
	onChange: PluginUiCallback<boolean>;
	disabled?: boolean;
	title?: string;
}
export interface PluginSelectOption { value: string; label: string; disabled?: boolean }
export interface PluginSelectProps {
	/** Accessible name; supply any visible label in your own layout. */
	label: string;
	value: string;
	options: readonly PluginSelectOption[];
	onChange: PluginUiCallback<string>;
	disabled?: boolean;
}
export interface PluginSliderProps {
	label: string;
	value: number;
	min: number;
	max: number;
	step?: number;
	/** Override the visible numeric value, not the controlled range value. */
	display?: string;
	showLabel?: boolean;
	onChange: PluginUiCallback<number>;
	disabled?: boolean;
}
export interface PluginCheckboxProps {
	/** Accessible name; supply any visible label in your own layout. */
	label: string;
	checked: boolean;
	indeterminate?: boolean;
	onChange: PluginUiCallback<boolean>;
	disabled?: boolean;
}
export interface PluginTextFieldProps {
	label: string;
	/** Live browser string, including empty strings. No trimming or coercion. */
	value: string;
	onChange: PluginUiCallback<string>;
	placeholder?: string;
	disabled?: boolean;
	readOnly?: boolean;
}
export interface PluginInputProps extends PluginTextFieldProps {
	/** Number input uses the browser's number editor, still exposing string values. */
	type?: "text" | "number";
	min?: number;
	max?: number;
	step?: number;
}
export interface PluginTextareaProps extends PluginTextFieldProps { rows?: number }
export interface PluginDisclosureProps {
	label: string;
	expanded: boolean;
	onChange: PluginUiCallback<boolean>;
	/** Collapsing unmounts content and aborts its signal. Retain drafts yourself. */
	content: PluginUiContent;
	disabled?: boolean;
	/** "button" (default) is a small button. "text" is the quiet line of the app's own
	 * Why section, for a section of an answered card. Only the look differs. */
	appearance?: "button" | "text";
}
export interface PluginChoiceContent {
	/** Stable unique occurrence key. */
	key: string;
	/** Accessible name, also rendered as plain text unless overridden. */
	label: string;
	letter?: string;
	/** Optional secondary Markdown. */
	description?: string;
	/** Built-in Markdown in place of the visible label. Mutually exclusive with content. */
	markdown?: string;
	/** Rich noninteractive presentation in place of the visible label. */
	content?: PluginUiContent;
}
export interface PluginChoiceOption extends PluginChoiceContent {
	disabled?: boolean;
	/** The app's own dashed "I don't know" row. At most one, and it must be last,
	 * with only a key and a label. Choosing it clears every other choice in either
	 * mode, choosing another option clears it, and pressing it again selects nothing. */
	dontKnow?: true;
}
export interface PluginOptionListProps {
	/** Accessible group name, not a visible heading. */
	label: string;
	mode: "single" | "multiple";
	options: readonly PluginChoiceOption[];
	/** Explicit selection by key. Single mode permits zero or one key. */
	selected: readonly string[];
	onChange: PluginUiCallback<readonly string[]>;
	disabled?: boolean;
}
export interface PluginAnsweredOption extends PluginChoiceContent {
	selected: boolean;
	/** Omit for ungraded presentation. Explicit paint only, not a host verdict. */
	correct?: boolean;
}
export interface PluginAnsweredOptionsProps {
	label: string;
	options: readonly PluginAnsweredOption[];
}
export type PluginTextDirection = "ltr" | "rtl" | "auto";
export interface PluginAnswerPart {
	/** Heading of a later part, such as "Also accepted". The first part always uses
	 * the section's own label and must not have one. */
	label?: string;
	markdown: string;
	/** Language and direction of the text only, not of its label. */
	lang?: string;
	dir?: PluginTextDirection;
}
export interface PluginAnswerDisclosureProps {
	label: "Why" | "Answer";
	/** At least one. Each part starts on its own line. */
	parts: readonly PluginAnswerPart[];
}
export interface PluginLearnerAnswerProps {
	/** Plain text; line breaks are kept. Blank text shows nothing. */
	text: string;
	/** Language and direction of the answer only, not of the heading. */
	lang?: string;
	dir?: PluginTextDirection;
}
export type PluginConfidenceValue = 0 | 30 | 50 | 70 | 90 | 100;
export interface PluginConfidencePickerProps {
	label: string;
	value: PluginConfidenceValue;
	onChange: PluginUiCallback<PluginConfidenceValue>;
	disabled?: boolean;
}
export interface PluginConfidenceReadoutProps {
	/** Accessible name. */
	label: string;
	/** Finite percentage from 0–100. */
	value: number;
}

export interface PluginModelValue { provider: string; id: string }
export interface PluginModelPickerProps {
	value: PluginModelValue | undefined;
	onChange: PluginUiCallback<PluginModelValue>;
	disabled?: boolean;
}
export interface PluginKnowledgePickerProps {
	value: readonly string[];
	onChange: PluginUiCallback<readonly string[]>;
	disabled?: boolean;
}
export interface PluginThinkingPickerProps {
	model: PluginModelValue | undefined;
	value: ThinkingLevel | undefined;
	onChange: PluginUiCallback<ThinkingLevel>;
	disabled?: boolean;
}
export interface PluginComposerProps {
	value: string;
	onChange: PluginUiCallback<string>;
	onSend: () => void | Promise<void>;
	busy?: boolean;
	onStop?: () => void | Promise<void>;
	canSend?: boolean;
	placeholder?: string;
	autoFocus?: boolean;
}
export interface PluginDictationProps {
	disabled?: boolean;
	onTranscript: PluginUiCallback<string>;
}
export interface PluginDictationHandle extends PluginWidgetHandle<PluginDictationProps> {
	/** Start recording when idle, or stop and keep speech when active. One recording
	 * owner is allowed per window; a competing start reports an error. */
	toggle(): void;
	/** Stop this recording and await transcript delivery before sending. Does not
	 * start capture when idle; delivery failures can reject. This does not send a
	 * message or update a hidden native composer. */
	finish(): Promise<void>;
	/** Cancel capture and discard buffered speech rather than flushing it. Does not
	 * undo text already delivered through onTranscript. Disposal/abort also cancels. */
	cancel(): void;
}
export interface PluginStandardComposerProps {
	composer: PluginComposerProps;
	model: PluginModelPickerProps;
	thinking: PluginThinkingPickerProps;
	dictation: PluginDictationProps;
}
export interface PluginButtonColorState {
	background?: string;
	text?: string;
	border?: string;
}
/** CSS colors only; state overrides cascade per property, not as complete palettes. */
export interface PluginButtonColors extends PluginButtonColorState {
	hover?: PluginButtonColorState;
	active?: PluginButtonColorState;
	focusVisible?: PluginButtonColorState & { ring?: string };
	disabled?: PluginButtonColorState;
}
export interface PluginButtonProps {
	/** Visible text, or the accessible name when iconOnly is true. */
	label: string;
	/** Trusted plugin SVG markup, rendered decoratively before the label. */
	icon?: string;
	/** Hide visible text; requires a nonblank label and icon. Size remains independent. */
	iconOnly?: boolean;
	onClick: () => void | Promise<void>;
	disabled?: boolean;
	variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link" | "custom";
	/** Validated for every variant, applied only to custom. Updates replace this whole object. */
	colors?: PluginButtonColors;
	size?: "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";
	title?: string;
}
/** Generic native-style badge. No grading semantics or automatic placement. */
export interface PluginBadgeProps {
	text: string;
	/** CSS color for text and a 15% background tint. Omit for the native neutral badge. */
	color?: string;
}
/** Content stays plugin-owned; mount may return cleanup, including asynchronously. */
export type PluginUiContent = HTMLElement | ((container: HTMLElement, signal: AbortSignal) => void | (() => void) | Promise<void | (() => void)>);
/** Built-in host Markdown rendering without auxiliary controls or plugin code-block widgets. */
export interface PluginMarkdownProps { text: string }
/** One exact source snapshot and its code-fence language or alias. */
export interface PluginHighlightCodeProps { text: string; language: string }
/** A half-open UTF-16 range into the original source. Null inherits the editor's ink. */
export interface PluginCodeHighlightRange {
	readonly from: number;
	readonly to: number;
	readonly light: string | null;
	readonly dark: string | null;
}
/** Highlighted ranges are sorted and nonoverlapping. Gaps are unstyled. */
export type PluginHighlightCodeResult =
	| { readonly status: "highlighted"; readonly ranges: readonly PluginCodeHighlightRange[] }
	| { readonly status: "plain"; readonly reason: "unsupported-language" | "too-large" | "unavailable" };
/** A vertical scroller with the app's own bar, shown over the content only while
 * scrolling, hovering or focused from the keyboard. It never takes width from the
 * content. */
export interface PluginScrollAreaProps {
	/** Replacing this remounts the content and starts it at the top. To keep the
	 * position, keep one element here and change what is inside it. */
	content: PluginUiContent;
	/** Accessible name. Makes the area a named region; omit it when the element
	 * around it already has a name. */
	label?: string;
}
export interface PluginScrollAreaHandle extends PluginWidgetHandle<PluginScrollAreaProps> {
	/** Scroll position in pixels from the top. Reads and writes the live position,
	 * limited to the content's current height. A value set right after mounting or
	 * replacing the content is applied once, when that content mounts. If an async
	 * mount adds its content later, set the position after adding it. After
	 * disposal it reads 0 and ignores writes. */
	scrollTop: number;
}
export interface PluginWorkerResultProps {
	label: string;
	status: "succeeded" | "failed" | "cancelled" | "interrupted";
	text: string;
	content?: PluginUiContent;
	presentation?: "collapsed" | "card" | "plain";
}
declare const pluginSurfaceTargetBrand: unique symbol;
/** Opaque host-created identity for one mounted host page body. */
export interface PluginSurfaceTarget { readonly [pluginSurfaceTargetBrand]: true }
/** Page-body overlay content, not a modal dialog or top-bar/sidebar replacement.
 * User close notifies onClose; it is not an asynchronous veto. Abort/programmatic
 * disposal performs cleanup without a close notification. */
export interface PluginSurfaceProps {
	/** Accessible name only; visible headings belong to plugin content. */
	title: string;
	/** Defaults to the translucent, blurred Chains-like background. */
	background?: "dimmed" | "opaque";
	content: PluginUiContent;
	onClose?: () => void | Promise<void>;
}
/** A page-owned nonmodal window with host drag, resize and close controls. */
export interface PluginFloatingWindowProps {
	/** Accessible name and visible window caption. Also labels the tab when pinned. */
	title: string;
	content: PluginUiContent;
	/** User close only, not an asynchronous veto. */
	onClose?: () => void | Promise<void>;
}
/** Nonmodal right-panel content. The host owns the shared split, active tab,
 * width and close affordance. No native/session state or sizing authority. */
export interface PluginSidePanelProps {
	/** Accessible name and tab label. */
	title: string;
	content: PluginUiContent;
	/** User close only, not an asynchronous veto. */
	onClose?: () => void | Promise<void>;
}
/** Modal content with host close/focus handling and no visible host title row.
 * User close notifies onClose, not an async veto; disposal/abort only cleans up. */
export interface PluginDialogProps {
	/** Accessible name only; visible headings belong to plugin content. */
	title: string;
	content: PluginUiContent;
	onClose?: () => void | Promise<void>;
}
export interface PluginMenuItem {
	key: string;
	label: string;
	disabled?: boolean;
	onSelect: () => void | Promise<void>;
}
export interface PluginMenuProps {
	items: PluginMenuItem[];
	label?: string;
	preferredSide?: "up" | "down";
	onClose?: () => void | Promise<void>;
}
/** An anchored, nonmodal card with arbitrary interactive content. */
export interface PluginPopoverProps {
	/** Accessible name only; no visible heading or close button is inserted. */
	title: string;
	content: PluginUiContent;
	/** Preferred side when the content fits; defaults to down. */
	preferredSide?: "up" | "down";
	/** Preferred horizontal alignment; defaults to right. */
	align?: "left" | "right";
	/** User dismissal only; not a veto. Disposal and expiry only clean up. */
	onClose?: () => void | Promise<void>;
}
interface PluginSettingsRowBase<T> {
	key: string;
	label: string;
	description?: string;
	value: T;
	onChange: PluginUiCallback<T>;
	validate?: (value: T) => string | undefined;
	disabled?: boolean;
}
export type PluginSettingsRow =
	| (PluginSettingsRowBase<boolean> & { type: "toggle" })
	| (PluginSettingsRowBase<string> & { type: "text" })
	| (PluginSettingsRowBase<string> & { type: "dropdown"; options: { value: string; label: string }[] })
	| (PluginSettingsRowBase<number> & { type: "number" | "slider"; min?: number; max?: number; step?: number });
export interface PluginSettingsSchema { rows: PluginSettingsRow[] }
/** Controlled host presentation: plugins own values, persistence and accepted-value
 * updates. Mounts and overlays have shallow-update/idempotent-dispose handles; all
 * methods are scoped to options.signal plus activation. Aborted scopes produce inert
 * handles. Async interaction failures are reported by the host, not silently saved. */
export interface PluginUi {
	/** Offer plain Tab and Shift+Tab to the exact focused editable node in this
	 * plugin's mount, before any host Tab action. Return true to claim the key;
	 * preventDefault alone does not claim it. Native traversal remains disabled.
	 * One live handler per node; expires with the caller signal, mount, activation,
	 * detachment, or disposal. Feature-detect on older hosts. */
	registerEditorTabHandler(editor: HTMLElement, handle: (event: KeyboardEvent) => boolean, options: PluginWidgetOptions): { dispose(): void };
	/** Mount host-catalog model selection; returns a controlled picker handle.
	 * Does not change core defaults, silently refresh accounts or choose a fallback. */
	mountModelPicker(container: HTMLElement, props: PluginModelPickerProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginModelPickerProps>;
	/** Mount thinking-level selection for the supplied model/value. Returns a
	 * controlled handle; selection alone does not update plugin or core settings. */
	mountThinkingPicker(container: HTMLElement, props: PluginThinkingPickerProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginThinkingPickerProps>;
	/** Mount the native knowledge-selection bubble/Chains picker. Reflect onChange
	 * immediately via the returned handle; Done/X/Escape do not discard selection.
	 * Host manages origin, focus and selector lifetime; no graph-write API is added. */
	mountKnowledgePicker(container: HTMLElement, props: PluginKnowledgePickerProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginKnowledgePickerProps>;
	/** Mount a controlled text composer with send/stop callbacks and return its
	 * handle. No default attachment/drop handling or model dispatch is added;
	 * standalone users coordinate dictation completion themselves. */
	mountComposer(container: HTMLElement, props: PluginComposerProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginComposerProps>;
	/** Mount native dictation into onTranscript only; returns update/dispose plus
	 * toggle/finish/cancel controls. Abort/dispose cancels capture. Speech never
	 * targets a hidden native composer; recording ownership is per window. */
	mountDictation(container: HTMLElement, props: PluginDictationProps, options: PluginWidgetOptions): PluginDictationHandle;
	/** Mount text entry with model/thinking/dictation controls. Finishes dictation
	 * before onSend; no attachment, usage or practice controls are included. Returns
	 * a controlled handle; replace whole nested control props on update. */
	mountStandardComposer(container: HTMLElement, props: PluginStandardComposerProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginStandardComposerProps>;
	/** Mount a native-style button and return its handle. SVG is trusted plugin
	 * markup. Invalid label/icon/color combinations throw on mount/update; updates
	 * reject atomically. onClick does not implicitly persist or dispatch anything. */
	mountButton(container: HTMLElement, props: PluginButtonProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginButtonProps>;
	/** Mount a plain-text status badge, not grading or automatic placement. Returns
	 * an update/dispose handle; invalid text/color props reject atomically. */
	mountBadge(container: HTMLElement, props: PluginBadgeProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginBadgeProps>;
	/** Standalone native settings-style switch. */
	mountToggle(container: HTMLElement, props: PluginToggleProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginToggleProps>;
	/** Standalone thin native dropdown. */
	mountSelect(container: HTMLElement, props: PluginSelectProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginSelectProps>;
	/** Standalone native range with optional visible value display. */
	mountSlider(container: HTMLElement, props: PluginSliderProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginSliderProps>;
	/** Standalone native segmented single-choice control; local arrow navigation. */
	mountSegmentedControl(container: HTMLElement, props: PluginSelectProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginSelectProps>;
	/** Native checkbox; indeterminate state is explicitly controlled. */
	mountCheckbox(container: HTMLElement, props: PluginCheckboxProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginCheckboxProps>;
	/** Live controlled native text/number input, not a settings commit field. */
	mountInput(container: HTMLElement, props: PluginInputProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginInputProps>;
	/** Live controlled native multiline input. */
	mountTextarea(container: HTMLElement, props: PluginTextareaProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginTextareaProps>;
	/** Controlled inline disclosure. No modal layer or persisted expansion. */
	mountDisclosure(container: HTMLElement, props: PluginDisclosureProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginDisclosureProps>;
	/** Native question-option presentation and local selection mechanics only.
	 * No assessment, native question submission, or inferred special options; mark
	 * an "I don't know" option with dontKnow yourself. */
	mountOptionList(container: HTMLElement, props: PluginOptionListProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginOptionListProps>;
	/** Native answered-option paint with caller-supplied selected/correct flags. */
	mountAnsweredOptions(container: HTMLElement, props: PluginAnsweredOptionsProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginAnsweredOptionsProps>;
	/** The app's own collapsible Why or Answer section for an answered card. The app
	 * owns whether it is open: it follows the learner's Appearance setting and the
	 * Why shortcut together with the app's own cards. */
	mountAnswerDisclosure(container: HTMLElement, props: PluginAnswerDisclosureProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginAnswerDisclosureProps>;
	/** The app's own "Your answer" block for what the learner typed. Never collapsible. */
	mountLearnerAnswer(container: HTMLElement, props: PluginLearnerAnswerProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginLearnerAnswerProps>;
	/** Native six-stop confidence control. No automatic submission/persistence. */
	mountConfidencePicker(container: HTMLElement, props: PluginConfidencePickerProps, options: PluginWidgetOptions): PluginFocusableWidgetHandle<PluginConfidencePickerProps>;
	/** Static native confidence rail and percentage, not an assessment. */
	mountConfidenceReadout(container: HTMLElement, props: PluginConfidenceReadoutProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginConfidenceReadoutProps>;
	/** Mount controlled settings fields and return their handle; no automatic reads
	 * or saves. Validation/range failures stay inline without onChange persistence;
	 * pending async saves disable their row and failures are shown. */
	mountSettingsRows(container: HTMLElement, props: PluginSettingsSchema, options: PluginWidgetOptions): PluginWidgetHandle<PluginSettingsSchema>;
	/** Mount complete Markdown through built-in host rendering, including math/code,
	 * without auxiliary controls or registered plugin fence renderers. Returns a
	 * text-update/dispose handle; no model, storage or worker work is started. */
	mountMarkdown(container: HTMLElement, props: PluginMarkdownProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginMarkdownProps>;
	/** Host light/dark syntax colors, not DOM or HTML. Rejects on caller or activation abort. */
	highlightCode(props: PluginHighlightCodeProps, options: PluginWidgetOptions): Promise<PluginHighlightCodeResult>;
	/** Mount content in the app's scroller. The container must be a column flex box
	 * with a height or max-height: the area fills what its other children leave, or
	 * is as short as its content under a max-height. Scrolling past an end doesn't
	 * scroll the page behind it. Feature-detect on older hosts. */
	mountScrollArea(container: HTMLElement, props: PluginScrollAreaProps, options: PluginWidgetOptions): PluginScrollAreaHandle;
	/** Mount a controlled accessible hierarchy, not a file/deck controller. Returns
	 * a handle; invalid trees throw on mount/update. Collapse/removal/replacement
	 * cleans affected content mounts, so retain drafts in plugin state. */
	mountTree(container: HTMLElement, tree: PluginTreeProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginTreeProps>;
	/** Mount a terminal worker-result presentation and return its handle. This only
	 * renders supplied status/text/content; it does not start, wait for or cancel a
	 * task. Optional content is signal-scoped and cleaned on replacement/disposal. */
	mountWorkerResult(container: HTMLElement, props: PluginWorkerResultProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginWorkerResultProps>;
	/** Open an anchored menu and return its handle. Same UI owner + exact anchor
	 * toggles an existing menu closed, calls its latest onClose once, and returns
	 * an inert handle. Other owners/anchors are independent. Abort/dispose does not
	 * call onClose; detached anchors/expired scopes return inert handles. */
	openMenu(anchor: HTMLElement, props: PluginMenuProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginMenuProps>;
	/** Open a viewport-bounded content popover owned by this live anchor.
	 * Same UI owner + exact anchor toggles this popover (independent of menus).
	 * The host owns focus, Escape and outside dismissal, not content key behavior. */
	openPopover(anchor: HTMLElement, props: PluginPopoverProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginPopoverProps>;
	/** Open a modal with accessible title and plugin-owned content; returns its
	 * handle. Content gets a mount signal and sync/async cleanup. Host owns close,
	 * Escape and focus; title does not create a visible heading. */
	openDialog(props: PluginDialogProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginDialogProps>;
	/** Capture the active host page once, for this surface's whole lifetime; return
	 * an overlay handle. Page leave/hide expires it, not a later page after awaits.
	 * A missing live boundary throws; already-aborted signals return inert handles first. */
	openSurface(props: PluginSurfaceProps, options: PluginDockableWidgetOptions): PluginWidgetHandle<PluginSurfaceProps>;
	/** Bind explicitly to an existing page instance, including native submission
	 * targets; returns an overlay handle. Targets are opaque, nonpersistent and do
	 * not revive on re-entry. Missing/expired targets throw unless already aborted;
	 * covered bodies stay mounted, with host-owned stacking/interaction/focus. */
	openSurface(target: PluginSurfaceTarget, props: PluginSurfaceProps, options: PluginDockableWidgetOptions): PluginWidgetHandle<PluginSurfaceProps>;

	/** Open a resizable floating window owned by the active page. */
	openFloatingWindow(props: PluginFloatingWindowProps, options: PluginDockableWidgetOptions): PluginWidgetHandle<PluginFloatingWindowProps>;
	/** Open a floating window on the exact live page identified by target. */
	openFloatingWindow(target: PluginSurfaceTarget, props: PluginFloatingWindowProps, options: PluginDockableWidgetOptions): PluginWidgetHandle<PluginFloatingWindowProps>;
	/** Open a nonmodal entry in the current page's shared right panel. Its body
	 * reflows beside the page; inactive tabs retain mounted content. Page departure,
	 * abort and disposal remove this entry without a user-close callback. */
	openSidePanel(props: PluginSidePanelProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginSidePanelProps>;
	/** Bind to an exact live page target; stale targets never retarget on return. */
	openSidePanel(target: PluginSurfaceTarget, props: PluginSidePanelProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginSidePanelProps>;
}
