export type PanelViewKey = readonly ["home"] | readonly ["draft", "teaching" | "practice" | "free"] | readonly ["session", string] | readonly ["plugin-view", string, string];
export type PanelIdentity = readonly ["plugin", string, string] | readonly ["plugin-window", string, string] | readonly ["native-side-question"] | readonly ["native-plan"] | readonly ["native-demo", string] | readonly ["native-structure"];
export interface PanelIntent {
	readonly id: PanelIdentity;
	readonly nativeThread?: { readonly threadId: string; readonly segmentId: string };
	readonly frame?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}
export interface PanelLayout {
	readonly entries: readonly PanelIntent[];
	readonly active: PanelIdentity | null;
	/** Least to most recently used, with the active entry last. */
	readonly recent: readonly PanelIdentity[];
	readonly visible: boolean;
	readonly width?: number;
	readonly floating?: readonly PanelIntent[];
}
export interface SavedView {
	key: PanelViewKey;
	layout: PanelLayout;
	raw: string;
	size: number;
	/** Fields of the saved view, beside its key and layout, from a newer build. */
	other?: Readonly<Record<string, unknown>>;
	/** Kept exactly as saved: this build can't read the page's layout. */
	unread?: true;
}
export type Views = Map<string, SavedView>;
export const RIGHT_PANEL_LAYOUT_KEY: "lh:right-panel-layout";
export const MAX_BYTES: number, MAX_VIEWS: number, MAX_INTENTS: number;
export const PREFIX: string, SUFFIX: string;
export const INTENT_FIELDS: readonly string[];
export function panelIdentityKey(id: PanelIdentity): string;
export function isWidth(value: unknown): value is number;
export function parseViewKey(value: unknown): PanelViewKey | undefined;
export function parseLayout(value: unknown, key: PanelViewKey, limit: number): PanelLayout | undefined;
export function emptyLayout(layout: PanelLayout): boolean;
export function savedView(key: PanelViewKey, layout: PanelLayout, previous?: SavedView): SavedView;
export function totalBytes(views: Views): number;
export function readViews(raw: unknown): Views | undefined;
export function writeViews(views: Views): string;
