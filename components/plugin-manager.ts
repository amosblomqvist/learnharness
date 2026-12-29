import type {
	PluginAction, PluginCleanup, PluginFrontendContext, PluginFrontendModule, PluginInfo,
	PluginNotification, PluginView, ServerEvent, PluginCodeBlockRenderer, PluginToolRenderer,
	PluginActionContext, PluginActionPlacement, PluginSettingsRegistration, PluginPageActionContext, PluginActionShortcut, CommunityOffer,
	PluginInlineDecorator, PluginInlineDecoratorEvent, PluginInlineDecoratorScope,
	PluginOpenSideChatOptions,
	PluginSelection, PluginSelectionAction, PluginTranscriptEntry, PluginTranscriptEntryAction, PluginTranscriptEntryActionRegistration, PluginTranscriptEntryButton,
	PluginRegisteredSidePanel, PluginSidePanelContext, PluginSidePanelRegistration, PluginSurfaceTarget, PluginTopBarItem, PluginTopBarMountContext,
	PluginRegisteredPageWindow, PluginPageWindowRegistration, PluginQuestionRenderer, PluginQuestionMountContext, PluginQuestionEditorProps,
	PluginQuestionGradingOutcome, JsonValue, PluginProblemRenderer, PluginConcludeRenderer, PluginProblemEditorProps, PluginProblemMountContext, PluginProblemProcessingOutcome,
} from "@/src/core";

import { normalizePluginIcon, preparePluginShortcut, copyPluginSubmissionTarget, preparePluginSubmissionInterceptor, isSessionKindId, isPluginSessionShape, PLUGIN_KIND_LOCAL_ID_PATTERN, type PluginSubmissionInterceptor, type PluginSubmissionTarget } from "../src/core/index.ts";
import { orderSubmissionInterceptors, type SubmissionInterceptorRegistration } from "./plugin-submission-runner.ts";
import { DEFAULT_INLINE_DECORATOR_SCOPES, isInlineDecoratorScope, type InlineDecoratorEntry } from "./md-inline-decorators.ts";
import { isValidPluginSvgIcon } from "./plugin-svg-icon.ts";
import { bindPluginContentScope } from "./plugin-content-scope";
import { findCurrentSurfaceBoundary, findSurfaceBoundary, type SurfaceBoundary } from "./plugin-surface-targets";

export type PluginMount = (container: HTMLElement, signal: AbortSignal) => ReturnType<PluginView["mount"]>;
export interface PluginRendererRegistration<T> {
	readonly pluginId: string;
	readonly renderer: T;
}
export type CodeBlockRegistration = PluginRendererRegistration<PluginCodeBlockRenderer>;
export type ToolRendererRegistration = PluginRendererRegistration<PluginToolRenderer>;
interface SavedRendererRegistration<T> extends PluginRendererRegistration<T> {
	readonly isCurrent?: () => boolean;
	readonly report?: (error: unknown) => void;
}
// The registry erases editor input only after public registration has checked
// it. Every consumer matches the saved mode before invoking a mount.
type HostQuestionRenderer = Omit<PluginQuestionRenderer, "availability" | "mountQuestion" | "mountAnswerEditor" | "mountAnswered"> & {
	availability?: "selected";
	mountQuestion?(container: HTMLElement, context: PluginQuestionMountContext<JsonValue, any>): void | PluginCleanup | Promise<void | PluginCleanup>;
	mountAnswerEditor(container: HTMLElement, context: PluginQuestionEditorProps<JsonValue, any>): ReturnType<PluginQuestionRenderer["mountAnswerEditor"]>;
	mountAnswered?(container: HTMLElement, context: PluginQuestionMountContext<JsonValue, any> & { readonly answer: JsonValue; readonly grading?: PluginQuestionGradingOutcome; readonly headerContainer?: HTMLElement; readonly footerContainer?: HTMLElement }): void | PluginCleanup | Promise<void | PluginCleanup>;
};
export type QuestionRendererRegistration = SavedRendererRegistration<HostQuestionRenderer>;
type HostProblemRenderer = Omit<PluginProblemRenderer, "availability" | "mountSubmissionEditor" | "mountSubmitted"> & {
	availability?: "selected";
	mountSubmissionEditor(container: HTMLElement, context: Omit<PluginProblemEditorProps, "input"> & { readonly input: any }): ReturnType<PluginProblemRenderer["mountSubmissionEditor"]>;
	mountSubmitted?(container: HTMLElement, context: Omit<PluginProblemMountContext, "input"> & { readonly input: any; readonly submission: JsonValue; readonly processing?: PluginProblemProcessingOutcome; readonly headerContainer?: HTMLElement; readonly footerContainer?: HTMLElement }): void | PluginCleanup | Promise<void | PluginCleanup>;
};
export type ProblemRendererRegistration = SavedRendererRegistration<HostProblemRenderer>;
export type ConcludeRendererRegistration = SavedRendererRegistration<PluginConcludeRenderer>;
/** A plugin record's home body; recordKindId is the full "<pluginId>:<localId>". */
export interface RecordViewRegistration {
	readonly pluginId: string;
	readonly recordKindId: string;
	readonly mount: PluginMount;
}
export interface SelectionActionRegistration {
	readonly key: string;
	readonly action: Readonly<PluginSelectionAction>;
	readonly signal: AbortSignal;
}
export interface SelectionActionAvailability {
	readonly disabledLabel: string | null;
	readonly busy: boolean;
}
/** Private handle for one committed entry occurrence in an exact session page.
 * Keep its signal stable across row refreshes and rail modes; abort it on removal. */
export interface TranscriptEntryActionTarget {
	readonly id: string;
	readonly sessionId: string;
	readonly surfaceTarget: PluginSurfaceTarget;
	readonly signal: AbortSignal;
	readEntry(): PluginTranscriptEntry | undefined;
}
export interface TranscriptEntryActionRegistration {
	readonly key: string;
	readonly pluginId: string;
	/** Targeted invalidation, independent of the window's plugin snapshot. */
	subscribe(entryId: string, listener: () => void): () => void;
}
interface TranscriptEntryActionState {
	readonly action: Readonly<PluginTranscriptEntryAction>;
	readonly signal: AbortSignal;
	readonly busy: WeakSet<AbortSignal>;
	notify(entryId?: string): void;
}
export interface TranscriptEntryActionAvailability extends PluginTranscriptEntryButton {
	readonly busy: boolean;
}
/** Exact activation/registration generation, never serialized in layout memory. */
export interface RegisteredSidePanelSource {
	readonly pluginId: string;
	readonly id: string;
	readonly title: string;
	readonly signal: AbortSignal;
	mount(container: HTMLElement, readContext: (signal: AbortSignal) => PluginSidePanelContext | undefined, onError: (error: string) => void): () => void;
}
export interface RegisteredPageWindowSource extends RegisteredSidePanelSource {
	readonly presentation: "floating" | "surface";
	readonly background: PluginRegisteredPageWindow["background"];
	readonly dockable: boolean;
	report(error: unknown): void;
}
type TopBarPage = { target: PluginSurfaceTarget; signal: AbortSignal };
export interface RegisteredTopBarItem {
	readonly key: string;
	readonly pluginId: string;
	readonly label: string;
	readonly width: number;
	readonly sessions: Readonly<NonNullable<PluginTopBarItem["sessions"]>>;
	readonly views: readonly string[];
	mount(container: HTMLElement, page: TopBarPage, readContext: PluginTopBarMountContext["readContext"], onError: (error: string) => void): () => void;
}
export interface FrontendPlugin {
	info: PluginInfo;
	phase: "disabled" | "loading" | "active" | "error";
	error?: string;
	views: PluginView[];
	actions: PluginAction[];
	shortcuts?: readonly { actionId: string; shortcut: PluginActionShortcut }[];
	placements: PluginActionPlacement[];
	topBarItems?: readonly RegisteredTopBarItem[];
	actionBusy: string[];
	selectionActions: readonly SelectionActionRegistration[];
	transcriptEntryActions?: readonly TranscriptEntryActionRegistration[];
	settings?: PluginSettingsRegistration;
	busy: boolean;
}
export type CatalogOperation = { id: string; phase: "pending" | "success" | "error"; message: string };
export interface PluginSnapshot {
	plugins: FrontendPlugin[];
	readonly codeBlocks: readonly CodeBlockRegistration[];
	readonly toolRenderers: readonly ToolRendererRegistration[];
	readonly questionRenderers?: readonly QuestionRendererRegistration[];
	readonly problemRenderers?: readonly ProblemRendererRegistration[];
	readonly concludeRenderers?: readonly ConcludeRendererRegistration[];
	readonly recordViews?: readonly RecordViewRegistration[];
	directory: string;
	conflicts: readonly { id: string; error: string }[];
	loading: boolean;
	refreshing: boolean;
	communityEnabled?: boolean;
	communityChanging?: boolean;
	communityModeError?: string;
	catalogUninstallableIds?: readonly string[];
	catalogOperation?: CatalogOperation;
	error?: string;
}
interface Lifecycle {
	id: string;
	revision: string;
	controller: AbortController;
	cleanups: Set<PluginCleanup>;
	/** Activation and every cooperative mount/cleanup must settle before reuse. */
	activation: Promise<void>;
	tasks: Set<Promise<void>>;
	teardown?: Promise<void>;
	views: Map<string, PluginView>;
	sidePanels: Map<string, RegisteredSidePanelSource>;
	pageWindows: Map<string, RegisteredPageWindowSource>;
	actions: Map<string, PluginAction>;
	shortcuts: Map<string, PluginActionShortcut>;
	placements: Map<string, PluginActionPlacement>;
	topBarItems: Map<string, RegisteredTopBarItem>;
	actionBusy: Set<string>;
	selectionActions: Map<string, SelectionActionRegistration>;
	selectionBusy: Set<SelectionActionRegistration>;
	transcriptEntryActions: Map<string, TranscriptEntryActionRegistration>;
	codeBlocks: Map<string, CodeBlockRegistration>;
	toolRenderers: Map<string, ToolRendererRegistration>;
	questionRenderers: Map<string, QuestionRendererRegistration>;
	problemRenderers: Map<string, ProblemRendererRegistration>;
	concludeRenderers: Map<string, ConcludeRendererRegistration>;
	recordViews: Map<string, RecordViewRegistration>;
	submissionInterceptors: Map<string, SubmissionInterceptorRegistration>;
	inlineDecorators: Map<string, InlineDecoratorEntry>;
	settings?: PluginSettingsRegistration;
	notifications: Set<(event: PluginNotification) => void>;
	events: Set<(event: ServerEvent) => void>;
	resyncs: Set<() => void>;
	phase: "loading" | "active" | "error";
	error?: string;
}
export interface PluginHost {
	/** Exclusive claims supplied by the actual host UI, not backend tool lists. */
	reservedCodeBlockLanguages?: readonly string[];
	reservedToolNames?: readonly string[];
	fetch: typeof fetch;
	importModule(url: string): Promise<PluginFrontendModule>;
	pathname(): string;
	navigate(path: string): void;
	openSettings?(pluginId: string): void;
	createUi?(options: { signal: AbortSignal; pluginId?: string; onError: (error: unknown) => void }): import("@/src/core/plugin-ui").PluginUi;
	openRegisteredSidePanel?(source: RegisteredSidePanelSource, target?: PluginSurfaceTarget): ReturnType<PluginSidePanelRegistration["open"]>;
	pruneSidePanelIntents?(keep: (pluginId: string, panelId: string) => boolean): void;
	openRegisteredPageWindow?(source: RegisteredPageWindowSource, target?: PluginSurfaceTarget): ReturnType<PluginPageWindowRegistration["open"]>;
	closeRegisteredPageWindow?(source: RegisteredPageWindowSource, target?: PluginSurfaceTarget): void;
	prunePageWindowIntents?(keep: (pluginId: string, windowId: string) => boolean): void;
	style?(url: string, onError: () => void): PluginCleanup;
}

