"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	BookOpenCheck,
	ChevronDown,
	ChevronRight,
	Folder,
	FolderUp,
	GitMerge,
	Loader2,
	Plus,
	SlidersHorizontal,
	Sparkles,
	Trash2,
	Upload,
	X,
} from "lucide-react";
import { groupFormulaSheetsByCourse, type FormulaSheet, type FormulaSheetSummary } from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { notifyFormulaSheetsChanged } from "@/components/formula-sheet-signal";

export interface FormulaSheetManagerDialogProps {
	open: boolean;
	onClose: () => void;
	initialSheetId?: string;
	boundSheetId?: string;
	onBindSheet?: (sheetId: string) => void;
}

interface ImportResultLine {
	filename: string;
	addedCount?: number;
	addedPages?: number;
	totalPages?: number;
	selectedPages?: number[];
	detectionReason?: string;
	error?: string;
}

export function FormulaSheetManagerDialog({
	open,
	onClose,
	initialSheetId,
	boundSheetId,
	onBindSheet,
}: FormulaSheetManagerDialogProps) {
	const [summaries, setSummaries] = useState<FormulaSheetSummary[]>([]);
	const [selectedId, setSelectedId] = useState<string | null>(initialSheetId ?? boundSheetId ?? null);
	const [sheet, setSheet] = useState<FormulaSheet | null>(null);
	const [loadingList, setLoadingList] = useState(false);
	const [loadingSheet, setLoadingSheet] = useState(false);

	const [title, setTitle] = useState("");
	const [course, setCourse] = useState("");
	const [markdown, setMarkdown] = useState("");
	const [dirty, setDirty] = useState(false);
	const [editorView, setEditorView] = useState<"split" | "edit" | "preview">("split");
	const [manualPageSpec, setManualPageSpec] = useState("");
	const [showManualPages, setShowManualPages] = useState(false);
	const [batchMode, setBatchMode] = useState<"per-file" | "merge">("per-file");
	const [batchCourse, setBatchCourse] = useState("");
	const [autoTranscribeBatch, setAutoTranscribeBatch] = useState(true);
	const [dragActive, setDragActive] = useState(false);
	const [importReport, setImportReport] = useState<ImportResultLine[]>([]);
	const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);

	const [collapsedCourses, setCollapsedCourses] = useState<Record<string, boolean>>({});
	const [mergeMode, setMergeMode] = useState(false);
	const [mergeSelectedIds, setMergeSelectedIds] = useState<string[]>([]);
	const [mergeTitle, setMergeTitle] = useState("");
	const [mergeCourse, setMergeCourse] = useState("");
	const [mergeUseAi, setMergeUseAi] = useState(true);
	const [mergeDeleteSources, setMergeDeleteSources] = useState(false);
	const [merging, setMerging] = useState(false);

	const [saving, setSaving] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [extracting, setExtracting] = useState(false);
	const [status, setStatus] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const mixedInputRef = useRef<HTMLInputElement>(null);
	const batchInputRef = useRef<HTMLInputElement>(null);

	const courseGroups = useMemo(() => groupFormulaSheetsByCourse(summaries), [summaries]);
	const existingCourses = useMemo(
		() => courseGroups.filter((g) => !g.uncategorized).map((g) => g.course),
		[courseGroups],
	);

	const loadList = useCallback(async (preferId?: string | null) => {
		setLoadingList(true);
		try {
			const res = await fetch("/api/formula-sheets", { cache: "no-store" });
			if (!res.ok) throw new Error(`Failed to load sheets (${res.status})`);
			const data = (await res.json()) as { sheets: FormulaSheetSummary[] };
			setSummaries(data.sheets);
			setSelectedId((prev) => {
				const target = preferId ?? prev;
				if (target && data.sheets.some((s) => s.id === target)) return target;
				return data.sheets[0]?.id ?? null;
			});
		} catch (e) {
			setError(e instanceof Error ? e.message : "Failed to load formula sheets");
		} finally {
			setLoadingList(false);
		}
	}, []);

	const loadSheet = useCallback(async (id: string) => {
		setLoadingSheet(true);
		setError(null);
		try {
			const res = await fetch(`/api/formula-sheets/${id}`, { cache: "no-store" });
			if (!res.ok) throw new Error(`Failed to read formula sheet (${res.status})`);
			const data = (await res.json()) as { sheet: FormulaSheet };
			setSheet(data.sheet);
			setTitle(data.sheet.title);
			setCourse(data.sheet.course ?? "");
			setMarkdown(data.sheet.markdown);
			setDirty(false);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Failed to read formula sheet");
		} finally {
			setLoadingSheet(false);
		}
	}, []);

	useEffect(() => {
		if (!open) return;
		setStatus(null);
		setError(null);
		setImportReport([]);
		setZoomImageUrl(null);
		setMergeMode(false);
		setMergeSelectedIds([]);
		void loadList(initialSheetId ?? boundSheetId ?? null);
	}, [open, initialSheetId, boundSheetId, loadList]);

	useEffect(() => {
		if (!open || !selectedId) {
			if (!selectedId) {
				setSheet(null);
				setTitle("");
				setCourse("");
				setMarkdown("");
				setDirty(false);
			}
			return;
		}
		void loadSheet(selectedId);
	}, [open, selectedId, loadSheet]);

	const startCourseMerge = (courseName: string, sheetIds: string[]) => {
		setMergeMode(true);
		setMergeSelectedIds(sheetIds);
		setMergeCourse(courseName);
		setMergeTitle(courseName ? `${courseName} · Merged Formula Sheet` : "Merged Formula Sheet");
		setError(null);
		setStatus(null);
	};

	const toggleMergeSelect = (id: string) => {
		setMergeSelectedIds((prev) => {
			const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
			if (!mergeCourse.trim() && next.length > 0) {
				const commonCourse = summaries.find((s) => s.id === next[0])?.course ?? "";
				if (commonCourse) {
					setMergeCourse(commonCourse);
					if (!mergeTitle.trim()) setMergeTitle(`${commonCourse} · Merged Formula Sheet`);
				}
			}
			return next;
		});
	};

	const handleMergeSheets = async () => {
		if (mergeSelectedIds.length < 2) {
			setError("Select at least 2 formula sheets to merge.");
			return;
		}
		setMerging(true);
		setError(null);
		setStatus(
			mergeUseAi
				? `Merging ${mergeSelectedIds.length} sheets with verbatim AI deduplication…`
				: `Merging ${mergeSelectedIds.length} sheets…`,
		);
		try {
			const res = await fetch("/api/formula-sheets/merge", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					sourceIds: mergeSelectedIds,
					title: mergeTitle.trim() || undefined,
					course: mergeCourse.trim() || undefined,
					deduplicateWithAi: mergeUseAi,
					deleteSources: mergeDeleteSources,
				}),
			});
			const data = (await res.json()) as {
				sheet?: FormulaSheet;
				mergedCount?: number;
				aiDeduplicated?: boolean;
				model?: string;
				error?: string;
			};
			if (!res.ok || !data.sheet) throw new Error(data.error ?? "Merge failed");
			setMergeMode(false);
			setMergeSelectedIds([]);
			setMergeTitle("");
			notifyFormulaSheetsChanged(data.sheet.id);
			await loadList(data.sheet.id);
			setSelectedId(data.sheet.id);
			setStatus(
				data.aiDeduplicated
					? `Merged ${data.mergedCount ?? 0} sheets into "${data.sheet.title}" with AI deduplication (${data.model ?? "model"}).`
					: `Merged ${data.mergedCount ?? 0} sheets into "${data.sheet.title}".`,
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Merge failed");
			setStatus(null);
		} finally {
			setMerging(false);
		}
	};

	const handleCreate = async () => {
		setError(null);
		setStatus(null);
		setImportReport([]);
		try {
			const res = await fetch("/api/formula-sheets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: "New Exam Formula Sheet", course: batchCourse.trim(), markdown: "" }),
			});
			const data = (await res.json()) as { sheet?: FormulaSheet; error?: string };
			if (!res.ok || !data.sheet) throw new Error(data.error ?? "Create failed");
			notifyFormulaSheetsChanged(data.sheet.id);
			await loadList(data.sheet.id);
			setSelectedId(data.sheet.id);
			setStatus("Created a new sheet. Drop exam PDFs or screenshots — AI locates formula pages visually.");
		} catch (e) {
			setError(e instanceof Error ? e.message : "Create failed");
		}
	};

	const handleSave = async () => {
		if (!sheet) return;
		if (!title.trim()) {
			setError("Sheet title is required");
			return;
		}
		setSaving(true);
		setError(null);
		setStatus(null);
		try {
			const res = await fetch(`/api/formula-sheets/${sheet.id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: title.trim(), course: course.trim(), markdown }),
			});
			const data = (await res.json()) as { sheet?: FormulaSheet; error?: string };
			if (!res.ok || !data.sheet) throw new Error(data.error ?? "Save failed");
			setSheet(data.sheet);
			setDirty(false);
			setStatus("Saved.");
			notifyFormulaSheetsChanged(data.sheet.id);
			await loadList(data.sheet.id);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Save failed");
		} finally {
			setSaving(false);
		}
	};

	const handleDelete = async () => {
		if (!sheet) return;
		setError(null);
		setStatus(null);
		setImportReport([]);
		try {
			const res = await fetch(`/api/formula-sheets/${sheet.id}`, { method: "DELETE" });
			if (!res.ok) throw new Error("Delete failed");
			const removedId = sheet.id;
			setSheet(null);
			setSelectedId(null);
			notifyFormulaSheetsChanged(removedId);
			await loadList(null);
			setStatus("Deleted formula sheet.");
		} catch (e) {
			setError(e instanceof Error ? e.message : "Delete failed");
		}
	};

	const handleBatchImport = useCallback(async (files: FileList | File[]) => {
		const list = Array.from(files);
		if (list.length === 0) return;
		setUploading(true);
		setError(null);
		setImportReport([]);
		setStatus(`AI is visually reading ${list.length} file(s) to locate formula sheet pages…`);
		try {
			const form = new FormData();
			form.set("mode", batchMode);
			if (batchCourse.trim()) form.set("course", batchCourse.trim());
			if (showManualPages && manualPageSpec.trim()) form.set("pageSpec", manualPageSpec.trim());
			for (const f of list) form.append("files", f);
			const res = await fetch("/api/formula-sheets/batch-import", {
				method: "POST",
				body: form,
			});
			const data = (await res.json()) as { sheets?: FormulaSheet[]; results?: ImportResultLine[]; error?: string };
			if (data.results) setImportReport(data.results);
			if (!res.ok || !data.sheets?.length) throw new Error(data.error ?? "Batch import failed");

			const created = data.sheets;
			notifyFormulaSheetsChanged();
			await loadList(created[0]!.id);
			setSelectedId(created[0]!.id);

			if (autoTranscribeBatch) {
				setExtracting(true);
				let okCount = 0;
				const failedNames: string[] = [];
				for (let i = 0; i < created.length; i++) {
					const target = created[i]!;
					setStatus(`Imported ${created.length} sheet(s). Transcribing ${i + 1}/${created.length}: ${target.title}…`);
					try {
						const extRes = await fetch("/api/formula-sheets/extract", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({ sheetId: target.id, courseHint: target.course || target.title }),
						});
						const extData = (await extRes.json()) as { markdown?: string; error?: string };
						if (!extRes.ok || !extData.markdown) {
							failedNames.push(`${target.title} (${extData.error ?? "extraction failed"})`);
							continue;
						}
						await fetch(`/api/formula-sheets/${target.id}`, {
							method: "PUT",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({ markdown: extData.markdown }),
						});
						okCount++;
					} catch (extErr) {
						failedNames.push(`${target.title} (${extErr instanceof Error ? extErr.message : "error"})`);
					}
				}
				setExtracting(false);
				notifyFormulaSheetsChanged();
				await loadList(created[0]!.id);
				await loadSheet(created[0]!.id);
				setStatus(
					failedNames.length === 0
						? `Batch import complete: created and transcribed ${okCount} formula sheet(s). Merge sheets in the same course anytime on the left.`
						: `Batch import complete: transcribed ${okCount}/${created.length}; failed: ${failedNames.join("; ")}`,
				);
			} else {
				setStatus(`Batch import complete: created ${created.length} sheet(s).`);
			}
		} catch (e) {
			setError(e instanceof Error ? e.message : "Batch import failed");
			setStatus(null);
		} finally {
			setUploading(false);
			setExtracting(false);
		}
	}, [batchMode, batchCourse, showManualPages, manualPageSpec, autoTranscribeBatch, loadList, loadSheet]);

	const uploadFilesToCurrent = useCallback(async (files: FileList | File[]) => {
		const list = Array.from(files);
		if (list.length === 0) return;
		if (!sheet) {
			await handleBatchImport(list);
			return;
		}
		setUploading(true);
		setError(null);
		setImportReport([]);
		setStatus(`AI is visually reading ${list.length} file(s) to locate formula sheet pages…`);
		try {
			const form = new FormData();
			if (showManualPages && manualPageSpec.trim()) form.set("pageSpec", manualPageSpec.trim());
			for (const f of list) form.append("files", f);
			const res = await fetch(`/api/formula-sheets/${sheet.id}/pages`, {
				method: "POST",
				body: form,
			});
			const data = (await res.json()) as {
				sheet?: FormulaSheet;
				addedCount?: number;
				results?: ImportResultLine[];
				error?: string;
			};
			if (data.results) setImportReport(data.results);
			if (!res.ok || !data.sheet) throw new Error(data.error ?? "Upload failed");
			setSheet(data.sheet);
			notifyFormulaSheetsChanged(data.sheet.id);
			await loadList(data.sheet.id);
			setStatus(
				(data.addedCount ?? 0) > 0
					? `AI located and imported ${data.addedCount} formula page(s). Click "Transcribe with AI" to convert to Markdown+LaTeX.`
					: "AI scanned all pages and found no formula sheet pages (use Page override to force specific pages).",
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Import failed");
			setStatus(null);
		} finally {
			setUploading(false);
		}
	}, [sheet, showManualPages, manualPageSpec, handleBatchImport, loadList]);

	const handleDeletePage = async (pageId: string) => {
		if (!sheet) return;
		setError(null);
		try {
			const res = await fetch(`/api/formula-sheets/${sheet.id}/pages/${pageId}`, { method: "DELETE" });
			const data = (await res.json()) as { sheet?: FormulaSheet; error?: string };
			if (!res.ok || !data.sheet) throw new Error(data.error ?? "Failed to remove page");
			setSheet(data.sheet);
			notifyFormulaSheetsChanged(data.sheet.id);
			await loadList(data.sheet.id);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Failed to remove page");
		}
	};

	const handleExtract = async () => {
		if (!sheet) return;
		if (sheet.pages.length === 0) {
			setError("Upload at least one exam PDF or screenshot first.");
			return;
		}
		setExtracting(true);
		setError(null);
		setStatus("Transcribing formula pages verbatim (filtering exam questions & deduplicating across papers)…");
		try {
			const res = await fetch("/api/formula-sheets/extract", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ sheetId: sheet.id, courseHint: course || title }),
			});
			const data = (await res.json()) as { markdown?: string; model?: string; error?: string };
			if (!res.ok || !data.markdown) throw new Error(data.error ?? "Extraction failed");
			setMarkdown(data.markdown);
			setDirty(true);
			setStatus(`Transcribed with ${data.model ?? "vision model"}. Verify symbols/subscripts against the original pages and click Save.`);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Extraction failed");
			setStatus(null);
		} finally {
			setExtracting(false);
		}
	};

	const handlePaste = useCallback((e: React.ClipboardEvent) => {
		const items = Array.from(e.clipboardData?.items ?? []);
		const imageFiles = items
			.filter((it) => it.kind === "file" && it.type.startsWith("image/"))
			.map((it) => it.getAsFile())
			.filter((f): f is File => f !== null);
		if (imageFiles.length > 0) {
			e.preventDefault();
			void uploadFilesToCurrent(imageFiles);
		}
	}, [uploadFilesToCurrent]);

	const activeSummary = useMemo(
		() => summaries.find((s) => s.id === selectedId),
		[summaries, selectedId],
	);

	return (
		<HostDialog
			open={open}
			onClose={() => { onClose(); return "closed"; }}
			aria-label="Exam Formula Sheet Library"
			frame={
				<div
					onPaste={handlePaste}
					className="relative flex h-[86vh] w-[min(1120px,95vw)] flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl"
				/>
			}
		>
			<datalist id="formula-course-options">
				{existingCourses.map((c) => <option key={c} value={c} />)}
			</datalist>

			<div className="flex items-center justify-between border-b border-border px-5 py-3.5">
				<div className="flex items-center gap-2.5">
					<BookOpenCheck className="size-4 text-primary" />
					<div>
						<h2 className="text-sm font-semibold">Exam Formula Sheet Library</h2>
						<p className="text-xs text-muted-foreground">
							Organize sheets by course, visually scan exam PDFs with AI, and merge multiple past papers of the same course with deduplication
						</p>
					</div>
				</div>
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Close" onClick={onClose}>
					<X className="size-4" />
				</Button>
			</div>

			<div className="flex min-h-0 flex-1">
				<div className="flex w-72 shrink-0 flex-col border-r border-border bg-muted/20">
					<div className="space-y-2 border-b border-border/70 p-3">
						<div className="flex items-center justify-between gap-1">
							<span className="text-xs font-medium text-muted-foreground">Sheets ({summaries.length})</span>
							<div className="flex items-center gap-1">
								<Button type="button" size="xs" variant="outline" onClick={handleCreate} title="New blank sheet">
									<Plus className="size-3.5" />
								</Button>
								<Button
									type="button"
									size="xs"
									variant={mergeMode ? "secondary" : "outline"}
									disabled={summaries.length < 2 || merging}
									onClick={() => {
										setMergeMode((v) => !v);
										setMergeSelectedIds([]);
										setMergeTitle("");
										setMergeCourse("");
									}}
									title="Select multiple scanned sheets to merge into one course sheet"
								>
									<GitMerge className="mr-1 size-3.5" />{mergeMode ? "Cancel" : "Merge"}
								</Button>
								<Button
									type="button"
									size="xs"
									variant="default"
									disabled={uploading || extracting || merging}
									onClick={() => batchInputRef.current?.click()}
								>
									<FolderUp className="mr-1 size-3.5" />Batch
								</Button>
							</div>
						</div>
						<input
							ref={batchInputRef}
							type="file"
							accept="application/pdf,.pdf,image/png,image/jpeg,image/webp"
							multiple
							className="hidden"
							onChange={(e) => {
								if (e.target.files?.length) void handleBatchImport(e.target.files);
								e.target.value = "";
							}}
						/>

						{mergeMode ? (
							<div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-2.5 text-[11px]">
								<div className="flex items-center justify-between font-medium text-foreground">
									<span>Select sheets to merge ({mergeSelectedIds.length})</span>
									{mergeSelectedIds.length > 0 && (
										<button
											type="button"
											onClick={() => setMergeSelectedIds([])}
											className="text-muted-foreground hover:text-foreground"
										>
											Clear
										</button>
									)}
								</div>
								<Input
									value={mergeCourse}
									list="formula-course-options"
									onChange={(e) => {
										const nextCourse = e.target.value;
										setMergeCourse(nextCourse);
										if (!mergeTitle.trim() || mergeTitle.endsWith("· Merged Formula Sheet")) {
											setMergeTitle(nextCourse.trim() ? `${nextCourse.trim()} · Merged Formula Sheet` : "");
										}
									}}
									placeholder="Course (e.g. Signals & Systems)"
									className="h-7 bg-background text-xs"
								/>
								<Input
									value={mergeTitle}
									onChange={(e) => setMergeTitle(e.target.value)}
									placeholder="Merged sheet title"
									className="h-7 bg-background text-xs"
								/>
								<label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
									<input
										type="checkbox"
										checked={mergeUseAi}
										onChange={(e) => setMergeUseAi(e.target.checked)}
										className="accent-primary"
									/>
									<span>Deduplicate verbatim with AI</span>
								</label>
								<label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
									<input
										type="checkbox"
										checked={mergeDeleteSources}
										onChange={(e) => setMergeDeleteSources(e.target.checked)}
										className="accent-primary"
									/>
									<span>Delete source sheets after merge</span>
								</label>
								<Button
									type="button"
									size="xs"
									className="w-full"
									disabled={mergeSelectedIds.length < 2 || merging}
									onClick={() => void handleMergeSheets()}
								>
									{merging ? (
										<><Loader2 className="mr-1 size-3.5 animate-spin" />Merging…</>
									) : (
										<><GitMerge className="mr-1 size-3.5" />Merge selected ({mergeSelectedIds.length})</>
									)}
								</Button>
							</div>
						) : (
							<div className="space-y-1.5 rounded-lg border border-border/70 bg-background/70 p-2 text-[11px]">
								<Input
									value={batchCourse}
									list="formula-course-options"
									onChange={(e) => setBatchCourse(e.target.value)}
									placeholder="Course tag for batch import (optional)"
									className="h-6 bg-transparent px-1.5 text-[11px]"
								/>
								<div className="grid grid-cols-2 gap-1">
									<button
										type="button"
										onClick={() => setBatchMode("per-file")}
										className={`rounded px-1.5 py-1 transition-colors ${
											batchMode === "per-file" ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:bg-muted"
										}`}
									>
										1 sheet / PDF
									</button>
									<button
										type="button"
										onClick={() => setBatchMode("merge")}
										className={`rounded px-1.5 py-1 transition-colors ${
											batchMode === "merge" ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:bg-muted"
										}`}
									>
										Merge on import
									</button>
								</div>
								<label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
									<input
										type="checkbox"
										checked={autoTranscribeBatch}
										onChange={(e) => setAutoTranscribeBatch(e.target.checked)}
										className="accent-primary"
									/>
									<span>Auto-transcribe with AI</span>
								</label>
							</div>
						)}
					</div>

					<div className="flex-1 overflow-y-auto p-2 space-y-2">
						{loadingList && summaries.length === 0 && (
							<div className="px-2 py-4 text-center text-xs text-muted-foreground">Loading…</div>
						)}
						{!loadingList && summaries.length === 0 && (
							<div className="rounded-lg border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
								Tag a course above and click Batch, or drop multiple exam PDFs on the right.
							</div>
						)}
						{courseGroups.map((group) => {
							const groupKey = group.uncategorized ? "__uncategorized__" : group.course;
							const collapsed = Boolean(collapsedCourses[groupKey]);
							return (
								<div key={groupKey} className="space-y-1">
									<div className="flex items-center justify-between gap-1 px-1 py-0.5 text-[11px] font-medium text-muted-foreground">
										<button
											type="button"
											onClick={() => setCollapsedCourses((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))}
											className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-foreground"
										>
											{collapsed ? <ChevronRight className="size-3 shrink-0" /> : <ChevronDown className="size-3 shrink-0" />}
											<Folder className="size-3 shrink-0 opacity-70" />
											<span className="truncate">{group.uncategorized ? "Uncategorized" : group.course}</span>
											<span className="shrink-0 opacity-70">({group.sheets.length})</span>
										</button>
										{group.sheets.length >= 2 && (
											<button
												type="button"
												onClick={() => startCourseMerge(group.course, group.sheets.map((s) => s.id))}
												className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/10"
												title="Merge all sheets in this course into one deduplicated sheet"
											>
												Merge all
											</button>
										)}
									</div>
									{!collapsed && (
										<div className="space-y-1 pl-2">
											{group.sheets.map((item) => {
												const active = item.id === selectedId;
												const isBound = item.id === boundSheetId;
												const checked = mergeSelectedIds.includes(item.id);
												return (
													<div
														key={item.id}
														onClick={() => {
															if (mergeMode) toggleMergeSelect(item.id);
															else setSelectedId(item.id);
														}}
														role="button"
														tabIndex={0}
														onKeyDown={(e) => {
															if (e.key === "Enter" || e.key === " ") {
																e.preventDefault();
																if (mergeMode) toggleMergeSelect(item.id);
																else setSelectedId(item.id);
															}
														}}
														className={`flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
															mergeMode && checked
																? "bg-primary/15 text-foreground ring-1 ring-primary/40"
																: active
																	? "bg-primary/12 text-foreground ring-1 ring-primary/30"
																	: "hover:bg-muted text-foreground/85"
														}`}
													>
														{mergeMode && (
															<input
																type="checkbox"
																checked={checked}
																onChange={() => toggleMergeSelect(item.id)}
																onClick={(e) => e.stopPropagation()}
																className="mt-0.5 shrink-0 accent-primary"
															/>
														)}
														<div className="min-w-0 flex-1">
															<div className="flex items-center justify-between gap-1">
																<span className="truncate font-medium">{item.title}</span>
																{isBound && (
																	<span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
																		Bound
																	</span>
																)}
															</div>
															<div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
																<span>{item.pageCount} img</span>
																{item.hasMarkdown && <span>· LaTeX</span>}
																{item.mustMemorizeCount > 0 && <span>· {item.mustMemorizeCount} memorize</span>}
															</div>
														</div>
													</div>
												);
											})}
										</div>
									)}
								</div>
							);
						})}
					</div>
				</div>

				<div className="flex min-w-0 flex-1 flex-col overflow-hidden">
					{!sheet && !loadingSheet ? (
						<div
							onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
							onDragLeave={() => setDragActive(false)}
							onDrop={(e) => {
								e.preventDefault();
								setDragActive(false);
								if (e.dataTransfer.files?.length) void handleBatchImport(e.dataTransfer.files);
							}}
							className={`m-6 flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-8 text-center text-sm transition-colors ${
								dragActive ? "border-primary bg-primary/8" : "border-border text-muted-foreground"
							}`}
						>
							<FolderUp className="size-9 opacity-50" />
							<div className="space-y-1">
								<p className="font-medium text-foreground">Drop multiple past exam PDFs or screenshots here</p>
								<p className="text-xs text-muted-foreground">
									AI visually scans every page to extract formula sheets; merge papers from the same course anytime on the left
								</p>
							</div>
							<div className="flex items-center gap-2">
								<Button type="button" size="sm" disabled={uploading || extracting} onClick={() => batchInputRef.current?.click()}>
									<FolderUp className="mr-1.5 size-4" />Batch Import PDFs / Images
								</Button>
								<Button type="button" size="sm" variant="outline" onClick={handleCreate}>
									<Plus className="mr-1.5 size-4" />New Blank Sheet
								</Button>
							</div>
						</div>
					) : loadingSheet || !sheet ? (
						<div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
							<Loader2 className="mr-2 size-4 animate-spin" />Loading formula sheet…
						</div>
					) : (
						<div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 gap-3.5">
							<div className="flex flex-wrap items-center gap-2">
								<Input
									value={title}
									onChange={(e) => { setTitle(e.target.value); setDirty(true); }}
									placeholder="Sheet title (e.g. Probability Final Formula Sheet)"
									className="h-8 flex-1 min-w-[180px] text-xs"
								/>
								<Input
									value={course}
									list="formula-course-options"
									onChange={(e) => { setCourse(e.target.value); setDirty(true); }}
									placeholder="Course (group & merge)"
									className="h-8 w-44 text-xs"
								/>
								{onBindSheet && (
									<Button
										type="button"
										size="xs"
										variant={boundSheetId === sheet.id ? "secondary" : "default"}
										onClick={async () => {
											if (dirty) await handleSave();
											onBindSheet(sheet.id);
											onClose();
										}}
									>
										{boundSheetId === sheet.id ? "Bound to session" : "Bind to session"}
									</Button>
								)}
								<Button type="button" size="xs" variant="outline" disabled={saving || !dirty} onClick={handleSave}>
									{saving ? "Saving…" : dirty ? "Save" : "Saved"}
								</Button>
								<Button
									type="button"
									size="icon-xs"
									variant="ghost"
									className="text-muted-foreground hover:text-destructive"
									title="Delete sheet"
									onClick={handleDelete}
								>
									<Trash2 className="size-3.5" />
								</Button>
							</div>

							<div
								onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
								onDragLeave={() => setDragActive(false)}
								onDrop={(e) => {
									e.preventDefault();
									setDragActive(false);
									if (e.dataTransfer.files?.length) void uploadFilesToCurrent(e.dataTransfer.files);
								}}
								className={`rounded-xl border p-3 space-y-2.5 transition-colors ${
									dragActive ? "border-primary bg-primary/8" : "border-border bg-muted/20"
								}`}
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="text-xs font-medium">
										Original pages ({sheet.pages.length})
										<span className="ml-2 font-normal text-muted-foreground">
											Drop/select PDFs or images (AI visually locates formula pages) · Ctrl+V
										</span>
									</div>
									<div className="flex flex-wrap items-center gap-1.5">
										<input
											ref={mixedInputRef}
											type="file"
											accept="application/pdf,.pdf,image/png,image/jpeg,image/webp"
											multiple
											className="hidden"
											onChange={(e) => {
												if (e.target.files?.length) void uploadFilesToCurrent(e.target.files);
												e.target.value = "";
											}}
										/>
										<Button
											type="button"
											size="xs"
											variant="outline"
											disabled={uploading || extracting || merging}
											onClick={() => mixedInputRef.current?.click()}
										>
											{uploading ? (
												<><Loader2 className="mr-1 size-3.5 animate-spin" />AI reading…</>
											) : (
												<><Upload className="mr-1 size-3.5" />Add PDFs / Images</>
											)}
										</Button>

										<Button
											type="button"
											size="xs"
											variant={showManualPages ? "secondary" : "ghost"}
											title="AI scans all pages by default; optionally override page numbers"
											onClick={() => setShowManualPages((v) => !v)}
										>
											<SlidersHorizontal className="mr-1 size-3" />
											{showManualPages ? "Hide override" : "Page override"}
										</Button>

										<Button
											type="button"
											size="xs"
											variant="default"
											disabled={extracting || uploading || merging || sheet.pages.length === 0}
											onClick={handleExtract}
										>
											{extracting ? (
												<><Loader2 className="mr-1 size-3.5 animate-spin" />Transcribing…</>
											) : (
												<><Sparkles className="mr-1 size-3.5" />Transcribe with AI</>
											)}
										</Button>
									</div>
								</div>

								{showManualPages && (
									<div className="flex items-center gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-1.5 text-xs">
										<span className="shrink-0 text-muted-foreground">Optional page override (blank = AI visual scan):</span>
										<Input
											value={manualPageSpec}
											onChange={(e) => setManualPageSpec(e.target.value)}
											placeholder="Leave blank for AI scan, or enter e.g. 11-12 / last 2"
											className="h-6 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
										/>
									</div>
								)}

								{importReport.length > 0 && (
									<div className="rounded-lg border border-border/70 bg-background/80 px-2.5 py-1.5 text-[11px] space-y-0.5">
										{importReport.map((r, idx) => (
											<div key={`${r.filename}-${idx}`} className={r.error ? "text-destructive" : "text-muted-foreground"}>
												<span className="font-medium text-foreground">{r.filename}</span>
												{r.error
													? `: ${r.error}`
													: r.detectionReason
														? ` → ${r.detectionReason}`
														: ` → Imported ${r.addedCount ?? r.addedPages ?? 1} page(s)`}
											</div>
										))}
									</div>
								)}

								{sheet.pages.length > 0 && (
									<div className="flex gap-2 overflow-x-auto pb-1">
										{sheet.pages.map((p, idx) => {
											const url = `/api/formula-sheets/${sheet.id}/pages/${p.id}`;
											return (
												<div key={p.id} className="group relative shrink-0 w-28 rounded-lg border border-border bg-background overflow-hidden">
													<button
														type="button"
														onClick={() => setZoomImageUrl(url)}
														className="block h-24 w-full overflow-hidden bg-muted/30"
														title="Click to zoom"
													>
														{/* eslint-disable-next-line @next/next/no-img-element */}
														<img src={url} alt={p.label ?? `Page ${idx + 1}`} className="h-full w-full object-cover" />
													</button>
													<div className="flex items-center justify-between px-1.5 py-1 text-[10px] text-muted-foreground">
														<span className="truncate">{p.label ?? `P.${idx + 1}`}</span>
														<button
															type="button"
															onClick={() => void handleDeletePage(p.id)}
															className="ml-1 text-muted-foreground hover:text-destructive"
															title="Remove page"
														>
															<X className="size-3" />
														</button>
													</div>
												</div>
											);
										})}
									</div>
								)}
							</div>

							{(error || status) && (
								<div className={`rounded-lg px-3 py-2 text-xs ${error ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-foreground"}`}>
									{error ?? status}
								</div>
							)}

							<div className="flex min-h-[280px] flex-1 flex-col rounded-xl border border-border overflow-hidden">
								<div className="flex items-center justify-between border-b border-border bg-muted/30 px-3 py-1.5">
									<span className="text-xs font-medium">Formula Sheet Content (Markdown + KaTeX)</span>
									<div className="flex items-center gap-1">
										{([
											{ id: "split", label: "Split" },
											{ id: "edit", label: "Source" },
											{ id: "preview", label: "Preview" },
										] as const).map((tab) => (
											<button
												key={tab.id}
												type="button"
												onClick={() => setEditorView(tab.id)}
												className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
													editorView === tab.id ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
												}`}
											>
												{tab.label}
											</button>
										))}
									</div>
								</div>
								<div className={`grid min-h-0 flex-1 ${editorView === "split" ? "grid-cols-2 divide-x divide-border" : "grid-cols-1"}`}>
									{editorView !== "preview" && (
										<Textarea
											value={markdown}
											onChange={(e) => { setMarkdown(e.target.value); setDirty(true); }}
											placeholder={"Paste your official exam formula sheet in Markdown + LaTeX, or drop exam PDFs and click \"Transcribe with AI\".\n\nExample:\n### Fourier Transform\n$$X(\\omega) = \\int_{-\\infty}^{\\infty} x(t) e^{-j\\omega t}\\,dt$$"}
											className="h-full min-h-[240px] resize-none rounded-none border-0 bg-transparent font-mono text-xs leading-relaxed focus-visible:ring-0"
										/>
									)}
									{editorView !== "edit" && (
										<div className="h-full min-h-[240px] overflow-y-auto p-3 text-xs">
											{markdown.trim() ? (
												<HostMarkdown text={markdown} />
											) : (
												<div className="text-muted-foreground">No transcribed formula content yet.</div>
											)}
										</div>
									)}
								</div>
							</div>

							{activeSummary && activeSummary.mustMemorizeCount > 0 && (
								<div className="text-[11px] text-muted-foreground">
									This sheet tracks {activeSummary.mustMemorizeCount} out-of-sheet must-memorize item(s) in the right panel.
								</div>
							)}
						</div>
					)}
				</div>
			</div>

			{zoomImageUrl && (
				<div
					onClick={() => setZoomImageUrl(null)}
					className="absolute inset-0 z-50 flex items-center justify-center bg-black/75 p-6"
				>
					<button
						type="button"
						onClick={() => setZoomImageUrl(null)}
						className="absolute top-4 right-4 rounded-full bg-background/90 p-1.5 text-foreground shadow"
					>
						<X className="size-4" />
					</button>
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img
						src={zoomImageUrl}
						alt="Original exam page preview"
						onClick={(e) => e.stopPropagation()}
						className="max-h-full max-w-full rounded-lg bg-white object-contain shadow-2xl"
					/>
				</div>
			)}
		</HostDialog>
	);
}
