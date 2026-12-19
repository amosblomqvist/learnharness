"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	BookOpenCheck,
	Check,
	CheckSquare,
	ChevronDown,
	ChevronRight,
	Code2,
	Eye,
	Folder,
	FolderInput,
	FolderUp,
	GitMerge,
	Image as ImageIcon,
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

type RightView = "detail" | "import" | "merge";
type DetailTab = "preview" | "edit" | "pages";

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

	// Primary navigation state
	const [rightView, setRightView] = useState<RightView>("detail");
	const [detailTab, setDetailTab] = useState<DetailTab>("preview");
	const [editLayout, setEditLayout] = useState<"split" | "source">("split");
	const [collapsedCourses, setCollapsedCourses] = useState<Record<string, boolean>>({});

	// Unified multi-select state (batch delete / batch recategorize / batch merge)
	const [selectMode, setSelectMode] = useState(false);
	const [selectedIds, setSelectedIds] = useState<string[]>([]);
	const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
	const [showBatchCourseBar, setShowBatchCourseBar] = useState(false);
	const [batchTargetCourse, setBatchTargetCourse] = useState("");
	const [batchBusy, setBatchBusy] = useState(false);

	// Detail editor state
	const [title, setTitle] = useState("");
	const [course, setCourse] = useState("");
	const [markdown, setMarkdown] = useState("");
	const [dirty, setDirty] = useState(false);
	const [confirmSingleDelete, setConfirmSingleDelete] = useState(false);

	// Import workspace state
	const [batchMode, setBatchMode] = useState<"per-file" | "merge">("merge");
	const [batchCourse, setBatchCourse] = useState("");
	const [autoTranscribeBatch, setAutoTranscribeBatch] = useState(true);
	const [showManualPages, setShowManualPages] = useState(false);
	const [manualPageSpec, setManualPageSpec] = useState("");
	const [dragActive, setDragActive] = useState(false);
	const [importReport, setImportReport] = useState<ImportResultLine[]>([]);

	// Merge workspace state
	const [mergeTitle, setMergeTitle] = useState("");
	const [mergeCourse, setMergeCourse] = useState("");
	const [mergeUseAi, setMergeUseAi] = useState(true);
	const [mergeDeleteSources, setMergeDeleteSources] = useState(false);
	const [merging, setMerging] = useState(false);
	const [recentMergedSources, setRecentMergedSources] = useState<{
		mergedSheetId: string;
		sourceIds: string[];
	} | null>(null);

	// Async feedback & lightbox
	const [saving, setSaving] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [extracting, setExtracting] = useState(false);
	const [status, setStatus] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);

	const mixedInputRef = useRef<HTMLInputElement>(null);
	const batchInputRef = useRef<HTMLInputElement>(null);

	const courseGroups = useMemo(() => groupFormulaSheetsByCourse(summaries), [summaries]);
	const existingCourses = useMemo(
		() => courseGroups.filter((g) => !g.uncategorized).map((g) => g.course),
		[courseGroups],
	);

	const summaryById = useMemo(() => {
		const map = new Map<string, FormulaSheetSummary>();
		for (const s of summaries) map.set(s.id, s);
		return map;
	}, [summaries]);

	const selectedSummaries = useMemo(
		() => selectedIds.map((id) => summaryById.get(id)).filter((s): s is FormulaSheetSummary => Boolean(s)),
		[selectedIds, summaryById],
	);

	const activeSummary = useMemo(
		() => (selectedId ? summaryById.get(selectedId) : undefined),
		[summaryById, selectedId],
	);

	const remainingMergedSourceIds = useMemo(() => {
		if (!recentMergedSources) return [];
		return recentMergedSources.sourceIds.filter((id) => summaryById.has(id));
	}, [recentMergedSources, summaryById]);

	const loadList = useCallback(async (preferId?: string | null) => {
		setLoadingList(true);
		try {
			const res = await fetch("/api/formula-sheets", { cache: "no-store" });
			if (!res.ok) throw new Error(`Failed to load (${res.status})`);
			const data = (await res.json()) as { sheets: FormulaSheetSummary[] };
			setSummaries(data.sheets);
			setSelectedIds((prev) => prev.filter((id) => data.sheets.some((s) => s.id === id)));
			setSelectedId((prev) => {
				const target = preferId === undefined ? prev : preferId;
				if (target && data.sheets.some((s) => s.id === target)) return target;
				return data.sheets[0]?.id ?? null;
			});
			if (data.sheets.length === 0) {
				setRightView("import");
			}
		} catch (e) {
			setError(e instanceof Error ? e.message : "Failed to load formula sheets");
		} finally {
			setLoadingList(false);
		}
	}, []);

	const loadSheet = useCallback(async (id: string) => {
		setLoadingSheet(true);
		setError(null);
		setConfirmSingleDelete(false);
		try {
			const res = await fetch(`/api/formula-sheets/${id}`, { cache: "no-store" });
			if (!res.ok) throw new Error(`Failed to read formula sheet (${res.status})`);
			const data = (await res.json()) as { sheet: FormulaSheet };
			setSheet(data.sheet);
			setTitle(data.sheet.title);
			setCourse(data.sheet.course ?? "");
			setMarkdown(data.sheet.markdown);
			setDirty(false);
			setDetailTab(!data.sheet.markdown.trim() && data.sheet.pages.length > 0 ? "pages" : "preview");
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
		setSelectMode(false);
		setSelectedIds([]);
		setConfirmBatchDelete(false);
		setShowBatchCourseBar(false);
		setConfirmSingleDelete(false);
		setRecentMergedSources(null);
		setRightView("detail");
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

	const enterSelectMode = (initialIds: string[] = []) => {
		setSelectMode(true);
		setSelectedIds(initialIds);
		setConfirmBatchDelete(false);
		setShowBatchCourseBar(false);
		setError(null);
	};

	const exitSelectMode = () => {
		setSelectMode(false);
		setSelectedIds([]);
		setConfirmBatchDelete(false);
		setShowBatchCourseBar(false);
		if (rightView === "merge") {
			setRightView(summaries.length > 0 ? "detail" : "import");
		}
	};

	const toggleSelectId = (id: string) => {
		setConfirmBatchDelete(false);
		setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
	};

	const toggleSelectGroup = (groupIds: string[]) => {
		setConfirmBatchDelete(false);
		const allSelected = groupIds.every((id) => selectedIds.includes(id));
		setSelectedIds((prev) => {
			if (allSelected) {
				return prev.filter((id) => !groupIds.includes(id));
			}
			const next = new Set(prev);
			for (const id of groupIds) next.add(id);
			return [...next];
		});
	};

	const openMergeWorkspace = (ids: string[], presetCourse?: string) => {
		const validIds = [...new Set(ids)].filter((id) => summaryById.has(id));
		const inferredCourse = presetCourse?.trim()
			|| validIds.map((id) => summaryById.get(id)?.course?.trim()).find((c): c is string => Boolean(c))
			|| "";
		setSelectMode(true);
		setSelectedIds(validIds);
		setConfirmBatchDelete(false);
		setShowBatchCourseBar(false);
		setMergeCourse(inferredCourse);
		setMergeTitle(inferredCourse ? `${inferredCourse} · Merged Exam Formula Sheet` : "Merged Exam Formula Sheet");
		setRightView("merge");
		setError(null);
		setStatus(null);
	};

	const handleBatchDelete = async (idsToDelete: string[], customSuccessMsg?: string) => {
		if (idsToDelete.length === 0) return;
		setBatchBusy(true);
		setError(null);
		setStatus(null);
		try {
			const res = await fetch("/api/formula-sheets", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ids: idsToDelete }),
			});
			const data = (await res.json()) as { deletedIds?: string[]; deletedCount?: number; error?: string };
			if (!res.ok) throw new Error(data.error ?? "Batch delete failed");
			const removed = new Set(data.deletedIds ?? idsToDelete);
			const nextPrefer = selectedId && !removed.has(selectedId) ? selectedId : null;
			if (selectedId && removed.has(selectedId)) {
				setSheet(null);
				setSelectedId(null);
			}
			setConfirmBatchDelete(false);
			setSelectedIds((prev) => prev.filter((id) => !removed.has(id)));
			if (recentMergedSources && recentMergedSources.sourceIds.every((id) => removed.has(id))) {
				setRecentMergedSources(null);
			}
			notifyFormulaSheetsChanged();
			await loadList(nextPrefer);
			setStatus(customSuccessMsg ?? `Deleted ${data.deletedCount ?? removed.size} formula sheets.`);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Batch delete failed");
		} finally {
			setBatchBusy(false);
		}
	};

	const handleBatchSetCourse = async () => {
		if (selectedIds.length === 0) return;
		setBatchBusy(true);
		setError(null);
		setStatus(null);
		try {
			const nextCourse = batchTargetCourse.trim();
			const res = await fetch("/api/formula-sheets", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ids: selectedIds, course: nextCourse }),
			});
			const data = (await res.json()) as { updatedCount?: number; error?: string };
			if (!res.ok) throw new Error(data.error ?? "Batch course update failed");
			setShowBatchCourseBar(false);
			setBatchTargetCourse("");
			notifyFormulaSheetsChanged();
			await loadList(selectedId);
			if (selectedId && selectedIds.includes(selectedId)) {
				setCourse(nextCourse);
			}
			setStatus(
				nextCourse
					? `Moved ${data.updatedCount ?? selectedIds.length} formula sheets to "${nextCourse}".`
					: `Cleared course tag on ${data.updatedCount ?? selectedIds.length} formula sheets.`,
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Batch course update failed");
		} finally {
			setBatchBusy(false);
		}
	};

	const handleMergeSheets = async () => {
		if (selectedIds.length < 2) {
			setError("Select at least 2 formula sheets to merge.");
			return;
		}
		const sourceSnapshot = [...selectedIds];
		setMerging(true);
		setError(null);
		setStatus(
			mergeUseAi
				? `Merging ${sourceSnapshot.length} sheets with verbatim AI deduplication…`
				: `Merging ${sourceSnapshot.length} sheets…`,
		);
		try {
			const res = await fetch("/api/formula-sheets/merge", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					sourceIds: sourceSnapshot,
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
			setSelectMode(false);
			setSelectedIds([]);
			setMergeTitle("");
			setRightView("detail");
			setRecentMergedSources(
				mergeDeleteSources ? null : { mergedSheetId: data.sheet.id, sourceIds: sourceSnapshot },
			);
			notifyFormulaSheetsChanged(data.sheet.id);
			await loadList(data.sheet.id);
			setSelectedId(data.sheet.id);
			setStatus(
				data.aiDeduplicated
					? `Merged ${data.mergedCount ?? 0} sheets into "${data.sheet.title}" (${data.model ?? "AI"} verbatim deduplication, page images deduplicated by hash).${mergeDeleteSources ? " Source sheets removed." : ""}`
					: `Merged ${data.mergedCount ?? 0} sheets into "${data.sheet.title}".${mergeDeleteSources ? " Source sheets removed." : ""}`,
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
			setSelectMode(false);
			setRightView("detail");
			notifyFormulaSheetsChanged(data.sheet.id);
			await loadList(data.sheet.id);
			setSelectedId(data.sheet.id);
			setDetailTab("pages");
			setStatus("Created a blank sheet. Drop PDFs/screenshots in Original Pages or switch to Edit Source.");
		} catch (e) {
			setError(e instanceof Error ? e.message : "Create failed");
		}
	};

	const handleSave = async () => {
		if (!sheet) return;
		if (!title.trim()) {
			setError("Please enter a title for this formula sheet.");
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
			setStatus("Saved changes.");
			notifyFormulaSheetsChanged(data.sheet.id);
			await loadList(data.sheet.id);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Save failed");
		} finally {
			setSaving(false);
		}
	};

	const handleDeleteCurrent = async () => {
		if (!sheet) return;
		setError(null);
		setStatus(null);
		setImportReport([]);
		setConfirmSingleDelete(false);
		try {
			const res = await fetch(`/api/formula-sheets/${sheet.id}`, { method: "DELETE" });
			if (!res.ok) throw new Error("Delete failed");
			const removedId = sheet.id;
			setSheet(null);
			setSelectedId(null);
			notifyFormulaSheetsChanged(removedId);
			await loadList(null);
			setStatus("Formula sheet deleted.");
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
		setStatus(`Scanning ${list.length} file(s) visually with AI to locate formula sheet pages…`);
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
					setStatus(`Imported ${created.length} sheet(s). AI transcribing ${i + 1}/${created.length}: ${target.title}…`);
					try {
						const extRes = await fetch("/api/formula-sheets/extract", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({ sheetId: target.id, courseHint: target.course || target.title }),
						});
						const extData = (await extRes.json()) as { markdown?: string; error?: string };
						if (!extRes.ok || !extData.markdown) {
							failedNames.push(`${target.title} (${extData.error ?? "extract failed"})`);
							continue;
						}
						await fetch(`/api/formula-sheets/${target.id}`, {
							method: "PUT",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({ markdown: extData.markdown }),
						});
						okCount++;
					} catch (extErr) {
						failedNames.push(`${target.title} (${extErr instanceof Error ? extErr.message : "extract error"})`);
					}
				}
				setExtracting(false);
				notifyFormulaSheetsChanged();
				await loadList(created[0]!.id);
				await loadSheet(created[0]!.id);
				setRightView("detail");
				setDetailTab("preview");
				setStatus(
					failedNames.length === 0
						? `Imported and transcribed ${okCount} formula sheet(s).${created.length > 1 ? " Use Select in the sidebar to merge or clean up sheets." : ""}`
						: `Import complete: transcribed ${okCount}/${created.length}; failed: ${failedNames.join("; ")}`,
				);
			} else {
				setRightView("detail");
				setDetailTab("pages");
				setStatus(`Imported ${created.length} sheet(s). Click "AI Transcribe" in Original Pages when ready.`);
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
		if (!sheet || rightView === "import") {
			await handleBatchImport(list);
			return;
		}
		setUploading(true);
		setError(null);
		setImportReport([]);
		setStatus(`Scanning ${list.length} file(s) visually with AI to locate formula pages…`);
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
					? `Added ${data.addedCount} formula page(s). Click "AI Transcribe" to update the formatted Markdown.`
					: "AI scanned all pages and found no formula sheet pages (use Manual pages to override).",
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Upload failed");
			setStatus(null);
		} finally {
			setUploading(false);
		}
	}, [sheet, rightView, showManualPages, manualPageSpec, handleBatchImport, loadList]);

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
			setError("Upload at least one exam PDF or screenshot in Original Pages first.");
			return;
		}
		setExtracting(true);
		setError(null);
		setStatus("Transcribing verbatim with vision model (filtering exam questions, deduplicating, no external formulas)…");
		try {
			const res = await fetch("/api/formula-sheets/extract", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ sheetId: sheet.id, courseHint: course || title }),
			});
			const data = (await res.json()) as { markdown?: string; model?: string; error?: string };
			if (!res.ok || !data.markdown) throw new Error(data.error ?? "Transcription failed");
			setMarkdown(data.markdown);
			setDirty(true);
			setDetailTab("preview");
			setStatus(`Transcribed by ${data.model ?? "vision model"}. Review symbols and click Save.`);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Transcription failed");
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

	const anyBusy = uploading || extracting || merging || batchBusy;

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

			{/* Hidden file inputs */}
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

			{/* Header */}
			<div className="flex items-center justify-between border-b border-border px-5 py-3">
				<div className="flex items-center gap-2.5">
					<BookOpenCheck className="size-4 text-primary" />
					<div className="flex items-baseline gap-2">
						<h2 className="text-sm font-semibold">Exam Formula Sheet Library</h2>
						<span className="text-xs text-muted-foreground">
							Course folders · AI visual PDF scan · merge & batch management
						</span>
					</div>
				</div>
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Close" onClick={onClose}>
					<X className="size-4" />
				</Button>
			</div>

			{/* Body */}
			<div className="flex min-h-0 flex-1">
				{/* Left sidebar: clean directory + unified multi-select footer */}
				<div className="flex w-72 shrink-0 flex-col border-r border-border bg-muted/15">
					{/* Compact top toolbar */}
					<div className="flex items-center gap-1.5 border-b border-border/70 p-2.5">
						<Button
							type="button"
							size="xs"
							variant={rightView === "import" ? "secondary" : "default"}
							className="flex-1"
							disabled={anyBusy}
							onClick={() => {
								setSelectMode(false);
								setSelectedIds([]);
								setRightView("import");
								setError(null);
							}}
						>
							<FolderUp className="mr-1.5 size-3.5" />Import PDFs
						</Button>
						<Button
							type="button"
							size="xs"
							variant={selectMode ? "secondary" : "outline"}
							disabled={summaries.length === 0 || anyBusy}
							onClick={() => (selectMode ? exitSelectMode() : enterSelectMode())}
							title="Select multiple sheets to merge, recategorize, or delete"
						>
							<CheckSquare className="mr-1 size-3.5" />{selectMode ? "Done" : "Select"}
						</Button>
						<Button
							type="button"
							size="icon-xs"
							variant="outline"
							disabled={anyBusy}
							onClick={handleCreate}
							title="New blank formula sheet"
						>
							<Plus className="size-3.5" />
						</Button>
					</div>

					{/* Course-grouped formula sheet tree */}
					<div className="flex-1 overflow-y-auto p-2 space-y-2">
						{loadingList && summaries.length === 0 && (
							<div className="px-2 py-6 text-center text-xs text-muted-foreground">Loading…</div>
						)}
						{!loadingList && summaries.length === 0 && (
							<div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
								No formula sheets yet. Drop past exam PDFs or screenshots on the right.
							</div>
						)}
						{courseGroups.map((group) => {
							const groupKey = group.uncategorized ? "__uncategorized__" : group.course;
							const collapsed = Boolean(collapsedCourses[groupKey]);
							const groupIds = group.sheets.map((s) => s.id);
							const allGroupSelected = groupIds.length > 0 && groupIds.every((id) => selectedIds.includes(id));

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

										{selectMode ? (
											<button
												type="button"
												onClick={() => toggleSelectGroup(groupIds)}
												className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/10"
											>
												{allGroupSelected ? "Unselect" : "Select all"}
											</button>
										) : group.sheets.length >= 2 ? (
											<button
												type="button"
												disabled={anyBusy}
												onClick={() => openMergeWorkspace(groupIds, group.course)}
												className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/10"
												title="Merge all sheets in this group into one deduplicated sheet"
											>
												Merge
											</button>
										) : null}
									</div>

									{!collapsed && (
										<div className="space-y-0.5 pl-1.5">
											{group.sheets.map((item) => {
												const active = rightView === "detail" && item.id === selectedId;
												const isBound = item.id === boundSheetId;
												const checked = selectedIds.includes(item.id);
												return (
													<div
														key={item.id}
														onClick={() => {
															if (selectMode) {
																toggleSelectId(item.id);
															} else {
																setSelectedId(item.id);
																setRightView("detail");
															}
														}}
														role="button"
														tabIndex={0}
														onKeyDown={(e) => {
															if (e.key === "Enter" || e.key === " ") {
																e.preventDefault();
																if (selectMode) toggleSelectId(item.id);
																else {
																	setSelectedId(item.id);
																	setRightView("detail");
																}
															}
														}}
														className={`flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
															selectMode && checked
																? "bg-primary/15 text-foreground ring-1 ring-primary/40"
																: active
																	? "bg-primary/12 text-foreground ring-1 ring-primary/30"
																	: "hover:bg-muted text-foreground/85"
														}`}
													>
														{selectMode && (
															<input
																type="checkbox"
																checked={checked}
																onChange={() => toggleSelectId(item.id)}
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
																<span>{item.pageCount} {item.pageCount === 1 ? "page" : "pages"}</span>
																{item.hasMarkdown && <span>· formatted</span>}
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

					{/* Unified multi-select bottom action bar */}
					{selectMode && (
						<div className="space-y-2 border-t border-border bg-background/90 p-2.5 text-xs">
							<div className="flex items-center justify-between text-[11px] text-muted-foreground">
								<span>Selected <strong className="text-foreground">{selectedIds.length}</strong> / {summaries.length}</span>
								<div className="flex items-center gap-2">
									{selectedIds.length < summaries.length && (
										<button
											type="button"
											onClick={() => setSelectedIds(summaries.map((s) => s.id))}
											className="text-primary hover:underline"
										>
											All
										</button>
									)}
									{selectedIds.length > 0 && (
										<button
											type="button"
											onClick={() => { setSelectedIds([]); setConfirmBatchDelete(false); }}
											className="hover:text-foreground"
										>
											Clear
										</button>
									)}
								</div>
							</div>

							{showBatchCourseBar && (
								<div className="flex items-center gap-1">
									<Input
										value={batchTargetCourse}
										list="formula-course-options"
										onChange={(e) => setBatchTargetCourse(e.target.value)}
										placeholder="Course name (empty = uncategorized)"
										className="h-7 flex-1 text-xs"
									/>
									<Button
										type="button"
										size="xs"
										disabled={selectedIds.length === 0 || batchBusy}
										onClick={() => void handleBatchSetCourse()}
									>
										Apply
									</Button>
								</div>
							)}

							{confirmBatchDelete ? (
								<div className="space-y-1.5 rounded-lg border border-destructive/40 bg-destructive/10 p-2">
									<p className="text-[11px] font-medium text-destructive">
										Permanently delete {selectedIds.length} selected sheet(s) and their pages?
									</p>
									<div className="flex items-center justify-end gap-1.5">
										<Button type="button" size="xs" variant="ghost" onClick={() => setConfirmBatchDelete(false)}>
											Cancel
										</Button>
										<Button
											type="button"
											size="xs"
											variant="destructive"
											disabled={batchBusy}
											onClick={() => void handleBatchDelete(selectedIds)}
										>
											{batchBusy ? <Loader2 className="mr-1 size-3 animate-spin" /> : null}
											Delete
										</Button>
									</div>
								</div>
							) : (
								<div className="grid grid-cols-3 gap-1">
									<Button
										type="button"
										size="xs"
										variant={rightView === "merge" ? "default" : "outline"}
										disabled={selectedIds.length < 2 || anyBusy}
										onClick={() => openMergeWorkspace(selectedIds)}
										title="Select at least 2 sheets to merge"
									>
										<GitMerge className="mr-1 size-3" />Merge
									</Button>
									<Button
										type="button"
										size="xs"
										variant={showBatchCourseBar ? "secondary" : "outline"}
										disabled={selectedIds.length === 0 || anyBusy}
										onClick={() => setShowBatchCourseBar((v) => !v)}
										title="Set course for selected sheets"
									>
										<FolderInput className="mr-1 size-3" />Course
									</Button>
									<Button
										type="button"
										size="xs"
										variant="outline"
										className="text-destructive hover:bg-destructive/10 hover:text-destructive"
										disabled={selectedIds.length === 0 || anyBusy}
										onClick={() => setConfirmBatchDelete(true)}
										title="Delete selected sheets"
									>
										<Trash2 className="mr-1 size-3" />Delete
									</Button>
								</div>
							)}
						</div>
					)}
				</div>

				{/* Right main workspace: 3 clean mutually-exclusive views */}
				<div className="flex min-w-0 flex-1 flex-col overflow-hidden">
					{/* Compact status / error banner */}
					{(error || status) && (
						<div className={`flex items-center justify-between gap-2 border-b border-border/60 px-4 py-2 text-xs ${error ? "bg-destructive/10 text-destructive" : "bg-primary/8 text-foreground"}`}>
							<span className="min-w-0 flex-1">{error ?? status}</span>
							<button
								type="button"
								onClick={() => { setError(null); setStatus(null); }}
								className="shrink-0 opacity-70 hover:opacity-100"
								aria-label="Dismiss message"
							>
								<X className="size-3.5" />
							</button>
						</div>
					)}

					{/* Post-merge cleanup shortcut banner when source sheets were kept */}
					{rightView === "detail" &&
						recentMergedSources &&
						sheet?.id === recentMergedSources.mergedSheetId &&
						remainingMergedSourceIds.length > 0 && (
							<div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/30 bg-primary/8 px-4 py-2 text-xs">
								<span className="text-foreground">
									Merge complete. Once you have reviewed the merged sheet, you can remove the{" "}
									<strong>{remainingMergedSourceIds.length}</strong> original source sheets in one click:
								</span>
								<div className="flex items-center gap-1.5">
									<Button
										type="button"
										size="xs"
										variant="destructive"
										disabled={batchBusy}
										onClick={() =>
											void handleBatchDelete(
												remainingMergedSourceIds,
												`Removed ${remainingMergedSourceIds.length} original source sheets.`,
											)
										}
									>
										{batchBusy ? (
											<><Loader2 className="mr-1 size-3 animate-spin" />Removing…</>
										) : (
											<><Trash2 className="mr-1 size-3" />Delete {remainingMergedSourceIds.length} Source Sheets</>
										)}
									</Button>
									<Button
										type="button"
										size="xs"
										variant="ghost"
										onClick={() => setRecentMergedSources(null)}
									>
										Keep
									</Button>
								</div>
							</div>
						)}

					{/* VIEW 1: Dedicated Import Workspace */}
					{rightView === "import" ? (
						<div className="flex flex-1 flex-col overflow-y-auto p-6">
							<div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
								<div className="space-y-1">
									<h3 className="text-base font-semibold">Import Past Exam PDFs or Screenshots</h3>
									<p className="text-xs text-muted-foreground">
										AI visually inspects every page to locate official formula sheets, skips question-only pages, and transcribes formulas verbatim into Markdown + KaTeX.
									</p>
								</div>

								{/* Clean 2-column options card */}
								<div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-muted/20 p-4 sm:grid-cols-2">
									<div className="space-y-1">
										<label className="text-xs font-medium text-foreground">Course (optional)</label>
										<Input
											value={batchCourse}
											list="formula-course-options"
											onChange={(e) => setBatchCourse(e.target.value)}
											placeholder="e.g. Electronic Devices, Signals"
											className="h-8 bg-background text-xs"
										/>
									</div>
									<div className="space-y-1">
										<label className="text-xs font-medium text-foreground">Multiple files</label>
										<div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-background p-0.5 text-xs">
											<button
												type="button"
												onClick={() => setBatchMode("merge")}
												className={`rounded-md px-2 py-1 transition-colors ${
													batchMode === "merge"
														? "bg-primary/15 font-medium text-primary"
														: "text-muted-foreground hover:text-foreground"
												}`}
											>
												Merge into one
											</button>
											<button
												type="button"
												onClick={() => setBatchMode("per-file")}
												className={`rounded-md px-2 py-1 transition-colors ${
													batchMode === "per-file"
														? "bg-primary/15 font-medium text-primary"
														: "text-muted-foreground hover:text-foreground"
												}`}
											>
												One per file
											</button>
										</div>
									</div>

									<div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2 pt-1 border-t border-border/60">
										<label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
											<input
												type="checkbox"
												checked={autoTranscribeBatch}
												onChange={(e) => setAutoTranscribeBatch(e.target.checked)}
												className="accent-primary"
											/>
											<span>Auto-transcribe formulas with AI after import (recommended)</span>
										</label>
										<button
											type="button"
											onClick={() => setShowManualPages((v) => !v)}
											className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
										>
											<SlidersHorizontal className="size-3" />
											{showManualPages ? "Hide manual pages" : "Advanced: manual pages"}
										</button>
									</div>

									{showManualPages && (
										<div className="sm:col-span-2 flex items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs">
											<span className="shrink-0 text-muted-foreground">Page override (blank = AI auto):</span>
											<Input
												value={manualPageSpec}
												onChange={(e) => setManualPageSpec(e.target.value)}
												placeholder="e.g. 11-12 or last 2"
												className="h-6 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
											/>
										</div>
									)}
								</div>

								{/* Dropzone */}
								<div
									onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
									onDragLeave={() => setDragActive(false)}
									onDrop={(e) => {
										e.preventDefault();
										setDragActive(false);
										if (e.dataTransfer.files?.length) void handleBatchImport(e.dataTransfer.files);
									}}
									className={`flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
										dragActive ? "border-primary bg-primary/8" : "border-border bg-muted/10"
									}`}
								>
									{uploading || extracting ? (
										<Loader2 className="size-8 animate-spin text-primary" />
									) : (
										<FolderUp className="size-8 text-muted-foreground/70" />
									)}
									<div className="space-y-1">
										<p className="text-sm font-medium text-foreground">
											{uploading || extracting ? "AI is scanning and transcribing your exam files…" : "Drop multiple past exam PDFs or screenshots here"}
										</p>
										<p className="text-xs text-muted-foreground">
											Supports batch PDF / PNG / JPG / WEBP files, or paste screenshots with Ctrl+V
										</p>
									</div>
									<Button
										type="button"
										size="sm"
										disabled={anyBusy}
										onClick={() => batchInputRef.current?.click()}
									>
										<FolderUp className="mr-1.5 size-4" />Choose Exam Files
									</Button>
								</div>

								{importReport.length > 0 && (
									<div className="rounded-xl border border-border bg-muted/15 p-3 text-xs space-y-1">
										<div className="font-medium text-foreground">Scan results</div>
										{importReport.map((r, idx) => (
											<div key={`${r.filename}-${idx}`} className={r.error ? "text-destructive" : "text-muted-foreground"}>
												<span className="font-medium text-foreground">{r.filename}</span>
												{r.error
													? `: ${r.error}`
													: r.detectionReason
														? ` → ${r.detectionReason}`
														: ` → imported ${r.addedCount ?? r.addedPages ?? 1} page(s)`}
											</div>
										))}
									</div>
								)}
							</div>
						</div>
					) : rightView === "merge" ? (
						/* VIEW 2: Dedicated Merge Workspace */
						<div className="flex flex-1 flex-col overflow-y-auto p-6">
							<div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
								<div className="flex items-start justify-between gap-2">
									<div className="space-y-1">
										<h3 className="text-base font-semibold">Merge Formula Sheets</h3>
										<p className="text-xs text-muted-foreground">
											Toggle sheets in the sidebar to include or exclude them. Original page images are deduplicated by SHA-256 hash and must-memorize lists are combined.
										</p>
									</div>
									<Button type="button" size="xs" variant="ghost" onClick={exitSelectMode}>
										Back
									</Button>
								</div>

								{/* Selected sheets list */}
								<div className="space-y-2 rounded-xl border border-border bg-muted/15 p-4">
									<div className="flex items-center justify-between text-xs font-medium">
										<span>Selected sheets ({selectedSummaries.length})</span>
										{selectedSummaries.length < 2 && (
											<span className="text-muted-foreground">Select at least 2 sheets in the sidebar</span>
										)}
									</div>
									{selectedSummaries.length > 0 ? (
										<div className="flex flex-wrap gap-1.5">
											{selectedSummaries.map((s) => (
												<span
													key={s.id}
													className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs"
												>
													<span className="max-w-[220px] truncate font-medium">{s.title}</span>
													<span className="text-[11px] text-muted-foreground">{s.pageCount}p</span>
													<button
														type="button"
														onClick={() => toggleSelectId(s.id)}
														className="text-muted-foreground hover:text-destructive"
														title="Remove from merge"
													>
														<X className="size-3" />
													</button>
												</span>
											))}
										</div>
									) : (
										<div className="text-xs text-muted-foreground">No sheets selected yet.</div>
									)}
								</div>

								{/* Merge target config */}
								<div className="space-y-3 rounded-xl border border-border bg-background p-4">
									<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
										<div className="space-y-1">
											<label className="text-xs font-medium">Course</label>
											<Input
												value={mergeCourse}
												list="formula-course-options"
												onChange={(e) => {
													const nextCourse = e.target.value;
													setMergeCourse(nextCourse);
													if (!mergeTitle.trim() || mergeTitle.endsWith("· Merged Exam Formula Sheet")) {
														setMergeTitle(nextCourse.trim() ? `${nextCourse.trim()} · Merged Exam Formula Sheet` : "");
													}
												}}
												placeholder="e.g. Electronic Devices"
												className="h-8 text-xs"
											/>
										</div>
										<div className="space-y-1">
											<label className="text-xs font-medium">Merged sheet title</label>
											<Input
												value={mergeTitle}
												onChange={(e) => setMergeTitle(e.target.value)}
												placeholder="e.g. Electronic Devices · Merged Exam Formula Sheet"
												className="h-8 text-xs"
											/>
										</div>
									</div>

									<div className="space-y-2 pt-2 border-t border-border/60 text-xs">
										<label className="flex cursor-pointer items-center gap-2">
											<input
												type="checkbox"
												checked={mergeUseAi}
												onChange={(e) => setMergeUseAi(e.target.checked)}
												className="accent-primary"
											/>
											<span>Deduplicate verbatim with AI (keeps every official formula across exams without adding external ones)</span>
										</label>
										<label className="flex cursor-pointer items-center gap-2">
											<input
												type="checkbox"
												checked={mergeDeleteSources}
												onChange={(e) => setMergeDeleteSources(e.target.checked)}
												className="accent-primary"
											/>
											<span>Delete these {selectedSummaries.length} source sheets immediately after merging (or clean them up in one click after reviewing)</span>
										</label>
									</div>

									<div className="flex items-center justify-end gap-2 pt-2">
										<Button type="button" size="sm" variant="outline" disabled={merging} onClick={exitSelectMode}>
											Cancel
										</Button>
										<Button
											type="button"
											size="sm"
											disabled={selectedIds.length < 2 || merging}
											onClick={() => void handleMergeSheets()}
										>
											{merging ? (
												<><Loader2 className="mr-1.5 size-4 animate-spin" />Merging…</>
											) : (
												<><GitMerge className="mr-1.5 size-4" />Merge {selectedIds.length} Sheets</>
											)}
										</Button>
									</div>
								</div>
							</div>
						</div>
					) : loadingSheet || !sheet ? (
						<div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
							<Loader2 className="mr-2 size-4 animate-spin" />Loading formula sheet…
						</div>
					) : (
						/* VIEW 3: Clean Tabbed Formula Sheet Detail Workspace */
						<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
							{/* Single clean metadata + actions header */}
							<div className="flex flex-wrap items-center gap-2 border-b border-border/70 px-4 py-2.5">
								<Input
									value={title}
									onChange={(e) => { setTitle(e.target.value); setDirty(true); }}
									placeholder="Formula sheet title"
									className="h-8 min-w-[180px] flex-1 text-xs font-medium"
								/>
								<Input
									value={course}
									list="formula-course-options"
									onChange={(e) => { setCourse(e.target.value); setDirty(true); }}
									placeholder="Course"
									className="h-8 w-36 text-xs"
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
										{boundSheetId === sheet.id ? (
											<><Check className="mr-1 size-3" />Bound</>
										) : (
											"Bind to Chat"
										)}
									</Button>
								)}
								<Button type="button" size="xs" variant={dirty ? "default" : "outline"} disabled={saving || !dirty} onClick={handleSave}>
									{saving ? "Saving…" : dirty ? "Save" : "Saved"}
								</Button>
								{confirmSingleDelete ? (
									<div className="flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-1.5 py-0.5">
										<button
											type="button"
											onClick={() => void handleDeleteCurrent()}
											className="text-[11px] font-medium text-destructive hover:underline"
										>
											Confirm
										</button>
										<button
											type="button"
											onClick={() => setConfirmSingleDelete(false)}
											className="text-[11px] text-muted-foreground hover:text-foreground"
										>
											Cancel
										</button>
									</div>
								) : (
									<Button
										type="button"
										size="icon-xs"
										variant="ghost"
										className="text-muted-foreground hover:text-destructive"
										title="Delete this formula sheet"
										onClick={() => setConfirmSingleDelete(true)}
									>
										<Trash2 className="size-3.5" />
									</Button>
								)}
							</div>

							{/* Clean 3-tab switcher */}
							<div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-4 py-1.5">
								<div className="flex items-center gap-1">
									<button
										type="button"
										onClick={() => setDetailTab("preview")}
										className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors ${
											detailTab === "preview"
												? "bg-background font-medium text-foreground shadow-xs"
												: "text-muted-foreground hover:text-foreground"
										}`}
									>
										<Eye className="size-3.5" />Preview
									</button>
									<button
										type="button"
										onClick={() => setDetailTab("edit")}
										className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors ${
											detailTab === "edit"
												? "bg-background font-medium text-foreground shadow-xs"
												: "text-muted-foreground hover:text-foreground"
										}`}
									>
										<Code2 className="size-3.5" />Edit Source
									</button>
									<button
										type="button"
										onClick={() => setDetailTab("pages")}
										className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors ${
											detailTab === "pages"
												? "bg-background font-medium text-foreground shadow-xs"
												: "text-muted-foreground hover:text-foreground"
										}`}
									>
										<ImageIcon className="size-3.5" />Original Pages ({sheet.pages.length})
									</button>
								</div>

								{/* Contextual right-side tab controls */}
								<div className="flex items-center gap-1.5">
									{detailTab === "edit" && (
										<div className="flex items-center gap-0.5 rounded-md border border-border bg-background p-0.5 text-[11px]">
											<button
												type="button"
												onClick={() => setEditLayout("split")}
												className={`rounded px-2 py-0.5 ${editLayout === "split" ? "bg-muted font-medium text-foreground" : "text-muted-foreground"}`}
											>
												Split
											</button>
											<button
												type="button"
												onClick={() => setEditLayout("source")}
												className={`rounded px-2 py-0.5 ${editLayout === "source" ? "bg-muted font-medium text-foreground" : "text-muted-foreground"}`}
											>
												Source only
											</button>
										</div>
									)}
									{activeSummary && activeSummary.mustMemorizeCount > 0 && (
										<span className="text-[11px] text-muted-foreground">
											{activeSummary.mustMemorizeCount} must-memorize
										</span>
									)}
								</div>
							</div>

							{/* Tab 1: Full-width clean KaTeX preview */}
							{detailTab === "preview" && (
								<div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 text-xs leading-relaxed">
									{markdown.trim() ? (
										<HostMarkdown text={markdown} />
									) : (
										<div className="mx-auto mt-10 flex max-w-md flex-col items-center gap-3 rounded-xl border border-dashed border-border p-6 text-center text-muted-foreground">
											<p>No formatted Markdown formula sheet yet.</p>
											<div className="flex flex-wrap justify-center gap-2">
												{sheet.pages.length > 0 ? (
													<Button type="button" size="xs" disabled={extracting} onClick={handleExtract}>
														{extracting ? (
															<><Loader2 className="mr-1 size-3.5 animate-spin" />Transcribing…</>
														) : (
															<><Sparkles className="mr-1 size-3.5" />AI Transcribe {sheet.pages.length} Page(s)</>
														)}
													</Button>
												) : (
													<Button type="button" size="xs" onClick={() => setDetailTab("pages")}>
														<Upload className="mr-1 size-3.5" />Upload Exam PDF / Images
													</Button>
												)}
												<Button type="button" size="xs" variant="outline" onClick={() => setDetailTab("edit")}>
													Paste Markdown
												</Button>
											</div>
										</div>
									)}
								</div>
							)}

							{/* Tab 2: Clean Markdown + KaTeX editor */}
							{detailTab === "edit" && (
								<div className={`grid min-h-0 flex-1 ${editLayout === "split" ? "grid-cols-2 divide-x divide-border" : "grid-cols-1"}`}>
									<Textarea
										value={markdown}
										onChange={(e) => { setMarkdown(e.target.value); setDirty(true); }}
										placeholder={"Paste Markdown + LaTeX here, or upload exam pages and run AI Transcribe.\n\nExample:\n### Fourier Transform\n$$X(\\omega) = \\int_{-\\infty}^{\\infty} x(t) e^{-j\\omega t}\\,dt$$"}
										className="h-full resize-none rounded-none border-0 bg-transparent p-4 font-mono text-xs leading-relaxed focus-visible:ring-0"
									/>
									{editLayout === "split" && (
										<div className="h-full overflow-y-auto p-4 text-xs leading-relaxed">
											{markdown.trim() ? (
												<HostMarkdown text={markdown} />
											) : (
												<div className="text-muted-foreground">Live preview</div>
											)}
										</div>
									)}
								</div>
							)}

							{/* Tab 3: Original Exam Pages Grid + Append / AI Re-extract */}
							{detailTab === "pages" && (
								<div
									onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
									onDragLeave={() => setDragActive(false)}
									onDrop={(e) => {
										e.preventDefault();
										setDragActive(false);
										if (e.dataTransfer.files?.length) void uploadFilesToCurrent(e.dataTransfer.files);
									}}
									className={`flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 transition-colors ${
										dragActive ? "bg-primary/5" : ""
									}`}
								>
									{/* Pages action bar */}
									<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/20 px-3 py-2">
										<span className="text-xs text-muted-foreground">
											Drop or paste (Ctrl+V) additional exam PDFs / screenshots — AI locates formula pages automatically
										</span>
										<div className="flex flex-wrap items-center gap-1.5">
											<Button
												type="button"
												size="xs"
												variant="outline"
												disabled={anyBusy}
												onClick={() => mixedInputRef.current?.click()}
											>
												{uploading ? (
													<><Loader2 className="mr-1 size-3.5 animate-spin" />Scanning…</>
												) : (
													<><Upload className="mr-1 size-3.5" />Add PDF / Images</>
												)}
											</Button>
											<Button
												type="button"
												size="xs"
												variant={showManualPages ? "secondary" : "ghost"}
												onClick={() => setShowManualPages((v) => !v)}
											>
												<SlidersHorizontal className="mr-1 size-3" />Manual pages
											</Button>
											<Button
												type="button"
												size="xs"
												variant="default"
												disabled={anyBusy || sheet.pages.length === 0}
												onClick={handleExtract}
											>
												{extracting ? (
													<><Loader2 className="mr-1 size-3.5 animate-spin" />Transcribing…</>
												) : (
													<><Sparkles className="mr-1 size-3.5" />AI Transcribe</>
												)}
											</Button>
										</div>
									</div>

									{showManualPages && (
										<div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-xs">
											<span className="shrink-0 text-muted-foreground">Page override (blank = AI auto):</span>
											<Input
												value={manualPageSpec}
												onChange={(e) => setManualPageSpec(e.target.value)}
												placeholder="e.g. 11-12 or last 2"
												className="h-6 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
											/>
										</div>
									)}

									{importReport.length > 0 && (
										<div className="rounded-lg border border-border/70 bg-muted/15 px-3 py-2 text-[11px] space-y-0.5">
											{importReport.map((r, idx) => (
												<div key={`${r.filename}-${idx}`} className={r.error ? "text-destructive" : "text-muted-foreground"}>
													<span className="font-medium text-foreground">{r.filename}</span>
													{r.error
														? `: ${r.error}`
														: r.detectionReason
															? ` → ${r.detectionReason}`
															: ` → imported ${r.addedCount ?? r.addedPages ?? 1} page(s)`}
												</div>
											))}
										</div>
									)}

									{sheet.pages.length === 0 ? (
										<div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border p-8 text-center text-xs text-muted-foreground">
											<ImageIcon className="size-8 opacity-40" />
											<p>No original pages yet. Drop exam PDFs or click "Add PDF / Images" above.</p>
										</div>
									) : (
										<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
											{sheet.pages.map((p, idx) => {
												const url = `/api/formula-sheets/${sheet.id}/pages/${p.id}`;
												return (
													<div key={p.id} className="group relative flex flex-col overflow-hidden rounded-xl border border-border bg-background">
														<button
															type="button"
															onClick={() => setZoomImageUrl(url)}
															className="block aspect-[3/4] w-full overflow-hidden bg-muted/25"
															title="Click to inspect full resolution"
														>
															{/* eslint-disable-next-line @next/next/no-img-element */}
															<img src={url} alt={p.label ?? `Page ${idx + 1}`} className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]" />
														</button>
														<div className="flex items-center justify-between gap-1 border-t border-border/60 px-2 py-1.5 text-[11px] text-muted-foreground">
															<span className="truncate" title={p.label ?? `P.${idx + 1}`}>{p.label ?? `P.${idx + 1}`}</span>
															<button
																type="button"
																onClick={() => void handleDeletePage(p.id)}
																className="shrink-0 text-muted-foreground hover:text-destructive"
																title="Remove page"
															>
																<X className="size-3.5" />
															</button>
														</div>
													</div>
												);
											})}
										</div>
									)}
								</div>
							)}
						</div>
					)}
				</div>
			</div>

			{/* Lightbox preview for original page image */}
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
						alt="Full resolution exam page"
						onClick={(e) => e.stopPropagation()}
						className="max-h-full max-w-full rounded-lg bg-white object-contain shadow-2xl"
					/>
				</div>
			)}
		</HostDialog>
	);
}