export function pluginViewPath(pluginId: string, viewId: string): string {
	return `/plugins/${encodeURIComponent(pluginId)}/${encodeURIComponent(viewId)}`;
}
export function pluginAssetUrl(info: PluginInfo, path: string): string {
	return `/api/plugins/${encodeURIComponent(info.id)}/assets/${encodeURIComponent(path)}?revision=${encodeURIComponent(info.revision)}`;
}
function message(error: unknown, fallback = "Unknown plugin error"): string {
	try {
		const detail = error instanceof Error ? error.message : String(error);
		return typeof detail === "string" ? detail : fallback;
	} catch { return fallback; }
}

function copyTranscriptEntry({ id, sessionId, kind, author, streaming }: PluginTranscriptEntry): PluginTranscriptEntry {
	return Object.freeze({ id, sessionId, kind, ...(author === undefined ? {} : { author }), streaming });
}

function sameTranscriptEntry(entry: PluginTranscriptEntry, other: PluginTranscriptEntry | undefined): boolean {
	return !!other && entry.id === other.id && entry.sessionId === other.sessionId && entry.kind === other.kind && entry.author === other.author && entry.streaming === other.streaming;
}

function bindBadgeFormatter<T extends (...args: never[]) => unknown>(renderer: object, read: () => T | undefined, name: string): { format?: T; failure?: { error: unknown } } {
	try {
		const format = read();
		if (format === undefined) return {};
		if (typeof format !== "function") throw new TypeError(`${name} must be a function`);
		const bound = format.bind(renderer) as T;
		if (typeof bound !== "function") throw new TypeError(`${name} could not be bound`);
		return { format: bound };
	} catch (error) { return { failure: { error } }; }
}

function validateSettingsSchema(value: unknown): asserts value is import("@/src/core/plugin-ui").PluginSettingsSchema {
	const invalid = (detail: string): never => { throw new Error(`Plugin settings mount must be a function or a valid row schema: ${detail}`); };
	if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray((value as { rows?: unknown }).rows)) invalid("rows must be an array");
	const keys = new Set<string>();
	for (const row of (value as { rows: Record<string, unknown>[] }).rows) {
		if (!row || typeof row !== "object" || typeof row.key !== "string" || !row.key.trim() || keys.has(row.key)) invalid("row keys must be nonempty and unique");
		keys.add(row.key as string);
		if (typeof row.label !== "string" || !row.label.trim() || typeof row.onChange !== "function") invalid("rows need a label and onChange callback");
		if (row.validate !== undefined && typeof row.validate !== "function") invalid("validate must be a function");
		if (row.disabled !== undefined && typeof row.disabled !== "boolean") invalid("disabled must be boolean");
		switch (row.type) {
			case "toggle": if (typeof row.value !== "boolean") invalid("toggle value must be boolean"); break;
			case "text": if (typeof row.value !== "string") invalid("text value must be a string"); break;
			case "dropdown":
				if (typeof row.value !== "string" || !Array.isArray(row.options) || row.options.some(option => !option || typeof option.value !== "string" || typeof option.label !== "string")) invalid("dropdown needs a string value and options");
				break;
			case "number": case "slider":
				if (typeof row.value !== "number" || !Number.isFinite(row.value)) invalid("numeric value must be finite");
				for (const key of ["min", "max", "step"] as const) if (row[key] !== undefined && (typeof row[key] !== "number" || !Number.isFinite(row[key]))) invalid(`${key} must be finite`);
				if (typeof row.min === "number" && typeof row.max === "number" && row.min > row.max) invalid("minimum exceeds maximum");
				if (typeof row.step === "number" && row.step <= 0) invalid("step must be positive");
				break;
			default: invalid("unknown row control type");
		}
	}
}

/** Pure per-window lifecycle owner. No React, polling, or additional SSE source.
 * A lifecycle object IS its activation generation: every async continuation must
 * still own that exact object before registering or publishing anything. */
