"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Conversation, ConversationContent, ConversationEmptyState } from "@/components/ai-elements/conversation";
import { Composer } from "@/components/composer";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./interaction-scope";
import { SidebarToggle } from "@/components/sidebar";
import { SetupDialog } from "@/components/setup-dialog";
import { useModelSetup, selectedModelUnavailable, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { StatsBar } from "@/components/stats-bar";
import { ComposerActions, NodePickerControl } from "@/components/composer-actions";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { SessionStarter } from "@/components/start-session";
import type { GraphSnapshot } from "@/src/core";
import { lazyComponent } from "@/components/idle-preload";

// The picker renders statements as Markdown; that stack loads with the picker, not with the page.
const chainTable = lazyComponent(() => import("@/components/chain-table.tsx").then((m) => m.ChainTableOverlay));

/** Nodes as the learner saw them at pick time. */
export type DraftPick = { id: string; name: string; statement: string };

// A session exists only once the first message is sent; that message becomes its title.

const DOCK = "mx-auto w-full max-w-[46rem] px-4";

/** Storage or creation failures leave the caller's draft intact. An unchanged retry reuses the already-created session. */
export async function startDraftSession(
	text: string,
	fetchLike: typeof fetch,
	mode?: "practice",
	picks?: readonly DraftPick[],
	starter = new SessionStarter(),
	settingsIdentity?: string,
): Promise<string | null> {
	const t = text.trim();
	if (!t) return null;
	// Picks ride the create, so a practice draft starts with its graph context.
	return starter.start(
		mode === "practice"
			? { title: t, kind: "practice", ...(picks && picks.length > 0 ? { graphContext: { propositions: picks } } : {}) }
			: { title: t },
		fetchLike,
		settingsIdentity,
	);
}

export function DraftShell({
	busy,
	text,
	onChange,
	onSend,
	startError = false,
	setupCta,
	mode = "teach",
	picks = [],
	onOpenPicker,
	onClearPicks,
	overlay,
}: {
	busy: boolean;
	text: string;
	onChange: (v: string) => void;
	onSend: () => void;
	startError?: boolean;
	/** ?mode=practice: the session is created with kind "practice". */
	mode?: "teach" | "practice";
	setupCta?: ReactNode;
	/** No graph here, so the picker opens the standalone chain table over fetched snapshot data. */
	picks?: DraftPick[];
	onOpenPicker?: () => void;
	onClearPicks?: () => void;
	/** Hosted inside the content column so the overlay never covers the sidebar. */
	overlay?: ReactNode;
}) {
	const controller = useInteractionLayers();
	const cycleComposer = useCallback((): readonly HTMLElement[] =>
		Array.from(document.querySelectorAll<HTMLElement>('[data-testid="composer"] [data-file-path-input]')),
		[]);
	useFieldCycle(cycleComposer);
	const dictation = useDictation({
		append: (t) => onChange(joinDictation(text, t)),
	});
	// A live dictation keeps Send enabled: its text is still buffered, so Enter must reach the finish-first send.
	const canSend = text.trim().length > 0 || dictation.active;
	// Stop dictation and let its last text land before the parent's send, which reads a ref so re-render timing can't drop it.
	const handleSend = () => {
		if (dictation.active) {
			void dictation.finish().then(onSend);
			return;
		}
		onSend();
	};
	// Focus the composer when dictation ends (falling edge only).
	const composerInputRef = useRef<HTMLDivElement>(null);
	const dictationWasActiveRef = useRef(false);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			if (isInteractionScopeEligible(composerInputRef.current, controller)) composerInputRef.current!.focus();
		}
	}, [dictation.active, controller]);
	return (
		<div className="relative flex h-dvh">
			{/* Must be first in the DOM: no-drag regions subtract in DOM order. */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />
			<div className="flex min-w-0 flex-1 flex-col">
				<div className="relative flex min-h-0 flex-1">
					{/* pointer-events-none so the wrapper doesn't block the empty state; its children re-enable it. */}
					<div className="pointer-events-none sticky bottom-0 mt-auto w-full">
						<Conversation className="h-full min-w-0 flex-1" initial="instant">
							<ConversationContent className="min-h-full gap-0 p-0">
								<ConversationEmptyState
									title={mode === "practice" ? "New practice session" : "New session"}
									description={
										mode === "practice"
											? "Pick nodes from your knowledge graph, describe what you want to practice, or bring your own problem."
											: "The teacher will open by probing what you already know."
									}
								/>
							</ConversationContent>
						</Conversation>
						<div className="h-24 bg-gradient-to-t from-background via-background/85 to-transparent" />
						<div className="bg-background pb-4">
							<div className={DOCK}>
								<ComposerActions
									picker={(picks.length > 0 || mode === "practice") && (
										<NodePickerControl count={picks.length} onOpen={onOpenPicker} onClear={onClearPicks} />
									)}
									setup={setupCta}
								/>
								{startError && <p role="alert" className="pointer-events-auto mb-2 text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
								<div data-attachment-composer="" className="pointer-events-auto overflow-hidden rounded-2xl border bg-card shadow-lg">
									<Composer
										busy={busy}
										value={text}
										onChange={onChange}
										onSend={handleSend}
										onStop={() => {}}
										canSend={canSend}
										inputRef={composerInputRef}
										autoFocus
										onEscape={dictation.active ? dictation.cancel : undefined}
										placeholder={mode === "practice" ? "What do you want to practice?" : "What do you want to learn?"}
									/>
								</div>
								<StatsBar
									dictationSlot={<DictationBar dictation={dictation} />}
									turns={[]}
								/>
							</div>
						</div>
					</div>
					{overlay}
				</div>
			</div>
			<header className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<div className="pointer-events-auto">
					<SidebarToggle />
				</div>
			</header>
		</div>
	);
}

export function NewSession({ initialConfigured, mode = "teach", initialTopic }: {
	initialConfigured: boolean;
	mode?: "teach" | "practice";
	/** From the ⌘K palette (?topic=): starts once the catalog is known, through the same guards as a typed send. */
	initialTopic?: string;
}) {
	const router = useRouter();
	const [text, setText] = useState(initialTopic ?? "");
	// Sends read this ref: a dictation flush lands via setState and may not have re-rendered yet.
	const textRef = useRef(initialTopic ?? "");
	const applyText = (v: string) => {
		textRef.current = v;
		setText(v);
	};
	const [busy, setBusy] = useState(false);
	const startingRef = useRef(false);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState(false);
	// The graph is fetched on first picker open, then reused.
	const [picks, setPicks] = useState<DraftPick[]>([]);
	const picksRef = useRef<DraftPick[]>([]);
	const applyPicks = (next: DraftPick[]) => {
		picksRef.current = next;
		setPicks(next);
	};
	const [pickerOpen, setPickerOpen] = useState(false);
	const [snapshot, setSnapshot] = useState<GraphSnapshot | null>(null);
	const openPicker = () => {
		if (snapshot) {
			setPickerOpen(true);
			return;
		}
		void chainTable.preload().catch(() => {});
		void fetch("/api/graph")
			.then((r) => r.json() as Promise<GraphSnapshot>)
			.then((snap) => {
				setSnapshot(snap);
				setPickerOpen(true);
			})
			.catch(() => {
				/* the draft stays usable without picks */
			});
	};
	const ChainTableOverlay = chainTable.useLazy(pickerOpen);

	// Unconfigured, a send opens setup instead. Saving setup never sends; the draft waits in the composer.
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const [setupOpen, setSetupOpen] = useState(false);

	const send = useCallback(() => {
		const draft = textRef.current.trim();
		if (!draft || startingRef.current) return;
		if (!configured) {
			setSetupOpen(true);
			return;
		}
		// Guard before startDraftSession creates the record, so a refused send can't leave an orphan chat.
		if (zeroKeys) {
			setSetupOpen(true);
			return;
		}
		const strong = catalog?.slots.strong?.model;
		if (selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) {
			openModelPicker();
			return; // The learner replaces it explicitly, then sends again.
		}
		startingRef.current = true;
		setBusy(true);
		setStartError(false);
		void startDraftSession(draft, fetch, mode === "practice" ? "practice" : undefined, mode === "practice" ? picksRef.current : undefined,
			starterRef.current, JSON.stringify(catalog?.slots.strong))
			.then((target) => {
				if (target) router.push(target);
				else { startingRef.current = false; setBusy(false); }
			})
			.catch(() => {
				startingRef.current = false;
				setBusy(false);
				setStartError(true);
			});
	}, [router, configured, zeroKeys, catalog, mode]);

	const autoStartedRef = useRef(false);
	useEffect(() => {
		if (autoStartedRef.current || !initialTopic?.trim()) return;
		if (configured && !catalog) return; // wait for the catalog so the guards see real data
		autoStartedRef.current = true;
		send();
	}, [initialTopic, configured, catalog, send]);

	return (
		<>
			<DraftShell
				busy={busy}
				startError={startError}
				text={text}
				onChange={applyText}
				onSend={send}
				mode={mode}
				picks={picks}
				onOpenPicker={openPicker}
				onClearPicks={() => applyPicks([])}
				// Mounted from the first open on (a closed overlay renders nothing), then kept for its state.
				overlay={snapshot && ChainTableOverlay && (
					<ChainTableOverlay
						open={pickerOpen}
						nodes={snapshot?.propositions ?? []}
						chains={snapshot?.chains ?? []}
						sessions={snapshot?.sessions ?? {}}
						fileSources={snapshot?.fileSources ?? {}}
						onClose={() => setPickerOpen(false)}
						selectMode
						controlledSelection={new Set(picks.map((p) => p.id))}
						onSelectionChange={(ids) => {
							const byId = new Map((snapshot?.propositions ?? []).map((n) => [n.id, n]));
							const next: DraftPick[] = [];
							for (const id of ids) {
								const n = byId.get(id);
								if (n) next.push({ id: n.id, name: n.name, statement: n.statement });
							}
							applyPicks(next);
						}}
					/>
				)}
				setupCta={
					zeroKeys ? (
						<ZeroKeysPill inline onOpen={() => setSetupOpen(true)} />
					) : (
						!configured && (
							<button
								type="button"
								data-testid="setup-cta"
								onClick={() => setSetupOpen(true)}
								className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
							>
								Set up your models
							</button>
						)
					)
				}
			/>
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
				}}
				/>
		</>
	);
}