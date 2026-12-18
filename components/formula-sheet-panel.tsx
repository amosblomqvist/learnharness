"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BookmarkPlus, Eye, FileText, Image as ImageIcon, Lock, Pencil, Plus, Search, Trash2, X, ZoomIn, ZoomOut } from "lucide-react";
import type { FormulaSheet } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
	notifyFormulaSheetsChanged,
	requestOpenFormulaSheetManager,
	useFormulaSheetsChanged,
} from "@/components/formula-sheet-signal";

export type FormulaPanelTab = "latex" | "images" | "memorize";

export interface FormulaSheetPanelProps {
	sheetId: string;
	chatId: string;
	/** True while the learner has an unanswered question/problem — locks the
	 *  out-of-sheet must-memorize list to preserve exam fidelity. */
	questionActive: boolean;
	requestedTab?: FormulaPanelTab;
	onRequestedTabHandled?: () => void;
	onTitleChange?: (title: string) => void;
}

/** Filter a Markdown formula sheet by keyword across heading/paragraph sections. */
function filterFormulaMarkdown(markdown: string, query: string): string {
	const needle = query.trim().toLowerCase();
	if (!needle) return markdown;
	const sections = markdown.split(/(?=^#{1,4}\s)/m).map((s) => s.trim()).filter(Boolean);
	if (sections.length <= 1) {
		const blocks = markdown.split(/\n{2,}/).filter((b) => b.toLowerCase().includes(needle));
		return blocks.join("\n\n");
	}
	const matched = sections.filter((s) => s.toLowerCase().includes(needle));
	return matched.join("\n\n");
}

export function FormulaSheetPanel({
	sheetId,
	chatId,
	questionActive,
	requestedTab,
	onRequestedTabHandled,
	onTitleChange,
}: FormulaSheetPanelProps) {
	const [sheet, setSheet] = useState<FormulaSheet | null>(null);
	const [loading, setLoading] = useState(true);
	const [tab, setTab] = useState<FormulaPanelTab>("latex");
	const [search, setSearch] = useState("");
	const [zoom, setZoom] = useState(100);
	const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
	const [peekAllowed, setPeekAllowed] = useState(false);

	const [addingItem, setAddingItem] = useState(false);
	const [itemTitle, setItemTitle] = useState("");
	const [itemFormula, setItemFormula] = useState("");
	const [itemNote, setItemNote] = useState("");
	const [savingItem, setSavingItem] = useState(false);

	const loadSheet = useCallback(async () => {
		setLoading(true);
		try {
			const res = await fetch(`/api/formula-sheets/${sheetId}`, { cache: "no-store" });
			if (!res.ok) {
				setSheet(null);
				return;
			}
			const data = (await res.json()) as { sheet: FormulaSheet };
			setSheet(data.sheet);
			onTitleChange?.(data.sheet.title);
			if (!data.sheet.markdown.trim() && data.sheet.pages.length > 0) {
				setTab((prev) => (prev === "latex" ? "images" : prev));
			}
		} catch {
			// keep previous snapshot
		} finally {
			setLoading(false);
		}
	}, [sheetId, onTitleChange]);

	useEffect(() => {
		void loadSheet();
	}, [loadSheet]);

	useFormulaSheetsChanged((changedId) => {
		if (!changedId || changedId === sheetId) void loadSheet();
	});

	useEffect(() => {
		if (requestedTab) {
			setTab(requestedTab);
			onRequestedTabHandled?.();
		}
	}, [requestedTab, onRequestedTabHandled]);

	useEffect(() => {
		if (questionActive) setPeekAllowed(false);
	}, [questionActive]);

	const filteredMarkdown = useMemo(
		() => (sheet ? filterFormulaMarkdown(sheet.markdown, search) : ""),
		[sheet, search],
	);

	const handleAddItem = async () => {
		if (!sheet || !itemFormula.trim()) return;
		setSavingItem(true);
		try {
			const res = await fetch(`/api/formula-sheets/${sheet.id}/must-memorize`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: itemTitle.trim() || undefined,
					formula: itemFormula.trim(),
					note: itemNote.trim() || undefined,
					chatId,
				}),
			});
			if (res.ok) {
				const data = (await res.json()) as { sheet: FormulaSheet };
				setSheet(data.sheet);
				setItemTitle("");
				setItemFormula("");
				setItemNote("");
				setAddingItem(false);
				notifyFormulaSheetsChanged(sheet.id);
			}
		} finally {
			setSavingItem(false);
		}
	};

	const handleDeleteItem = async (itemId: string) => {
		if (!sheet) return;
		const res = await fetch(`/api/formula-sheets/${sheet.id}/must-memorize?itemId=${encodeURIComponent(itemId)}`, {
			method: "DELETE",
		});
		if (res.ok) {
			const data = (await res.json()) as { sheet: FormulaSheet };
			setSheet(data.sheet);
			notifyFormulaSheetsChanged(sheet.id);
		}
	};

	if (loading && !sheet) {
		return <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">Loading exam formula sheet…</div>;
	}

	if (!sheet) {
		return (
			<div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
				<p>The bound formula sheet could not be found.</p>
				<Button type="button" size="xs" variant="outline" onClick={() => requestOpenFormulaSheetManager({ chatId })}>
					Open sheet library
				</Button>
			</div>
		);
	}

	const memorizeLocked = questionActive && !peekAllowed;

	return (
		<div className="relative flex min-h-0 flex-1 flex-col bg-background text-foreground" data-testid="formula-sheet-panel">
			<div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
				<div className="min-w-0">
					<div className="truncate text-xs font-semibold">{sheet.title}</div>
					<div className="truncate text-[11px] text-muted-foreground">
						{sheet.course ? `${sheet.course} · ` : ""}Official exam sheet (strict anti-leakage)
					</div>
				</div>
				<Button
					type="button"
					size="icon-xs"
					variant="ghost"
					title="Edit or import exam pages"
					onClick={() => requestOpenFormulaSheetManager({ sheetId: sheet.id, chatId })}
				>
					<Pencil className="size-3.5" />
				</Button>
			</div>

			<div className="grid grid-cols-3 gap-1 border-b border-border/70 bg-muted/25 p-1.5 text-[11px]">
				<button
					type="button"
					onClick={() => setTab("latex")}
					className={`flex items-center justify-center gap-1 rounded-md px-2 py-1 transition-colors ${
						tab === "latex" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
					}`}
				>
					<FileText className="size-3" />
					<span>Sheet</span>
				</button>
				<button
					type="button"
					onClick={() => setTab("images")}
					className={`flex items-center justify-center gap-1 rounded-md px-2 py-1 transition-colors ${
						tab === "images" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
					}`}
				>
					<ImageIcon className="size-3" />
					<span>Pages ({sheet.pages.length})</span>
				</button>
				<button
					type="button"
					onClick={() => setTab("memorize")}
					className={`flex items-center justify-center gap-1 rounded-md px-2 py-1 transition-colors ${
						tab === "memorize" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
					}`}
				>
					{memorizeLocked ? <Lock className="size-3 text-amber-500" /> : <BookmarkPlus className="size-3" />}
					<span>Memorize ({sheet.mustMemorize.length})</span>
				</button>
			</div>

			{tab === "latex" && (
				<div className="flex min-h-0 flex-1 flex-col">
					<div className="border-b border-border/60 px-3 py-2">
						<div className="relative flex items-center">
							<Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
							<Input
								value={search}
								onChange={(e) => setSearch(e.target.value)}
								placeholder="Search formulas, symbols, or sections…"
								className="h-7 pl-7 pr-7 text-xs"
							/>
							{search && (
								<button
									type="button"
									onClick={() => setSearch("")}
									className="absolute right-2 text-muted-foreground hover:text-foreground"
								>
									<X className="size-3" />
								</button>
							)}
						</div>
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3 text-xs leading-relaxed">
						{!sheet.markdown.trim() ? (
							<div className="rounded-lg border border-dashed border-border p-4 text-center text-muted-foreground space-y-2">
								<p>No transcribed formula text yet.</p>
								<div className="flex justify-center gap-2">
									{sheet.pages.length > 0 && (
										<Button type="button" size="xs" variant="outline" onClick={() => setTab("images")}>
											View original pages
										</Button>
									)}
									<Button
										type="button"
										size="xs"
										onClick={() => requestOpenFormulaSheetManager({ sheetId: sheet.id, chatId })}
									>
										Transcribe / edit
									</Button>
								</div>
							</div>
						) : filteredMarkdown.trim() ? (
							<HostMarkdown text={filteredMarkdown} />
						) : (
							<div className="py-6 text-center text-muted-foreground">No entries match &ldquo;{search}&rdquo;.</div>
						)}
					</div>
				</div>
			)}

			{tab === "images" && (
				<div className="flex min-h-0 flex-1 flex-col">
					{sheet.pages.length > 0 && (
						<div className="flex items-center justify-between border-b border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
							<span>Click any page for fullscreen view</span>
							<div className="flex items-center gap-1">
								<Button type="button" size="icon-xs" variant="ghost" onClick={() => setZoom((z) => Math.max(70, z - 20))}>
									<ZoomOut className="size-3.5" />
								</Button>
								<span className="w-9 text-center tabular-nums">{zoom}%</span>
								<Button type="button" size="icon-xs" variant="ghost" onClick={() => setZoom((z) => Math.min(220, z + 20))}>
									<ZoomIn className="size-3.5" />
								</Button>
							</div>
						</div>
					)}
					<div className="min-h-0 flex-1 overflow-auto p-3 space-y-3">
						{sheet.pages.length === 0 ? (
							<div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground space-y-2">
								<p>No original exam page images uploaded yet.</p>
								<Button
									type="button"
									size="xs"
									variant="outline"
									onClick={() => requestOpenFormulaSheetManager({ sheetId: sheet.id, chatId })}
								>
									Import PDF / screenshots
								</Button>
							</div>
						) : (
							sheet.pages.map((p, idx) => {
								const url = `/api/formula-sheets/${sheet.id}/pages/${p.id}`;
								return (
									<div key={p.id} className="space-y-1">
										<div className="text-[11px] text-muted-foreground">
											{p.label ?? `Page ${idx + 1}`}
										</div>
										<button
											type="button"
											onClick={() => setLightboxUrl(url)}
											className="block w-full overflow-x-auto rounded-lg border border-border bg-white p-1 text-left shadow-xs"
											title="Open fullscreen"
										>
											{/* eslint-disable-next-line @next/next/no-img-element */}
											<img
												src={url}
												alt={p.label ?? `Page ${idx + 1}`}
												style={{ width: `${zoom}%`, maxWidth: "none" }}
												className="block rounded"
											/>
										</button>
									</div>
								);
							})
						)}
					</div>
				</div>
			)}

			{tab === "memorize" && (
				<div className="flex min-h-0 flex-1 flex-col">
					{memorizeLocked ? (
						<div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
							<div className="rounded-full bg-amber-500/10 p-3 text-amber-500">
								<Lock className="size-5" />
							</div>
							<div className="space-y-1">
								<p className="text-xs font-medium">Must-memorize list locked during active question</p>
								<p className="text-[11px] leading-relaxed text-muted-foreground">
									These formulas do not appear on the exam sheet. Submit your answer to automatically unlock them for review.
								</p>
							</div>
							<Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setPeekAllowed(true)}>
								<Eye className="mr-1 size-3.5" />Peek anyway for this turn
							</Button>
						</div>
					) : (
						<>
							<div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
								<span className="text-[11px] text-muted-foreground">
									Select any formula in debriefs and click &ldquo;Memorize&rdquo;
								</span>
								<Button type="button" size="xs" variant="outline" onClick={() => setAddingItem((v) => !v)}>
									<Plus className="mr-1 size-3" />Add
								</Button>
							</div>

							{addingItem && (
								<div className="border-b border-border/70 bg-muted/20 p-3 space-y-2">
									<Input
										value={itemTitle}
										onChange={(e) => setItemTitle(e.target.value)}
										placeholder="Title / topic (optional)"
										className="h-7 text-xs"
									/>
									<Textarea
										value={itemFormula}
										onChange={(e) => setItemFormula(e.target.value)}
										placeholder="Formula (Markdown + LaTeX, e.g. $$f(0^+) = \lim_{s\to\infty} sF(s)$$)"
										className="min-h-[68px] font-mono text-xs"
									/>
									<Input
										value={itemNote}
										onChange={(e) => setItemNote(e.target.value)}
										placeholder="Derivation hint or pitfall note (optional)"
										className="h-7 text-xs"
									/>
									<div className="flex justify-end gap-1.5">
										<Button type="button" size="xs" variant="ghost" onClick={() => setAddingItem(false)}>
											Cancel
										</Button>
										<Button type="button" size="xs" disabled={savingItem || !itemFormula.trim()} onClick={handleAddItem}>
											{savingItem ? "Saving…" : "Save"}
										</Button>
									</div>
								</div>
							)}

							<div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-2.5">
								{sheet.mustMemorize.length === 0 ? (
									<div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground leading-relaxed">
										No out-of-sheet formulas saved yet.<br />
										When a debrief flags an out-of-sheet formula, select it and click &ldquo;Memorize&rdquo;, or click Add above.
									</div>
								) : (
									sheet.mustMemorize.map((item) => (
										<div key={item.id} className="group rounded-lg border border-border/80 bg-card/60 p-2.5 text-xs space-y-1">
											<div className="flex items-start justify-between gap-2">
												<span className="font-medium text-foreground">
													{item.title || "Must memorize"}
												</span>
												<button
													type="button"
													onClick={() => void handleDeleteItem(item.id)}
													className="text-muted-foreground opacity-60 transition-opacity hover:text-destructive group-hover:opacity-100"
													title="Remove item"
												>
													<Trash2 className="size-3.5" />
												</button>
											</div>
											<div className="overflow-x-auto text-xs">
												<HostMarkdown text={item.formula} />
											</div>
											{item.note && (
												<div className="rounded bg-muted/50 px-2 py-1 text-[11px] text-muted-foreground">
													{item.note}
												</div>
											)}
										</div>
									))
								)}
							</div>
						</>
					)}
				</div>
			)}

			{lightboxUrl && (
				<div
					onClick={() => setLightboxUrl(null)}
					className="fixed inset-0 z-[200] flex items-center justify-center bg-black/80 p-6"
				>
					<button
						type="button"
						onClick={() => setLightboxUrl(null)}
						className="absolute top-4 right-4 rounded-full bg-background/90 p-2 text-foreground shadow"
					>
						<X className="size-4" />
					</button>
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img
						src={lightboxUrl}
						alt="Fullscreen exam page"
						onClick={(e) => e.stopPropagation()}
						className="max-h-full max-w-full rounded-lg bg-white object-contain shadow-2xl"
					/>
				</div>
			)}
		</div>
	);
}
