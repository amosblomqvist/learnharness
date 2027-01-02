export type PanelViewKey = readonly ["home"] | readonly ["draft", "teaching" | "practice" | "free"] | readonly ["session", string] | readonly ["plugin-view", string, string];
export type PanelIdentity = readonly ["plugin", string, string] | readonly ["plugin-window", string, string] | readonly ["native-side-question"] | readonly ["native-plan"] | readonly ["native-demo", string] | readonly ["native-structure"];
export interface PanelIntent {
	readonly id: PanelIdentity;
	readonly nativeThread?: { readonly threadId: string; readonly segmentId: string };
	readonly frame?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
	/** The panel a tab is in, when that isn't panel 0. */
	readonly panel?: number;
}
export interface PanelLayout {
	readonly entries: readonly PanelIntent[];
	readonly active: PanelIdentity | null;
	/** Least to most recently used, with the active entry last. */
	readonly recent: readonly PanelIdentity[];
	readonly visible: boolean;
	readonly width?: number;
	readonly floating?: readonly PanelIntent[];
	/** Left to right. Panel 0 has the layout's own width. */
	readonly panels?: readonly { readonly id: number; readonly width?: number }[];
	/** Panels with tabs of a kind only a newer build knows. Never stored. */
	readonly newerPanels?: readonly number[];
}
export interface SavedView {
	key: PanelViewKey;
	layout: PanelLayout;
	raw: string;
}
export type Views = Map<string, SavedView>;
export const RIGHT_PANEL_LAYOUT_KEY: "lh:right-panel-layout";
export const MAX_BYTES: number;
export function panelIdentityKey(id: PanelIdentity): string;
export function isWidth(value: unknown): value is number;
export function parseViewKey(value: unknown): PanelViewKey | undefined;
export function parseLayout(value: unknown, key: PanelViewKey, stored?: boolean): PanelLayout | undefined;
export function emptyLayout(layout: PanelLayout): boolean;
export function savedView(key: PanelViewKey, layout: PanelLayout): SavedView;
export function readViews(raw: unknown): Views | undefined;
/** Reads what the desktop app sent its page. */
export function readDesktopViews(raw: unknown): Views | undefined;
/** A page to send that was used but not changed. */
export function usedView(key: PanelViewKey): Omit<SavedView, "layout">;
/** A page to send that the learner opened something on. */
export function openedView(key: PanelViewKey, layout: PanelLayout): SavedView;
export function writeViews(views: ReadonlyMap<string, Omit<SavedView, "layout"> & { layout?: PanelLayout }>): string;