export class PluginFrontendManager {
	private infos: PluginInfo[] = [];
	private lives = new Map<string, Lifecycle>();
	private teardowns = new Map<string, Promise<void>>();
	private listeners = new Set<() => void>();
	private pending = new Set<string>();
	private cleanupErrors = new Map<string, string>();
	private rendererMounts = new WeakMap<object, Set<() => void>>();
	private submissionPredicateErrors = new WeakMap<object, string>();
	private decoratorMatchErrors = new WeakMap<object, string>();
	private inlineDecoratorRevision = 0;
	private inlineDecoratorListeners = new Set<() => void>();
	private selectionPredicateErrors = new WeakSet<SelectionActionRegistration>();
	private selectionSerial = 0;
	private transcriptEntryStates = new WeakMap<TranscriptEntryActionRegistration, TranscriptEntryActionState>();
	private transcriptEntryPredicateErrors = new WeakSet<TranscriptEntryActionRegistration>();
	private transcriptEntrySerial = 0;
	private requestGeneration = 0;
	private communityOffEpoch = 0;
	private mutations = 0;
	private disposed = false;
	private started = false;
	private shortcutPages = new Map<string, { read: () => PluginPageActionContext | undefined }>();
	private sessionSideChats = new Map<string, { open: (options?: PluginOpenSideChatOptions) => boolean }>();
	private snapshot: PluginSnapshot = { plugins: [], codeBlocks: [], toolRenderers: [], directory: "", conflicts: [], loading: true, refreshing: false };
	constructor(private host: PluginHost) {}
	getSnapshot = () => this.snapshot;
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};
	getInlineDecoratorRevision = () => this.inlineDecoratorRevision;
	subscribeInlineDecorators = (listener: () => void) => {
		this.inlineDecoratorListeners.add(listener);
		return () => { this.inlineDecoratorListeners.delete(listener); };
	};
	private bumpInlineDecoratorRevision() {
		if (this.disposed) return;
		this.inlineDecoratorRevision++;
		for (const listener of [...this.inlineDecoratorListeners]) listener();
	}
	private publish(patch: Partial<PluginSnapshot> = {}) {
		if (this.disposed) return;
		this.snapshot = { ...this.snapshot, ...patch,
			codeBlocks: Object.freeze([...this.lives.values()].flatMap(life => [...life.codeBlocks.values()])),
			toolRenderers: Object.freeze([...this.lives.values()].flatMap(life => [...life.toolRenderers.values()])),
			questionRenderers: Object.freeze([...this.lives.values()].flatMap(life => [...life.questionRenderers.values()])),
			problemRenderers: Object.freeze([...this.lives.values()].flatMap(life => [...life.problemRenderers.values()])),
			concludeRenderers: Object.freeze([...this.lives.values()].flatMap(life => [...life.concludeRenderers.values()])),
			recordViews: Object.freeze([...this.lives.values()].flatMap(life => [...life.recordViews.values()])),
			plugins: this.infos.map(info => {
			const life = this.lives.get(info.id);
			return {
				info, phase: life?.phase ?? (info.enabled ? (info.status === "error" ? "error" : "active") : "disabled"),
				error: life?.error ?? this.cleanupErrors.get(info.id) ?? info.error, views: [...(life?.views.values() ?? [])],
				actions: [...(life?.actions.values() ?? [])], shortcuts: [...(life?.shortcuts ?? [])].map(([actionId, shortcut]) => ({ actionId, shortcut })), placements: [...(life?.placements.values() ?? [])],
				topBarItems: [...(life?.topBarItems.values() ?? [])],
				actionBusy: [...(life?.actionBusy ?? [])], selectionActions: Object.freeze([...(life?.selectionActions.values() ?? [])]),
				transcriptEntryActions: life?.transcriptEntryActions.size ? Object.freeze([...life.transcriptEntryActions.values()]) : undefined,
				settings: life?.settings, busy: this.pending.has(info.id),
			};
		}) };
		for (const listener of [...this.listeners]) listener();
	}
	start() {
		if (this.started || this.disposed) return;
		this.started = true;
		void this.reload();
	}
	private current(life: Lifecycle): boolean {
		return !this.disposed && !life.controller.signal.aborted && this.lives.get(life.id) === life;
	}
	private report(life: Lifecycle, error: unknown) {
		if (!this.current(life)) return;
		life.error = message(error);
		this.publish();
	}
	private registerSavedRenderer<T extends { id: string }>(life: Lifecycle, entries: Map<string, SavedRendererRegistration<T>>, renderer: T, failure?: { error: unknown }): () => void {
		// Optional lookup/binding can run plugin code before we publish the registration.
		if (!this.current(life) || entries.has(renderer.id)) return () => {};
		const isCurrent = () => this.current(life) && entries.get(renderer.id) === registration;
		const report = (error: unknown) => {
			if (!isCurrent()) return;
			const detail = message(error, "");
			// Error coercion can itself unregister this renderer.
			if (isCurrent()) this.report(life, detail.trim() ? `Badge formatter failed: ${detail}` : "Badge formatter failed.");
		};
		const registration: SavedRendererRegistration<T> = Object.freeze({ pluginId: life.id, renderer, isCurrent, report });
		entries.set(renderer.id, registration);
		if (failure) report(failure.error); else this.publish();
		return () => { if (entries.get(renderer.id) === registration) { entries.delete(renderer.id); this.publish(); } };
	}
	private disposeCallback(life: Lifecycle, cleanup: PluginCleanup) {
		const failed = (error: unknown) => {
			// Teardown errors remain visible while a replacement is waiting,
			// but an old orphan must not overwrite a newer active generation.
			const current = this.lives.get(life.id);
			if (this.disposed || (current && current !== life && current.phase !== "loading")) return;
			this.cleanupErrors.set(life.id, message(error)); this.publish();
		};
		try { this.track(life, Promise.resolve(cleanup()).catch(failed)); }
		catch (error) { failed(error); }
	}
	private track(life: Lifecycle, task: Promise<void>) {
		const settled = task.catch(error => this.report(life, error));
		life.tasks.add(settled);
		void settled.then(() => { life.tasks.delete(settled); });
	}
	private addCleanup(life: Lifecycle, cleanup: PluginCleanup): () => void {
		if (!this.current(life)) {
			this.disposeCallback(life, cleanup);
			return () => {};
		}
		life.cleanups.add(cleanup);
		return () => {
			if (life.cleanups.delete(cleanup)) this.disposeCallback(life, cleanup);
		};
	}
	private stop(life: Lifecycle) {
		// Invalidate synchronously BEFORE abort dispatches plugin listeners.
		// An inert activation-error placeholder may be stopped a second time.
		if (this.lives.get(life.id) === life) this.lives.delete(life.id);
		if (life.teardown) return life.teardown;
		life.controller.abort();
		const hadInlineDecorators = life.inlineDecorators.size > 0;
		life.views.clear(); life.sidePanels.clear(); life.pageWindows.clear(); life.actions.clear(); life.placements.clear(); life.topBarItems.clear(); life.actionBusy.clear(); life.settings = undefined;
		life.selectionActions.clear(); life.selectionBusy.clear(); life.transcriptEntryActions.clear();
		life.codeBlocks.clear(); life.toolRenderers.clear(); life.questionRenderers.clear(); life.problemRenderers.clear(); life.concludeRenderers.clear(); life.recordViews.clear(); life.submissionInterceptors.clear();
		life.inlineDecorators.clear();
		life.notifications.clear(); life.events.clear(); life.resyncs.clear();
		if (hadInlineDecorators) this.bumpInlineDecoratorRevision();
		const cleanups = [...life.cleanups].reverse();
		life.cleanups.clear();
		for (const cleanup of cleanups) this.disposeCallback(life, cleanup);
		// Activation may still RETURN a cleanup after abort, and mounts may
		// likewise finish late. Their continuations immediately dispose orphan
		// callbacks and add those promises to this generation's task set.
		const teardown = (async () => {
			await life.activation;
			while (life.tasks.size) await Promise.all([...life.tasks]);
		})();
		life.teardown = teardown;
		this.teardowns.set(life.id, teardown);
		void teardown.then(() => {
			if (this.teardowns.get(life.id) === teardown) this.teardowns.delete(life.id);
		});
		return teardown;
	}
	private async json(url: string, init?: RequestInit): Promise<unknown> {
		const response = await this.host.fetch(url, init);
		const body = await response.json();
		if (!response.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${response.status})`);
		return body;
	}
	private fenceCommunity(confirmed = false) {
		this.communityOffEpoch++;
		this.requestGeneration++;
		if (confirmed) {
			const community = new Set(this.infos.filter(info => info.origin === "community").map(info => info.id));
			this.host.pruneSidePanelIntents?.(pluginId => !community.has(pluginId));
			this.host.prunePageWindowIntents?.(pluginId => !community.has(pluginId));
		}
		this.reconcile(this.infos.map(info => info.origin === "community" ? { ...info, enabled: false, status: "disabled" } : info), false);
		this.publish({ communityEnabled: false });
	}
	async reload(clearError = true) {
		if (this.disposed) return;
		const generation = ++this.requestGeneration;
		try {
			const body = await this.json("/api/plugins") as { plugins: PluginInfo[]; directory: string; conflicts?: { id: string; error: string }[]; communityEnabled?: boolean; communityModeError?: string; catalogUninstallableIds?: string[] };
			if (this.disposed || generation !== this.requestGeneration) return;
			// Off is not ordinary reconciliation: it wins even while a local
			// mutation owns an optimistic row. Never adopt stale enabled rows.
			if (body.communityEnabled === false) this.fenceCommunity(true);
			if (this.mutations) {
				if (body.communityEnabled === false) this.publish({ communityModeError: body.communityModeError });
				return;
			}
			this.reconcile(body.communityEnabled === false ? body.plugins.map(info => info.origin === "community" ? { ...info, enabled: false } : info) : body.plugins);
			this.publish({ directory: body.directory, conflicts: body.conflicts ?? [], communityEnabled: body.communityEnabled === true, communityModeError: body.communityModeError, catalogUninstallableIds: body.catalogUninstallableIds ?? [], loading: false, ...(clearError ? { error: undefined } : {}) });
		} catch (error) {
			if (generation === this.requestGeneration) this.publish({ loading: false, error: message(error) });
		}
	}
	/** Also the test seam for server-truth lifecycle transitions. */
	reconcile(infos: PluginInfo[], confirmed = true) {
		if (this.disposed) return;
		this.infos = infos;
		if (confirmed) {
			const enabled = new Set(infos.filter(info => info.enabled && !(info.status === "active" && info.manifest && !info.manifest.main)).map(info => info.id));
			this.host.pruneSidePanelIntents?.(pluginId => enabled.has(pluginId));
			this.host.prunePageWindowIntents?.(pluginId => enabled.has(pluginId));
		}
		for (const life of [...this.lives.values()]) {
			const info = infos.find(item => item.id === life.id);
			if (!info?.enabled || info.status !== "active" || !info.manifest?.main || info.revision !== life.revision) this.stop(life);
		}
		for (const info of infos) {
			if (!info.enabled || info.status !== "active" || !info.manifest?.main || this.lives.has(info.id)) continue;
			const life: Lifecycle = {
				id: info.id, revision: info.revision, controller: new AbortController(), cleanups: new Set(),
				activation: Promise.resolve(), tasks: new Set(),
				views: new Map(), inlineDecorators: new Map(), sidePanels: new Map(), pageWindows: new Map(), actions: new Map(), shortcuts: new Map(), placements: new Map(), topBarItems: new Map(), actionBusy: new Set(),
				selectionActions: new Map(), selectionBusy: new Set(), transcriptEntryActions: new Map(),
				codeBlocks: new Map(), toolRenderers: new Map(), questionRenderers: new Map(), problemRenderers: new Map(), concludeRenderers: new Map(), recordViews: new Map(), submissionInterceptors: new Map(),
				notifications: new Set(), events: new Set(), resyncs: new Set(), phase: "loading",
			};
			this.cleanupErrors.delete(info.id);
			this.lives.set(info.id, life);
			const previousTeardown = this.teardowns.get(info.id);
			// Store the task before executing ANY plugin code (even styles can
			// throw). Serialization is per package, never a window-wide queue.
			life.activation = Promise.resolve().then(async () => {
				await previousTeardown;
				if (!this.current(life)) return;
				await this.activate(info, life);
			});
		}
		this.publish();
	}
	private async activate(info: PluginInfo, life: Lifecycle) {
		const manifest = info.manifest!;
		const register = <T extends PluginView | PluginAction>(map: Map<string, T>, item: T, callback: "mount" | "run") => {
			if (!this.current(life)) return () => {};
			if (!item || typeof item.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(item.id)) {
				throw new Error("Plugin registration id must be a route-safe string of 1–128 characters, starting with a letter or number");
			}
			if (typeof item.name !== "string" || !item.name.trim()) throw new Error("Plugin registration name must be a nonempty string");
			const handler = callback === "mount" ? (item as PluginView).mount : (item as PluginAction).run;
			if (typeof handler !== "function") throw new Error(`Plugin registration ${callback} must be a function`);
			if (callback === "run") {
				const action = item as PluginAction;
				if (action.icon !== undefined && !isValidPluginSvgIcon(action.icon)) throw new Error("Plugin action icon must be safe inline SVG markup");
				if (action.disabled !== undefined && typeof action.disabled !== "boolean" && typeof action.disabled !== "function") throw new Error("Plugin action disabled must be boolean or a predicate");
			}
			if (map.has(item.id)) throw new Error(`Duplicate plugin registration: ${item.id}`);
			if (callback === "run" && (item as PluginAction).shortcut !== undefined) life.shortcuts.set(item.id, preparePluginShortcut((item as PluginAction).shortcut));
			map.set(item.id, item); this.publish();
			let registered = true;
			return () => {
				if (!registered) return;
				registered = false;
				if (map.get(item.id) === item) { map.delete(item.id); if (callback === "run") life.shortcuts.delete(item.id); this.publish(); }
			};
		};
		const rejectRenderer = (text: string): never => {
			const error = new Error(text);
			this.report(life, error);
			throw error;
		};
		const registerRenderer = <T extends PluginCodeBlockRenderer | PluginToolRenderer>(
			map: Map<string, PluginRendererRegistration<T>>, renderer: T, kind: "language" | "toolName",
		) => {
			if (!this.current(life)) return () => {};
			const key = renderer && (kind === "language" ? (renderer as PluginCodeBlockRenderer).language : (renderer as PluginToolRenderer).toolName);
			if (typeof key !== "string" || !key.trim()) rejectRenderer(`Plugin renderer ${kind} must be a nonempty string`);
			if (typeof renderer.mount !== "function") rejectRenderer("Plugin renderer mount must be a function");
			const reserved = kind === "language" ? this.host.reservedCodeBlockLanguages : this.host.reservedToolNames;
			if (reserved?.includes(key)) rejectRenderer(`Plugin renderer ${kind} is reserved by the host: ${key}`);
			const existing = kind === "language" ? this.getCodeBlock(key) : this.getToolRenderer(key);
			if (existing) rejectRenderer(`Duplicate plugin renderer ${kind}: ${key}`);
			// Snapshot the key/callback without losing class-method receivers.
			const presentation = kind === "toolName" ? (renderer as PluginToolRenderer).backgroundPresentation : undefined;
			if (presentation !== undefined && !["collapsed", "card", "plain"].includes(presentation)) rejectRenderer("Invalid plugin worker result presentation");
			const ownedRenderer = Object.freeze({ [kind]: key, mount: renderer.mount.bind(renderer), ...(presentation ? { backgroundPresentation: presentation } : {}) }) as unknown as T;
			const registration: PluginRendererRegistration<T> = Object.freeze({ pluginId: life.id, renderer: ownedRenderer });
			const mounts = new Set<() => void>();
			this.rendererMounts.set(registration, mounts);
			map.set(key, registration); this.publish();
			let registered = true;
			return () => {
				if (!registered) return;
				registered = false;
				if (map.get(key) === registration) map.delete(key);
				for (const off of [...mounts]) off();
				this.publish();
			};
		};
		const listen = <T>(set: Set<T>, listener: T) => {
			if (!this.current(life)) return () => {};
			set.add(listener);
			return () => { set.delete(listener); };
		};
		const registerSettings = ((settings: PluginSettingsRegistration) => {
			if (!this.current(life)) return typeof settings === "function" ? () => {} : { update() {}, dispose() {} };
			if (typeof settings !== "function") validateSettingsSchema(settings);
			if (life.settings) throw new Error("Plugin settings are already registered");
			let owned = settings;
			life.settings = owned; this.publish();
			let registered = true;
			const dispose = () => {
				if (!registered) return;
				registered = false;
				if (life.settings === owned) { life.settings = undefined; this.publish(); }
			};
			if (typeof settings === "function") return dispose;
			return {
				update: (next: Partial<import("@/src/core/plugin-ui").PluginSettingsSchema>) => {
					if (!registered || !this.current(life) || life.settings !== owned) return;
					const schema = { ...owned, ...next };
					validateSettingsSchema(schema);
					owned = schema; life.settings = schema; this.publish();
				},
				dispose,
			};
		}) as PluginFrontendContext["registerSettings"];
		const ownedEditorMount = <Props extends { signal: AbortSignal }, Result>(mount: (container: HTMLElement, props: Props) => Result) =>
			(container: HTMLElement, props: Props): Result => {
				const unbind = bindPluginContentScope(container, props.signal, life.controller.signal, false);
				props.signal.addEventListener("abort", unbind, { once: true });
				return mount(container, props);
			};
		const thisManager = this;
		let ui: import("@/src/core/plugin-ui").PluginUi | undefined;
		const context: PluginFrontendContext = {
			manifest, signal: life.controller.signal,
			cleanup: cleanup => { this.addCleanup(life, cleanup); },
			registerView: view => register(life.views, view, "mount"),
			registerRecordView: view => {
				if (!this.current(life)) return () => {};
				if (!view || typeof view.recordKind !== "string" || !PLUGIN_KIND_LOCAL_ID_PATTERN.test(view.recordKind)) throw new Error("Plugin record view recordKind must be one of this plugin's record kind ids");
				if (typeof view.mount !== "function") throw new Error("Plugin record view mount must be a function");
				if (life.recordViews.has(view.recordKind)) throw new Error(`Duplicate plugin record view: ${view.recordKind}`);
				const registration: RecordViewRegistration = Object.freeze({ pluginId: life.id, recordKindId: `${life.id}:${view.recordKind}`, mount: view.mount.bind(view) });
				life.recordViews.set(view.recordKind, registration); this.publish();
				return () => { if (life.recordViews.get(view.recordKind) === registration) { life.recordViews.delete(view.recordKind); this.publish(); } };
			},
			registerSidePanel: (panel: PluginRegisteredSidePanel) => {
				const inert = { dispose() {} };
				if (!this.current(life)) return { open: () => inert, dispose() {} };
				if (!panel || typeof panel.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(panel.id) ||
					typeof panel.title !== "string" || !panel.title.trim() || typeof panel.mount !== "function") throw new Error("Invalid side panel registration: requires a route-safe ID, nonblank title and mount function");
				const { id, title } = panel;
				if (life.sidePanels.has(id)) throw new Error(`Duplicate side panel registration: ${id}`);
				const mount = panel.mount.bind(panel);
				const controller = new AbortController();
				const abort = () => controller.abort();
				life.controller.signal.addEventListener("abort", abort, { once: true });
				const current = () => this.current(life) && !controller.signal.aborted && life.sidePanels.get(id) === source;
				const source: RegisteredSidePanelSource = Object.freeze({ pluginId: life.id, id, title, signal: controller.signal,
					mount: (container: HTMLElement, readContext: (signal: AbortSignal) => PluginSidePanelContext | undefined, onError: (error: string) => void) => {
						if (!current()) return () => {};
						const off = this.mount(life.id, (child, signal) => {
							if (!current() || signal.aborted) return;
							const context = readContext(signal);
							if (!context) throw new Error("Side panel view is no longer available");
							return mount(child, context);
						}, container, onError);
						return off;
					},
				});
				life.sidePanels.set(id, source); this.publish();
				return {
					open: target => {
						if (!current()) return inert;
						if (!this.host.openRegisteredSidePanel) throw new Error("Registered side panel host is unavailable");
						return this.host.openRegisteredSidePanel(source, target);
					},
					dispose: () => {
						if (!current()) return;
						life.sidePanels.delete(id); controller.abort();
						life.controller.signal.removeEventListener("abort", abort);
						this.host.pruneSidePanelIntents?.((pluginId, panelId) => pluginId !== life.id || panelId !== id);
						this.publish();
					},
				};
			},
			registerPageWindow: (window: PluginRegisteredPageWindow) => {
				const inert = { dispose() {} };
				if (!this.current(life)) return { open: () => inert, close() {}, dispose() {} };
				if (!window || typeof window !== "object") throw new Error("Invalid plugin page window registration");
				const { id, title, presentation = "floating", background, dockable = false, mount } = window;
				if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new Error("Plugin page window needs a stable route-safe id");
				if (typeof title !== "string" || !title.trim() || typeof mount !== "function" ||
					(presentation !== "floating" && presentation !== "surface") || typeof dockable !== "boolean") throw new Error("Invalid plugin page window registration");
				if (background !== undefined && background !== "dimmed" && background !== "opaque") throw new Error("Invalid plugin page window background");
				if (life.pageWindows.has(id)) throw new Error(`Duplicate plugin page window: ${id}`);
				const controller = new AbortController();
				const source: RegisteredPageWindowSource = Object.freeze({
					pluginId: info.id, id, title, presentation, background, dockable, signal: AbortSignal.any([controller.signal, life.controller.signal]),
					report: error => this.report(life, error),
					mount: (container, readContext, onError) => this.mount(info.id, (child, signal) => {
						if (source.signal.aborted) return;
						const context = readContext(signal);
						if (!context) throw new Error("Page window view is no longer available");
						return mount.call(window, child, context);
					}, container, onError),
				} satisfies RegisteredPageWindowSource);
				const current = () => this.current(life) && !source.signal.aborted && life.pageWindows.get(id) === source;
				life.pageWindows.set(id, source); this.publish();
				return Object.freeze({
					open: (target?: PluginSurfaceTarget) => {
						if (!current()) return inert;
						if (!this.host.openRegisteredPageWindow) throw new Error("No page window host is available");
						return this.host.openRegisteredPageWindow(source, target);
					},
					close: (target?: PluginSurfaceTarget) => {
						if (!current()) return;
						if (!this.host.closeRegisteredPageWindow) throw new Error("No page window host is available");
						this.host.closeRegisteredPageWindow(source, target);
					},
					dispose: () => {
						if (!current()) return;
						life.pageWindows.delete(id);
						// Abort listeners can register and open the same ID synchronously.
						// Forget only the retired generation's layout, before they run.
						try { this.host.prunePageWindowIntents?.((pluginId, windowId) => pluginId !== info.id || windowId !== id); }
						finally { controller.abort(); this.publish(); }
					},
				});
			},
			registerAction: action => register(life.actions, action, "run"),
			placeAction: placement => {
				if (!this.current(life)) return () => {};
				if (!placement || typeof placement.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(placement.id)) throw new Error("Plugin placement id must be a route-safe string");
				if (!life.actions.has(placement.actionId)) throw new Error("Plugin placement must reference a registered action");
				if (!["top-bar", "sidebar", "graph"].includes(placement.location)) throw new Error("Unknown plugin action placement");
				if (placement.location === "top-bar") {
					if (placement.iconOnly !== undefined && typeof placement.iconOnly !== "boolean") throw new Error("Plugin top-bar placement iconOnly must be a boolean");
					if (placement.sessions !== undefined && (!Array.isArray(placement.sessions) || placement.sessions.some(kind => !isPluginSessionShape(kind)))) throw new Error("Invalid plugin top-bar session targets");
					if (placement.sessionKindIds !== undefined && (!Array.isArray(placement.sessionKindIds) || !placement.sessionKindIds.every(isSessionKindId))) throw new Error("Invalid plugin top-bar session kind targets");
					if (placement.views !== undefined && (!Array.isArray(placement.views) || placement.views.some(id => typeof id !== "string" || !id))) throw new Error("Invalid plugin top-bar view targets");
					if (!placement.sessions?.length && !placement.sessionKindIds?.length && !placement.views?.length) throw new Error("Plugin top-bar placement requires explicit session or view targets");
				}
				if (life.placements.has(placement.id)) throw new Error(`Duplicate plugin placement: ${placement.id}`);
				const owned = Object.freeze({ ...placement, ...(placement.location === "top-bar" ? {
					...(placement.sessions ? { sessions: [...placement.sessions] } : {}), ...(placement.sessionKindIds ? { sessionKindIds: [...placement.sessionKindIds] } : {}),
					...(placement.views ? { views: [...placement.views] } : {}),
				} : {}) });
				life.placements.set(owned.id, owned); this.publish();
				return () => { if (life.placements.get(owned.id) === owned) { life.placements.delete(owned.id); this.publish(); } };
			},
			registerTopBarItem: item => {
				if (!this.current(life)) return () => {};
				if (!item || typeof item.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(item.id) ||
					typeof item.label !== "string" || !item.label.trim() || typeof item.mount !== "function" ||
					!Number.isFinite(item.width) || item.width <= 0 || item.width > 192) {
					throw new Error("Invalid top-bar item: requires a route-safe ID, nonblank label, mount function and width in (0, 192]");
				}
				if (item.sessions !== undefined && (!Array.isArray(item.sessions) || item.sessions.some(kind => !isPluginSessionShape(kind))) ||
					item.views !== undefined && (!Array.isArray(item.views) || item.views.some(id => typeof id !== "string" || !id)) ||
					!item.sessions?.length && !item.views?.length) throw new Error("Top-bar item requires explicit session or own view targets");
				const { id, label, width } = item;
				if (life.topBarItems.has(id)) throw new Error(`Duplicate top-bar item: ${id}`);
				const mount = item.mount.bind(item);
				const mounts = new Set<() => void>();
				const current = () => this.current(life) && life.topBarItems.get(id) === source;
				const source: RegisteredTopBarItem = Object.freeze({ pluginId: life.id, key: `${life.id}/${id}`, label, width,
					sessions: Object.freeze([...(item.sessions ?? [])]), views: Object.freeze([...(item.views ?? [])]),
					mount: (container: HTMLElement, page: TopBarPage, readContext: PluginTopBarMountContext["readContext"], onError: (error: string) => void) => {
						if (!current() || page.signal.aborted) return () => {};
						const off = this.mount(life.id, (child, signal) => {
							if (!current() || signal.aborted || page.signal.aborted) return;
							const unbind = bindPluginContentScope(child, signal, life.controller.signal);
							signal.addEventListener("abort", unbind, { once: true });
							return mount(child, Object.freeze({ signal, surfaceTarget: page.target,
								readContext: () => !signal.aborted && !page.signal.aborted && current() ? readContext() : undefined }));
						}, container, onError);
						const release = () => { mounts.delete(release); page.signal.removeEventListener("abort", release); off(); };
						mounts.add(release);
						page.signal.addEventListener("abort", release, { once: true });
						return release;
					},
				});
				life.topBarItems.set(id, source); this.publish();
				return () => {
					if (life.topBarItems.get(id) !== source) return;
					life.topBarItems.delete(id);
					for (const off of [...mounts]) off();
					this.publish();
				};
			},
			refreshActions: () => { if (this.current(life)) this.publish(); },
			registerSelectionAction: action => this.registerSelectionAction(life, action),
			registerTranscriptEntryAction: action => this.registerTranscriptEntryAction(life, action),
			refreshSubmissions: () => { if (this.current(life)) this.publish(); },
			registerSubmissionInterceptor: (definition: PluginSubmissionInterceptor) => {
				if (!this.current(life)) return () => {};
				const validated = preparePluginSubmissionInterceptor(definition);
				const interceptor = Object.freeze({ ...validated, intercept: definition.intercept.bind(definition), ...(definition.hasPendingInput ? { hasPendingInput: definition.hasPendingInput.bind(definition) } : {}) });
				if (life.submissionInterceptors.has(interceptor.id)) throw new Error(`Duplicate submission interceptor: ${interceptor.id}`);
				const controller = new AbortController();
				const abort = () => controller.abort();
				life.controller.signal.addEventListener("abort", abort, { once: true });
				const registration: SubmissionInterceptorRegistration = Object.freeze({ pluginId: life.id, pluginName: manifest.name, interceptor, signal: controller.signal,
					isCurrent: () => this.current(life) && life.submissionInterceptors.get(interceptor.id) === registration,
					report: (error: unknown) => this.report(life, error),
				});
				life.submissionInterceptors.set(interceptor.id, registration); this.publish();
				return () => {
					if (life.submissionInterceptors.get(interceptor.id) !== registration) return;
					life.submissionInterceptors.delete(interceptor.id); controller.abort();
					life.controller.signal.removeEventListener("abort", abort); this.publish();
				};
			},
			get ui() {
				if (!ui) {
					if (!thisManager.host.createUi) throw new Error("Plugin UI host is unavailable");
					ui = thisManager.host.createUi({ signal: life.controller.signal, pluginId: life.id, onError: error => thisManager.report(life, error) });
				}
				return ui;
			},
			registerCodeBlock: renderer => registerRenderer(life.codeBlocks, renderer, "language"),
			registerToolRenderer: renderer => registerRenderer(life.toolRenderers, renderer, "toolName"),
			registerQuestionRenderer: renderer => {
				if (!this.current(life)) return () => {};
				if (!renderer || typeof renderer.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(renderer.id)) rejectRenderer("Invalid question renderer id");
				if (!Array.isArray(renderer.supportedContractVersions) || !renderer.supportedContractVersions.length || renderer.supportedContractVersions.some(v => !Number.isSafeInteger(v) || v < 1) || new Set(renderer.supportedContractVersions).size !== renderer.supportedContractVersions.length) rejectRenderer("Invalid question renderer contract versions");
				if (typeof renderer.mountAnswerEditor !== "function" || (renderer.mountQuestion !== undefined && typeof renderer.mountQuestion !== "function") || (renderer.mountAnswered !== undefined && typeof renderer.mountAnswered !== "function")) rejectRenderer("Invalid question renderer mount");
				if (renderer.availability !== undefined && renderer.availability !== "selected") rejectRenderer("Invalid question renderer availability");
				if (life.questionRenderers.has(renderer.id)) rejectRenderer(`Duplicate question renderer: ${renderer.id}`);
				const bound: QuestionRendererRegistration["renderer"] = renderer;
				const { format, failure } = bindBadgeFormatter(renderer, () => renderer.formatGradingBadge, "formatGradingBadge");
				const owned = Object.freeze({ id: bound.id, ...(bound.availability ? { availability: bound.availability } : {}),
					supportedContractVersions: Object.freeze([...bound.supportedContractVersions]) as unknown as number[],
					mountAnswerEditor: ownedEditorMount(bound.mountAnswerEditor.bind(bound)),
					...(bound.mountQuestion ? { mountQuestion: bound.mountQuestion.bind(bound) } : {}),
					...(bound.mountAnswered ? { mountAnswered: bound.mountAnswered.bind(bound) } : {}),
					...(format ? { formatGradingBadge: format } : {}) });
				return this.registerSavedRenderer(life, life.questionRenderers, owned, failure);
			},
			registerProblemRenderer: (renderer: HostProblemRenderer) => {
				if (!this.current(life)) return () => {};
				if (!renderer || typeof renderer.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(renderer.id)) rejectRenderer("Invalid problem renderer id");
				if (!Array.isArray(renderer.supportedContractVersions) || !renderer.supportedContractVersions.length || renderer.supportedContractVersions.some(v => !Number.isSafeInteger(v) || v < 1) || new Set(renderer.supportedContractVersions).size !== renderer.supportedContractVersions.length) rejectRenderer("Invalid problem renderer contract versions");
				if (typeof renderer.mountSubmissionEditor !== "function" || (renderer.mountSubmitted !== undefined && typeof renderer.mountSubmitted !== "function")) rejectRenderer("Invalid problem renderer mount");
				if (life.problemRenderers.has(renderer.id)) rejectRenderer(`Duplicate problem renderer: ${renderer.id}`);
				if (renderer.availability !== undefined && renderer.availability !== "selected") rejectRenderer("Invalid problem renderer availability");
				const { format, failure } = bindBadgeFormatter(renderer, () => renderer.formatProcessingBadge, "formatProcessingBadge");
				const owned = Object.freeze({ id: renderer.id, ...(renderer.availability ? { availability: renderer.availability } : {}),
					supportedContractVersions: Object.freeze([...renderer.supportedContractVersions]) as unknown as number[],
					mountSubmissionEditor: ownedEditorMount(renderer.mountSubmissionEditor.bind(renderer)),
					...(renderer.mountSubmitted ? { mountSubmitted: renderer.mountSubmitted.bind(renderer) } : {}),
					...(format ? { formatProcessingBadge: format } : {}) });
				return this.registerSavedRenderer(life, life.problemRenderers, owned, failure);
			},
			registerConcludeRenderer: <P, C>(registration: PluginConcludeRenderer<P, C>) => {
				// Runtime dispatch also checks owner/type/version before passing canonical data.
				const renderer = registration as unknown as PluginConcludeRenderer;
				if (!this.current(life)) return () => {};
				if (!renderer || typeof renderer.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(renderer.id)) rejectRenderer("Invalid conclusion renderer id");
				if (!Array.isArray(renderer.supportedContractVersions) || !renderer.supportedContractVersions.length || renderer.supportedContractVersions.some(v => !Number.isSafeInteger(v) || v < 1) || new Set(renderer.supportedContractVersions).size !== renderer.supportedContractVersions.length) rejectRenderer("Invalid conclusion renderer contract versions");
				if (renderer.mountConcluded !== undefined && typeof renderer.mountConcluded !== "function") rejectRenderer("Invalid conclusion renderer mount");
				if (life.concludeRenderers.has(renderer.id)) rejectRenderer(`Duplicate conclusion renderer: ${renderer.id}`);
				const { format, failure } = bindBadgeFormatter(renderer, () => renderer.formatConclusionBadge, "formatConclusionBadge");
				const owned = Object.freeze({ id: renderer.id, supportedContractVersions: Object.freeze([...renderer.supportedContractVersions]) as unknown as number[],
					...(renderer.mountConcluded ? { mountConcluded: renderer.mountConcluded.bind(renderer) } : {}),
					...(format ? { formatConclusionBadge: format } : {}) });
				return this.registerSavedRenderer(life, life.concludeRenderers, owned, failure);
			},
			registerInlineDecorator: (decorator: PluginInlineDecorator) => {
				if (!this.current(life)) return () => {};
				if (!decorator || typeof decorator.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(decorator.id)) {
					throw new Error("Plugin inline decorator id must be a route-safe string of 1–128 characters, starting with a letter or number");
				}
				if (typeof decorator.match !== "function") throw new Error("Plugin inline decorator match must be a function");
				for (const hook of ["onEnter", "onLeave", "onActivate"] as const) {
					if (decorator[hook] !== undefined && typeof decorator[hook] !== "function") {
						throw new Error(`Plugin inline decorator ${hook} must be a function`);
					}
				}
				let scopes: readonly PluginInlineDecoratorScope[] = DEFAULT_INLINE_DECORATOR_SCOPES;
				if (decorator.scopes !== undefined) {
					if (!Array.isArray(decorator.scopes) || decorator.scopes.length === 0 || decorator.scopes.some(scope => !isInlineDecoratorScope(scope))) {
						throw new Error("Plugin inline decorator scopes must be a nonempty array of valid rendering scopes");
					}
					scopes = Object.freeze([...new Set(decorator.scopes)]);
				}
				if (life.inlineDecorators.has(decorator.id)) throw new Error(`Duplicate plugin inline decorator: ${decorator.id}`);
				const ownedDecorator: PluginInlineDecorator = Object.freeze({
					id: decorator.id,
					scopes,
					match: decorator.match.bind(decorator),
					...(decorator.onEnter ? { onEnter: decorator.onEnter.bind(decorator) } : {}),
					...(decorator.onLeave ? { onLeave: decorator.onLeave.bind(decorator) } : {}),
					...(decorator.onActivate ? { onActivate: decorator.onActivate.bind(decorator) } : {}),
				});
				const entry: InlineDecoratorEntry = Object.freeze({
					qualifiedId: `${life.id}/${decorator.id}`,
					pluginId: life.id,
					decorator: ownedDecorator,
					scopes,
					reportError: (error: unknown) => {
						const text = message(error);
						if (this.decoratorMatchErrors.get(entry) === text) return;
						this.decoratorMatchErrors.set(entry, text);
						queueMicrotask(() => {
							if (this.current(life) && life.inlineDecorators.get(ownedDecorator.id) === entry) this.report(life, error);
						});
					},
				});
				life.inlineDecorators.set(ownedDecorator.id, entry);
				this.bumpInlineDecoratorRevision();
				let registered = true;
				return () => {
					if (!registered) return;
					registered = false;
					if (life.inlineDecorators.get(ownedDecorator.id) === entry) {
						life.inlineDecorators.delete(ownedDecorator.id);
						this.bumpInlineDecoratorRevision();
					}
				};
			},
			refreshInlineDecorators: () => {
				if (this.current(life)) this.bumpInlineDecoratorRevision();
			},
			registerSettings,
			call: async <T>(operation: string, input?: unknown) => {
				if (!this.current(life)) throw new Error("Plugin is no longer active");
				const body = await this.json(`/api/plugins/${encodeURIComponent(info.id)}/call`, {
					method: "POST", headers: { "content-type": "application/json" },
					body: JSON.stringify({ operation, ...(input === undefined ? {} : { input }) }), signal: life.controller.signal,
				}) as { result: T };
				if (!this.current(life)) throw new Error("Plugin is no longer active");
				return body.result;
			},
			documents: {
				toMarkdown: async (file, options) => {
					const signal = options?.signal ? AbortSignal.any([life.controller.signal, options.signal]) : life.controller.signal;
					const requireCurrent = () => {
						if (!this.current(life)) throw new Error("Plugin is no longer active");
						signal.throwIfAborted();
					};
					requireCurrent();
					if (!(file instanceof File)) throw new TypeError("Document conversion requires a File");
					const form = new FormData(); form.append("file", file);
					try {
						const result = await this.json(`/api/plugins/${encodeURIComponent(info.id)}/documents/markdown`, {
							method: "POST", body: form, signal,
						}) as Awaited<ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>>;
						requireCurrent();
						return result;
					} catch (error) { requireCurrent(); throw error; }
				},
			},
			onNotification: listener => listen(life.notifications, listener),
			onAppEvent: listener => listen(life.events, listener),
			onResync: listener => listen(life.resyncs, listener),
			app: {
				pathname: () => this.host.pathname(),
				openHome: () => { if (this.current(life)) this.host.navigate("/"); },
				openSession: id => { if (this.current(life)) this.host.navigate(`/chat/${encodeURIComponent(id)}`); },
				openView: id => { if (this.current(life)) this.host.navigate(pluginViewPath(info.id, id)); },
				openSettings: () => { if (this.current(life)) this.host.openSettings?.(info.id); },
				openSideChat: (options?: PluginOpenSideChatOptions): boolean => {
					if (!this.current(life)) return false;
					const handler = this.sessionSideChats.get(this.host.pathname());
					if (!handler) return false;
					try { return handler.open(options) === true; }
					catch { return false; }
				},
			},
		};
		try {
			if (manifest.styles && this.host.style) {
				this.addCleanup(life, this.host.style(pluginAssetUrl(info, manifest.styles), () => this.report(life, new Error("Plugin stylesheet could not be loaded"))));
			}
			const frontend = await this.host.importModule(pluginAssetUrl(info, manifest.main!));
			if (!this.current(life)) return;
			if (typeof frontend.activate !== "function") throw new Error("Plugin frontend must export activate(context)");
			const cleanup = await frontend.activate(context);
			if (typeof cleanup === "function") this.addCleanup(life, cleanup);
			if (!this.current(life)) return;
			life.phase = "active";
			const registered = new Set(life.sidePanels.keys());
			this.host.pruneSidePanelIntents?.((pluginId, panelId) => pluginId !== life.id || registered.has(panelId));
			const windows = new Set(life.pageWindows.keys());
			this.host.prunePageWindowIntents?.((pluginId, windowId) => pluginId !== life.id || windows.has(windowId));
			this.publish();
		} catch (error) {
			if (!this.current(life)) return;
			// A failed activation is not retried on every SSE/refetch. Keep an
			// inert error generation until explicitly disabled or revised.
			this.stop(life);
			life.phase = "error"; life.error = message(error);
			this.lives.set(life.id, life); this.publish();
		}
	}
	async setEnabled(id: string, enabled: boolean) {
		if (this.disposed || this.pending.has(id)) return;
		this.pending.add(id); this.mutations++; this.requestGeneration++;
		if (!enabled) this.reconcile(this.infos.map(info => info.id === id ? { ...info, enabled: false, status: "disabled" } : info), false);
		this.publish({ error: undefined });
		try {
			await this.json(`/api/plugins/${encodeURIComponent(id)}`, {
				method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }),
			});
			if (!enabled) {
				this.host.pruneSidePanelIntents?.(pluginId => pluginId !== id);
				this.host.prunePageWindowIntents?.(pluginId => pluginId !== id);
			}
		} catch (error) { this.publish({ error: message(error) }); }
		finally {
			this.requestGeneration++; this.pending.delete(id); this.mutations--;
			this.publish(); await this.reload(false);
		}
	}
	async setCommunityEnabled(enabled: boolean) {
		if (this.disposed || this.snapshot.communityChanging || (enabled && this.mutations)) return;
		this.mutations++; this.requestGeneration++;
		if (!enabled) this.fenceCommunity();
		const offEpoch = this.communityOffEpoch;
		this.publish({ communityChanging: true, error: undefined });
		try {
			const body = await this.json("/api/plugins", {
				method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }),
			}) as { communityEnabled: boolean };
			if (body.communityEnabled === false) this.fenceCommunity(true);
			else if (offEpoch === this.communityOffEpoch) this.publish({ communityEnabled: true });
		} catch (error) { this.publish({ error: message(error) }); }
		finally {
			this.requestGeneration++; this.mutations--;
			// Off must be actionable as soon as opt-in is acknowledged, not
			// after a truth reload or completion of any plugin activation.
			this.publish({ communityChanging: false });
			await this.reload(false);
		}
	}
	async installFromCatalog({ listing, release, action }: CommunityOffer) {
		if (this.disposed || !this.snapshot.communityEnabled || this.snapshot.communityChanging || !release || !action || this.snapshot.catalogOperation?.phase === "pending") return;
		const { id, name } = listing;
		// Owned by this window, not by Browse. Dismissing the dialog neither
		// cancels the request nor claims to undo a completed publication.
		this.publish({ catalogOperation: { id, phase: "pending", message: `${action === "Update" ? "Updating" : "Installing"} ${name}…` } });
		try {
			const { restartRequired } = await this.json(`/api/plugin-catalog/${encodeURIComponent(id)}`, {
				method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, sha256: release.sha256 }),
			}) as { restartRequired: boolean };
			this.publish({ catalogOperation: { id, phase: "success", message: restartRequired
				? `${name} was updated and is off. Restart LearnHarness before enabling it.`
				: `${name} was installed and is off. Enable it from Installed if you trust it.` } });
			await this.reload(false);
		} catch (error) {
			this.publish({ catalogOperation: { id, phase: "error", message: `Could not ${action.toLowerCase()} ${name}: ${message(error)}` } });
		}
	}
	async uninstallFromCatalog(info: PluginInfo) {
		const { id, repository, revision } = info;
		if (this.disposed || !this.snapshot.communityEnabled || this.snapshot.communityChanging || !repository || !this.snapshot.catalogUninstallableIds?.includes(id) || this.snapshot.catalogOperation?.phase === "pending" || this.pending.has(id)) return;
		const name = info.manifest?.name ?? id;
		this.publish({ catalogOperation: { id, phase: "pending", message: `Uninstalling ${name}…` } });
		try {
			await this.json(`/api/plugin-catalog/${encodeURIComponent(id)}`, {
				method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ repository, revision }),
			});
			this.host.pruneSidePanelIntents?.(pluginId => pluginId !== id);
			this.host.prunePageWindowIntents?.(pluginId => pluginId !== id);
			this.publish({ catalogOperation: { id, phase: "success", message: `${name} was uninstalled. Its saved data was kept.` } });
			await this.reload(false);
		} catch (error) {
			this.publish({ catalogOperation: { id, phase: "error", message: `Could not uninstall ${name}: ${message(error)}` } });
		}
	}
	async refresh() {
		if (this.disposed || this.snapshot.refreshing || this.mutations) return;
		this.mutations++; this.requestGeneration++;
		this.publish({ refreshing: true, error: undefined });
		try { await this.json("/api/plugins", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "refresh" }) }); }
		catch (error) { this.publish({ error: message(error) }); }
		finally {
			this.requestGeneration++; this.mutations--; this.publish({ refreshing: false }); await this.reload(false);
		}
	}
	private deliver<T>(life: Lifecycle, listeners: Set<(event: T) => void>, event: T) {
		for (const listener of [...listeners]) {
			if (!this.current(life)) break;
			try { void Promise.resolve(listener(event)).catch(error => this.report(life, error)); }
			catch (error) { this.report(life, error); }
		}
	}
	notify(event: PluginNotification) {
		const life = this.lives.get(event.pluginId);
		if (life) this.deliver(life, life.notifications, event);
	}
	appEvent(event: ServerEvent) {
		// Plugin messages have their own scoped channel, not a second delivery
		// through onAppEvent (nor a cross-plugin notification leak).
		if (event.type === "plugin-message") return;
		if (event.type === "plugins-changed") {
			if (event.communityEnabled === false) this.fenceCommunity(true);
			void this.reload(false);
		}
		for (const life of this.lives.values()) this.deliver(life, life.events, event);
	}
	resync() {
		void this.reload();
		for (const life of this.lives.values()) {
			for (const listener of [...life.resyncs]) {
				if (!this.current(life)) break;
				try { void Promise.resolve(listener()).catch(error => this.report(life, error)); }
				catch (error) { this.report(life, error); }
			}
		}
	}
	/** Route-keyed readers cannot expose retained/hidden pages or stale cleanup. */
	registerShortcutPage(pathname: string, read: () => PluginPageActionContext | undefined) {
		const entry = { read };
		this.shortcutPages.set(pathname, entry);
		return () => { if (this.shortcutPages.get(pathname) === entry) this.shortcutPages.delete(pathname); };
	}
	/** Route-keyed side-chat opener bound strictly by an active session page. */
	registerSessionSideChat(pathname: string, open: (options?: PluginOpenSideChatOptions) => boolean) {
		const entry = { open };
		this.sessionSideChats.set(pathname, entry);
		return () => { if (this.sessionSideChats.get(pathname) === entry) this.sessionSideChats.delete(pathname); };
	}
	getInlineDecorators(scope: PluginInlineDecoratorScope): readonly InlineDecoratorEntry[] {
		const out: InlineDecoratorEntry[] = [];
		for (const life of this.lives.values()) {
			if (!this.current(life)) continue;
			for (const entry of life.inlineDecorators.values()) {
				if (entry.scopes.includes(scope)) out.push(entry);
			}
		}
		return out;
	}
	dispatchInlineDecoratorEvent(
		qualifiedId: string,
		kind: "enter" | "leave" | "activate",
		detail: PluginInlineDecoratorEvent,
	): void {
		const slash = qualifiedId.indexOf("/");
		if (slash <= 0) return;
		const pluginId = qualifiedId.slice(0, slash);
		const decoratorId = qualifiedId.slice(slash + 1);
		const life = this.lives.get(pluginId);
		if (!life || !this.current(life)) return;
		const entry = life.inlineDecorators.get(decoratorId);
		if (!entry) return;
		const handler = kind === "enter" ? entry.decorator.onEnter : kind === "leave" ? entry.decorator.onLeave : entry.decorator.onActivate;
		if (typeof handler !== "function") return;
		try {
			void Promise.resolve(handler(detail)).catch(error => this.report(life, error));
		} catch (error) {
			this.report(life, error);
		}
	}
	shortcutPageContext(): PluginPageActionContext | undefined {
		if (this.disposed) return;
		const pathname = this.host.pathname(), page = this.shortcutPages.get(pathname);
		if (page) return page.read();
		// A session/plugin page must supply its actual context, never a guessed one.
		if (/^\/(chat|plugins)\//.test(pathname) && pathname !== "/chat/new") return;
		return { surface: "app", pathname };
	}
	async runAction(id: string, action: PluginAction, context: PluginActionContext | (() => PluginActionContext | undefined)) {
		await this.startAction(id, action, context);
	}
	/** Synchronous admission lets the keyboard claim only an invoked action. */
	tryRunAction(id: string, action: PluginAction, context: () => PluginActionContext | undefined): boolean {
		return this.startAction(id, action, context) !== undefined;
	}
	private startAction(id: string, action: PluginAction, context: PluginActionContext | (() => PluginActionContext | undefined)): Promise<void> | undefined {
		const life = this.lives.get(id);
		if (!life || !this.current(life) || life.actions.get(action.id) !== action || life.actionBusy.has(action.id)) return;
		try {
			const captured = typeof context === "function" ? context() : context;
			if (!captured || (typeof action.disabled === "function" ? action.disabled(captured) : action.disabled)) return;
			life.actionBusy.add(action.id);
			return (async () => {
				try { this.publish(); await action.run(captured); }
				catch (error) { this.report(life, error); }
				finally { if (life.actionBusy.delete(action.id) && this.current(life)) this.publish(); }
			})();
		} catch (error) { this.report(life, error); }
	}
	private registerSelectionAction(life: Lifecycle, action: PluginSelectionAction): () => void {
		if (!this.current(life)) return () => {};
		if (!action || typeof action.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(action.id)) throw new Error("Plugin selection action id must be a route-safe string");
		if (typeof action.name !== "string" || !action.name.trim()) throw new Error("Plugin selection action name must be a nonempty string");
		if (action.ariaLabel !== undefined && (typeof action.ariaLabel !== "string" || !action.ariaLabel.trim())) throw new Error("Plugin selection action ariaLabel must be a nonempty string");
		if (action.icon !== undefined && !isValidPluginSvgIcon(action.icon)) throw new Error("Plugin selection action icon must be safe inline SVG markup");
		if (action.visible !== undefined && typeof action.visible !== "function") throw new Error("Plugin selection action visible must be a predicate");
		if (action.disabledLabel !== undefined && typeof action.disabledLabel !== "function") throw new Error("Plugin selection action disabledLabel must be a predicate");
		if (action.otherPluginSessions !== undefined && typeof action.otherPluginSessions !== "boolean") throw new Error("Plugin selection action otherPluginSessions must be true or false");
		if (typeof action.run !== "function") throw new Error("Plugin selection action run must be a function");
		if (life.selectionActions.has(action.id)) throw new Error(`Duplicate plugin selection action: ${action.id}`);
		const controller = new AbortController();
		const owned = Object.freeze({ id: action.id, name: action.name, ariaLabel: action.ariaLabel, icon: action.icon, otherPluginSessions: action.otherPluginSessions ?? false,
			visible: action.visible?.bind(action), disabledLabel: action.disabledLabel?.bind(action), run: action.run.bind(action) });
		const registration: SelectionActionRegistration = Object.freeze({ key: `plugin/${life.id}/${owned.id}/${++this.selectionSerial}`, action: owned,
			signal: AbortSignal.any([life.controller.signal, controller.signal]) });
		life.selectionActions.set(owned.id, registration);
		this.publish();
		return () => {
			if (life.selectionActions.get(owned.id) !== registration) return;
			life.selectionActions.delete(owned.id);
			life.selectionBusy.delete(registration);
			controller.abort();
			this.publish();
		};
	}
	private selectionOwner(id: string, registration: SelectionActionRegistration): Lifecycle | undefined {
		const life = this.lives.get(id);
		return life && this.current(life) && life.phase === "active" && life.selectionActions.get(registration.action.id) === registration ? life : undefined;
	}
	private selectionPageCurrent(selection: PluginSelection) {
		return !selection.signal.aborted && this.host.pathname() === `/chat/${encodeURIComponent(selection.sessionId)}`;
	}
	/** The host adapter supplies the current page lifetime and detached quote.
	 * The registration contributes its own lifetime, not the toolbar's lifetime. */
	private selectionContext(registration: SelectionActionRegistration, pageSelection: PluginSelection): PluginSelection {
		return Object.freeze({ text: pageSelection.text,
			source: Object.freeze({ kind: "message" as const, messageId: pageSelection.source.messageId }),
			selector: Object.freeze({ start: pageSelection.selector.start, end: pageSelection.selector.end, prefix: pageSelection.selector.prefix, suffix: pageSelection.selector.suffix }),
			sessionId: pageSelection.sessionId, kind: pageSelection.kind, surfaceTarget: pageSelection.surfaceTarget,
			signal: AbortSignal.any([registration.signal, pageSelection.signal]),
		});
	}
	private readSelectionAvailability(life: Lifecycle, registration: SelectionActionRegistration, selection: PluginSelection): SelectionActionAvailability | null {
		const { action } = registration;
		try {
			if (action.visible) {
				const visible = action.visible(selection);
				if (typeof visible !== "boolean") {
					// Invalid JS predicates can return rejected promises. Report the
					// contract violation without leaking an unhandled rejection.
					void Promise.resolve(visible).catch(() => {});
					throw new Error("visible must return a boolean");
				}
				if (!visible) return null;
			}
			const reason = action.disabledLabel ? action.disabledLabel(selection) : null;
			if (reason !== null && typeof reason !== "string") {
				void Promise.resolve(reason).catch(() => {});
				throw new Error("disabledLabel must return a string or null");
			}
			if (!this.selectionOwner(life.id, registration) || !this.selectionPageCurrent(selection)) return null;
			return { disabledLabel: reason?.trim() ? reason : null, busy: life.selectionBusy.has(registration) };
		} catch (error) {
			// Predicates can run during React render. Deduplicate failures before
			// publishing on a later microtask, and never report to a successor.
			const failure = `Selection action ${action.id}: ${message(error)}`;
			if (!this.selectionPredicateErrors.has(registration)) {
				this.selectionPredicateErrors.add(registration);
				queueMicrotask(() => { if (this.selectionOwner(life.id, registration)) this.report(life, failure); });
			}
			return null;
		}
	}
	selectionActionAvailability(id: string, registration: SelectionActionRegistration, pageSelection: PluginSelection): SelectionActionAvailability | null {
		const life = this.selectionOwner(id, registration);
		if (!life || !this.selectionPageCurrent(pageSelection)) return null;
		return this.readSelectionAvailability(life, registration, this.selectionContext(registration, pageSelection));
	}
	/** Synchronous admission; the toolbar closes on acceptance, not settlement.
	 * A pending run cannot claim its registration again (even before React paints). */
	tryRunSelectionAction(id: string, registration: SelectionActionRegistration, pageSelection: PluginSelection, getMarkdown?: () => string | undefined): boolean {
		const life = this.selectionOwner(id, registration);
		if (!life || life.selectionBusy.has(registration) || !this.selectionPageCurrent(pageSelection)) return false;
		const selection = this.selectionContext(registration, pageSelection);
		const available = this.readSelectionAvailability(life, registration, selection);
		if (!available || available.disabledLabel || available.busy) return false;
		life.selectionBusy.add(registration);
		const finish = () => {
			if (life.selectionBusy.delete(registration) && this.selectionOwner(id, registration)) this.publish();
		};
		const failed = (error: unknown) => { if (this.selectionOwner(id, registration)) this.report(life, error); };
		try {
			this.publish();
			if (!this.selectionOwner(id, registration) || !this.selectionPageCurrent(selection)) { finish(); return false; }
			const markdown = getMarkdown?.();
			const result = registration.action.run(markdown ? Object.freeze({ ...selection, markdown }) : selection);
			if (result === undefined) finish();
			else void Promise.resolve(result).then(finish, error => { failed(error); finish(); });
		} catch (error) { failed(error); finish(); }
		return true;
	}
	private registerTranscriptEntryAction(life: Lifecycle, definition: PluginTranscriptEntryAction): PluginTranscriptEntryActionRegistration {
		if (!this.current(life)) return { refresh() {}, dispose() {} };
		const { id, button, run } = definition ?? {};
		if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new Error("Plugin transcript entry action id must be a route-safe string");
		if (typeof button !== "function" || typeof run !== "function") throw new Error("Plugin transcript entry action needs button and run callbacks");
		const action = Object.freeze({ id, button: button.bind(definition), run: run.bind(definition) });
		if (!this.current(life)) return { refresh() {}, dispose() {} };
		if (life.transcriptEntryActions.has(id)) throw new Error(`Duplicate plugin transcript entry action: ${id}`);
		const controller = new AbortController();
		const signal = AbortSignal.any([controller.signal, life.controller.signal]);
		const listeners = new Map<string, Set<() => void>>();
		signal.addEventListener("abort", () => listeners.clear(), { once: true });
		const state: TranscriptEntryActionState = {
			action, signal, busy: new WeakSet(),
			notify(entryId) {
				if (signal.aborted) return;
				const selected = entryId === undefined ? [...listeners.values()].flatMap(set => [...set]) : [...(listeners.get(entryId) ?? [])];
				for (const listener of selected) { if (!signal.aborted) listener(); }
			},
		};
		const registration: TranscriptEntryActionRegistration = Object.freeze({
			key: `plugin/${life.id}/${id}/${++this.transcriptEntrySerial}`, pluginId: life.id,
			subscribe(entryId: string, listener: () => void) {
				if (signal.aborted) return () => {};
				const group = listeners.get(entryId) ?? new Set();
				listeners.set(entryId, group);
				group.add(listener);
				return () => {
					if (listeners.get(entryId) !== group) return;
					group.delete(listener);
					if (!group.size) listeners.delete(entryId);
				};
			},
		});
		this.transcriptEntryStates.set(registration, state);
		life.transcriptEntryActions.set(id, registration);
		this.publish();
		return Object.freeze({
			refresh: (entryId?: string) => { if (this.current(life) && life.transcriptEntryActions.get(id) === registration) state.notify(entryId); },
			dispose: () => {
				if (!this.current(life) || life.transcriptEntryActions.get(id) !== registration) return;
				life.transcriptEntryActions.delete(id);
				controller.abort();
				this.publish();
			},
		});
	}
	private transcriptEntryOwner(registration: TranscriptEntryActionRegistration, state: TranscriptEntryActionState): Lifecycle | undefined {
		const life = this.lives.get(registration.pluginId);
		return life?.phase === "active" && this.current(life) && !state.signal.aborted && life.transcriptEntryActions.get(state.action.id) === registration ? life : undefined;
	}
	private transcriptEntryBoundary(target: TranscriptEntryActionTarget): SurfaceBoundary | undefined {
		if (target.signal.aborted || this.host.pathname() !== `/chat/${encodeURIComponent(target.sessionId)}`) return;
		const boundary = findSurfaceBoundary(target.surfaceTarget);
		return boundary && findCurrentSurfaceBoundary(boundary.body.ownerDocument) === boundary ? boundary : undefined;
	}
	private transcriptEntryButton(registration: TranscriptEntryActionRegistration, state: TranscriptEntryActionState, entry: PluginTranscriptEntry): PluginTranscriptEntryButton | null {
		try {
			const result: unknown = state.action.button(entry);
			if (result === null) return null;
			if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("button must return a labeled button or null");
			if ("then" in result && typeof result.then === "function") {
				void Promise.resolve(result).catch(() => {});
				throw new Error("button must return synchronously");
			}
			const { label, icon, disabled } = result as Partial<PluginTranscriptEntryButton>;
			if (typeof label !== "string" || !label.trim()) throw new Error("button label must not be blank");
			if (disabled !== undefined && typeof disabled !== "boolean") throw new Error("button disabled must be a boolean");
			return { label, icon: normalizePluginIcon(icon), disabled };
		} catch (error) {
			// Predicates can run during render; don't publish recursively or let an
			// old generation's callback failure overwrite its replacement.
			if (!this.transcriptEntryPredicateErrors.has(registration)) {
				this.transcriptEntryPredicateErrors.add(registration);
				queueMicrotask(() => {
					const life = this.transcriptEntryOwner(registration, state);
					if (!life) return;
					const failure = `Transcript entry action ${state.action.id}: ${message(error)}`;
					// Reading a plugin error's message can itself replace its owner.
					if (this.transcriptEntryOwner(registration, state) === life) this.report(life, failure);
				});
			}
			return null;
		}
	}
	transcriptEntryActionAvailability(registration: TranscriptEntryActionRegistration, target: TranscriptEntryActionTarget, entry: PluginTranscriptEntry): TranscriptEntryActionAvailability | null {
		const state = this.transcriptEntryStates.get(registration);
		if (!state || !this.transcriptEntryOwner(registration, state) || !this.transcriptEntryBoundary(target) ||
			entry.id !== target.id || entry.sessionId !== target.sessionId) return null;
		const button = this.transcriptEntryButton(registration, state, copyTranscriptEntry(entry));
		return button && this.transcriptEntryOwner(registration, state) && this.transcriptEntryBoundary(target)
			? { ...button, busy: state.busy.has(target.signal) } : null;
	}
	/** The private row supplies its committed reader and physical control's
	 * eligibility (which can be an overflow menu item). Nothing retargets. */
	tryRunTranscriptEntryAction(registration: TranscriptEntryActionRegistration, target: TranscriptEntryActionTarget, origin: {
		isEligible(boundary: SurfaceBoundary): boolean;
		readText?(): string | undefined;
	}): boolean {
		const state = this.transcriptEntryStates.get(registration);
		if (!state || state.busy.has(target.signal)) return false;
		const life = this.transcriptEntryOwner(registration, state);
		const boundary = this.transcriptEntryBoundary(target);
		if (!life || !boundary) return false;
		const current = () => this.transcriptEntryOwner(registration, state) === life && this.transcriptEntryBoundary(target) === boundary;
		const report = (error: unknown) => {
			if (!current()) return;
			const failure = message(error);
			if (current()) this.report(life, failure);
		};
		let accepted = false, inFlight = false;
		const finish = () => {
			if (state.busy.delete(target.signal) && accepted && current()) state.notify(target.id);
		};
		// Claim before processing the predicate to prevent synchronous re-entry.
		state.busy.add(target.signal);
		try {
			if (!origin.isEligible(boundary)) return false;
			const latest = target.readEntry();
			if (!latest || latest.id !== target.id || latest.sessionId !== target.sessionId) return false;
			const entry = copyTranscriptEntry(latest);
			const button = this.transcriptEntryButton(registration, state, entry);
			if (!button || button.disabled || !current() || !origin.isEligible(boundary)) return false;
			const text = origin.readText?.();
			if (!current() || !sameTranscriptEntry(entry, target.readEntry()) || !origin.isEligible(boundary)) return false;
			const signal = AbortSignal.any([state.signal, boundary.signal, target.signal]);
			accepted = true;
			const result = state.action.run(Object.freeze({ entry, ...(typeof text === "string" ? { text } : {}), surfaceTarget: boundary.target, signal }));
			if (result !== undefined) {
				inFlight = true;
				void Promise.resolve(result).then(finish, error => { report(error); finish(); });
				if (current()) state.notify(target.id);
			}
		} catch (error) { report(error); }
		finally { if (!inFlight) finish(); }
		return accepted;
	}
	/** Free sessions capture only opted-in hooks: a skipped one must not be able to cancel the attempt. */
	captureSubmissionInterceptors({ sessionKind }: Pick<PluginSubmissionTarget, "sessionKind">): readonly SubmissionInterceptorRegistration[] {
		return Object.freeze([...this.lives.values()].filter(life => this.current(life)).flatMap(life => [...life.submissionInterceptors.values()])
			.filter(owner => sessionKind !== "free" || owner.interceptor.freeSessions === true).sort(orderSubmissionInterceptors));
	}
	hasPendingSubmissionInput(target: PluginSubmissionTarget): boolean {
		let pending = false;
		const frozen = copyPluginSubmissionTarget(target);
		for (const owner of this.captureSubmissionInterceptors(frozen)) {
			try { if (owner.interceptor.hasPendingInput?.(frozen) === true) pending = true; this.submissionPredicateErrors.delete(owner); }
			catch (error) {
				// Readiness is queried during render. Report after render, and do
				// not make one consistently failing predicate a render loop.
				if (this.submissionPredicateErrors.get(owner) !== message(error)) {
					this.submissionPredicateErrors.set(owner, message(error));
					queueMicrotask(() => { if (owner.isCurrent()) owner.report(error); });
				}
			}
		}
		return pending;
	}
	/** Restoration waits for successful activation, never guesses from loading or failed registrations. */
	getRegisteredSidePanel(pluginId: string, id: string): RegisteredSidePanelSource | undefined {
		const life = this.lives.get(pluginId);
		if (life?.phase === "active" && this.current(life)) return life.sidePanels.get(id);
	}
	getRegisteredPageWindow(pluginId: string, id: string): RegisteredPageWindowSource | undefined {
		const life = this.lives.get(pluginId);
		if (life?.phase === "active" && this.current(life)) return life.pageWindows.get(id);
	}
	getCodeBlock(language: string): CodeBlockRegistration | undefined {
		for (const life of this.lives.values()) {
			const registration = life.codeBlocks.get(language);
			if (this.current(life) && registration) return registration;
		}
	}
	getToolRenderer(toolName: string): ToolRendererRegistration | undefined {
		for (const life of this.lives.values()) {
			const registration = life.toolRenderers.get(toolName);
			if (this.current(life) && registration) return registration;
		}
	}
	/** Bind a renderer mount to the registration as well as its activation.
	 * Unregistering aborts these mounts immediately, not just after React renders. */
	mountRenderer(registration: CodeBlockRegistration | ToolRendererRegistration, mount: PluginMount, container: HTMLElement, onError: (error: string) => void): () => void {
		const isRegistered = () => "language" in registration.renderer
			? this.getCodeBlock(registration.renderer.language) === registration
			: this.getToolRenderer(registration.renderer.toolName) === registration;
		if (!isRegistered()) return () => {};
		const mounts = this.rendererMounts.get(registration)!;
		const off = this.mount(registration.pluginId, (child, signal) => {
			if (isRegistered()) return mount(child, signal);
		}, container, onError);
		const release = () => { mounts.delete(release); off(); };
		mounts.add(release);
		return release;
	}
	/** Each mount gets a private child. A late cleanup can never erase a new
	 * view's DOM, including when navigating away and immediately back. */
	mount(id: string, mount: PluginMount, container: HTMLElement, onError: (error: string) => void): () => void {
		const life = this.lives.get(id);
		if (!life || !this.current(life)) return () => {};
		let alive = true;
		const controller = new AbortController();
		let returned: PluginCleanup | undefined;
		const child = container.ownerDocument.createElement("div");
		child.className = "min-h-0 min-w-0 flex-1";
		container.appendChild(child);
		const unbind = bindPluginContentScope(child, controller.signal, life.controller.signal, false);
		const off = this.addCleanup(life, () => {
			alive = false; controller.abort(); unbind(); child.remove();
			if (returned) { const cleanup = returned; returned = undefined; this.disposeCallback(life, cleanup); }
		});
		// Deferring to a microtask makes StrictMode's probe an inert mount.
		this.track(life, Promise.resolve().then(async () => {
			if (!alive || !this.current(life)) return;
			try {
				const cleanup = await mount(child, controller.signal);
				if (typeof cleanup === "function") {
					if (!alive || !this.current(life)) this.disposeCallback(life, cleanup);
					else returned = cleanup;
				}
			} catch (error) {
				if (alive && this.current(life)) { onError(message(error)); this.report(life, error); off(); }
			}
		}));
		return off;
	}
	/** Invalidation is immediate; callers may also await cooperative teardown. */
	dispose(): Promise<void> {
		if (!this.disposed) {
			this.disposed = true; this.requestGeneration++;
			this.shortcutPages.clear();
			this.sessionSideChats.clear();
			for (const life of [...this.lives.values()]) this.stop(life);
			this.listeners.clear();
			this.inlineDecoratorListeners.clear();
		}
		return Promise.all([...this.teardowns.values()]).then(() => {});
	}
}
