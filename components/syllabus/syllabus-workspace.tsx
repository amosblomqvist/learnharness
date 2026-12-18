"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	AlertCircleIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	DatabaseIcon,
	DumbbellIcon,
	ExternalLinkIcon,
	GraduationCapIcon,
	LayersIcon,
	Loader2Icon,
	NetworkIcon,
	PlusIcon,
	RefreshCwIcon,
	SearchIcon,
	SettingsIcon,
	SparklesIcon,
	SquareIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import {
	COVERAGE_STATUSES,
	type BatchExtractionState,
	type ComputedChapterView,
	type ComputedSyllabusView,
	type ComputedTopicView,
	type SyllabusSummary,
	type TopicCoverageStatus,
} from "@/src/core";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { cn } from "@/lib/utils";

interface NotebookListItem {
	id: string;
	title: string;
	sourceCount: number;
	isShared: boolean;
}

interface NotebookStatusPayload {
	enabled: boolean;
	connected: boolean;
	authenticated: boolean;
	notebooks: NotebookListItem[];
	error?: string;
}

const STATUS_META: Record<
	TopicCoverageStatus,
	{ label: string; short: string; pill: string; bar: string; dot: string }
> = {
	uncovered: {
		label: "未覆盖",
		short: "未覆盖",
		pill: "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400",
		bar: "bg-muted-foreground/20",
		dot: "bg-rose-500",
	},
	imported: {
		label: "已入图",
		short: "已入图",
		pill: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
		bar: "bg-amber-500/80",
		dot: "bg-amber-500",
	},
	taught: {
		label: "已教学",
		short: "已教学",
		pill: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400",
		bar: "bg-sky-500/85",
		dot: "bg-sky-500",
	},
	practiced: {
		label: "已练习",
		short: "已练习",
		pill: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
		bar: "bg-emerald-500",
		dot: "bg-emerald-500",
	},
};

export function SyllabusWorkspace({
	initialSyllabi,
	initialActive,
}: {
	initialSyllabi: SyllabusSummary[];
	initialActive: ComputedSyllabusView | null;
}) {
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();

	const [syllabi, setSyllabi] = useState<SyllabusSummary[]>(initialSyllabi);
	const [active, setActive] = useState<ComputedSyllabusView | null>(initialActive);
	const [selectedChapterId, setSelectedChapterId] = useState<string | null>(
		initialActive?.chapters[0]?.id ?? null,
	);
	const [selectedTopicId, setSelectedTopicId] = useState<string | null>(
		initialActive?.chapters[0]?.topics[0]?.id ?? null,
	);
	const [statusFilter, setStatusFilter] = useState<TopicCoverageStatus | "all">("all");
	const [searchQuery, setSearchQuery] = useState("");

	const [batch, setBatch] = useState<BatchExtractionState | null>(null);
	const [busyAction, setBusyAction] = useState<string | null>(null);
	const [startingTopicKey, setStartingTopicKey] = useState<string | null>(null);
	const [banner, setBanner] = useState<{ kind: "info" | "error" | "success"; text: string } | null>(null);

	// Sync modal state
	const [syncOpen, setSyncOpen] = useState(false);
	const [nlmStatus, setNlmStatus] = useState<NotebookStatusPayload | null>(null);
	const [loadingNlm, setLoadingNlm] = useState(false);
	const [pickedNotebookId, setPickedNotebookId] = useState<string>("");
	const [customTitle, setCustomTitle] = useState("");
	const [syncing, setSyncing] = useState(false);

	const refreshList = useCallback(async () => {
		const res = await fetch("/api/syllabus");
		if (!res.ok) return;
		const data = (await res.json()) as { syllabi: SyllabusSummary[] };
		setSyllabi(data.syllabi);
	}, []);

	const loadSyllabus = useCallback(async (id: string) => {
		const res = await fetch(`/api/syllabus/${encodeURIComponent(id)}`);
		if (!res.ok) return;
		const data = (await res.json()) as { syllabus: ComputedSyllabusView; batch: BatchExtractionState | null };
		setActive(data.syllabus);
		setBatch(data.batch);
		setSelectedChapterId((prev) =>
			prev && data.syllabus.chapters.some((c) => c.id === prev) ? prev : (data.syllabus.chapters[0]?.id ?? null),
		);
	}, []);

	// Poll batch extraction progress while running
	useEffect(() => {
		if (!active || !batch?.running) return;
		const timer = setInterval(() => {
			void (async () => {
				const res = await fetch(`/api/syllabus/${encodeURIComponent(active.id)}/extract-all`);
				if (!res.ok) return;
				const data = (await res.json()) as { batch: BatchExtractionState | null; syllabus: ComputedSyllabusView };
				setActive(data.syllabus);
				setBatch(data.batch);
				if (!data.batch?.running) {
					void refreshList();
				}
			})();
		}, 2500);
		return () => clearInterval(timer);
	}, [active, batch?.running, refreshList]);

	const openSyncModal = useCallback(async () => {
		setSyncOpen(true);
		setLoadingNlm(true);
		setNlmStatus(null);
		setCustomTitle("");
		try {
			const res = await fetch("/api/notebooklm/status");
			const data = (await res.json()) as NotebookStatusPayload;
			setNlmStatus(data);
			const withSources = data.notebooks.find((n) => n.sourceCount > 0) ?? data.notebooks[0];
			setPickedNotebookId(withSources?.id ?? "");
		} catch (err) {
			setNlmStatus({
				enabled: true,
				connected: false,
				authenticated: false,
				notebooks: [],
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setLoadingNlm(false);
		}
	}, []);

	const handleSyncNotebook = useCallback(
		async (notebookId: string, opts?: { title?: string; refreshExistingId?: string }) => {
			if (!notebookId) return;
			setSyncing(true);
			setBusyAction("sync");
			setBanner(null);
			try {
				const res = await fetch("/api/syllabus/sync", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						notebookId,
						...(opts?.title ? { title: opts.title } : {}),
						...(opts?.refreshExistingId ? { refreshExistingId: opts.refreshExistingId } : {}),
					}),
				});
				const data = (await res.json()) as { syllabus?: ComputedSyllabusView; error?: string };
				if (!res.ok || !data.syllabus) {
					throw new Error(data.error || `同步失败 (HTTP ${res.status})`);
				}
				setActive(data.syllabus);
				setSelectedChapterId(data.syllabus.chapters[0]?.id ?? null);
				setSelectedTopicId(data.syllabus.chapters[0]?.topics[0]?.id ?? null);
				setSyncOpen(false);
				setBanner({
					kind: "success",
					text: `已同步教辅《${data.syllabus.title}》，共抽取 ${data.syllabus.chapters.length} 章、${data.syllabus.stats.total} 个知识点。`,
				});
				await refreshList();
			} catch (err) {
				setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			} finally {
				setSyncing(false);
				setBusyAction(null);
			}
		},
		[refreshList],
	);

	const handleDeleteSyllabus = useCallback(
		async (id: string, title: string) => {
			if (!window.confirm(`确认删除教辅考纲《${title}》吗？（已导入知识图谱的命题与历史会话不会被删除）`)) {
				return;
			}
			const res = await fetch(`/api/syllabus/${encodeURIComponent(id)}`, { method: "DELETE" });
			if (!res.ok) return;
			const nextList = syllabi.filter((s) => s.id !== id);
			setSyllabi(nextList);
			if (active?.id === id) {
				if (nextList[0]) {
					await loadSyllabus(nextList[0].id);
				} else {
					setActive(null);
					setSelectedChapterId(null);
					setSelectedTopicId(null);
				}
			}
		},
		[active?.id, loadSyllabus, syllabi],
	);

	const handleExtractChapter = useCallback(
		async (chapter: ComputedChapterView) => {
			if (!active) return;
			setBusyAction(`extract:${chapter.id}`);
			setBanner({ kind: "info", text: `正在从 NotebookLM 深抽「${chapter.title}」并导入知识图谱…` });
			try {
				const res = await fetch(
					`/api/syllabus/${encodeURIComponent(active.id)}/chapters/${encodeURIComponent(chapter.id)}/extract`,
					{ method: "POST" },
				);
				const data = (await res.json()) as {
					syllabus?: ComputedSyllabusView;
					importedNodes?: number;
					importedChains?: number;
					error?: string;
				};
				if (!res.ok || !data.syllabus) {
					throw new Error(data.error || `章节抽取失败 (HTTP ${res.status})`);
				}
				setActive(data.syllabus);
				setBanner({
					kind: "success",
					text: `「${chapter.title}」已入图：新增 ${data.importedNodes ?? 0} 个命题节点、${data.importedChains ?? 0} 条推理链。`,
				});
				await refreshList();
			} catch (err) {
				setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
				await loadSyllabus(active.id);
			} finally {
				setBusyAction(null);
			}
		},
		[active, loadSyllabus, refreshList],
	);

	const handleExtractAll = useCallback(async () => {
		if (!active) return;
		setBanner(null);
		const res = await fetch(`/api/syllabus/${encodeURIComponent(active.id)}/extract-all`, { method: "POST" });
		const data = (await res.json()) as { batch?: BatchExtractionState; error?: string };
		if (!res.ok || !data.batch) {
			setBanner({ kind: "error", text: data.error || "启动批量抽取失败" });
			return;
		}
		setBatch(data.batch);
		if (data.batch.total === 0) {
			setBanner({ kind: "info", text: "所有章节均已导入知识图谱，无需重复抽取。" });
		}
	}, [active]);

	const handleCancelBatch = useCallback(async () => {
		if (!active) return;
		const res = await fetch(`/api/syllabus/${encodeURIComponent(active.id)}/extract-all`, { method: "DELETE" });
		const data = (await res.json()) as { batch?: BatchExtractionState | null };
		setBatch(data.batch ?? null);
		setBanner({ kind: "info", text: "已请求停止批量抽取（当前正在处理的章节结束后停止）。" });
	}, [active]);

	const handleAlignGraph = useCallback(async () => {
		if (!active) return;
		setBusyAction("align");
		setBanner({ kind: "info", text: "正在调用 Cheap 模型语义对齐现有知识图谱与学习会话…" });
		try {
			const res = await fetch(`/api/syllabus/${encodeURIComponent(active.id)}/align`, { method: "POST" });
			const data = (await res.json()) as {
				syllabus?: ComputedSyllabusView;
				matchedTopics?: number;
				addedNodeLinks?: number;
				addedChatLinks?: number;
				error?: string;
			};
			if (!res.ok || !data.syllabus) {
				throw new Error(data.error || `智能对齐失败 (HTTP ${res.status})`);
			}
			setActive(data.syllabus);
			setBanner({
				kind: "success",
				text: `智能对齐完成：更新 ${data.matchedTopics ?? 0} 个考点（新关联 ${data.addedNodeLinks ?? 0} 个图谱节点、${data.addedChatLinks ?? 0} 个会话）。`,
			});
			await refreshList();
		} catch (err) {
			setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
		} finally {
			setBusyAction(null);
		}
	}, [active, refreshList]);

	const handleManualStatus = useCallback(
		async (topicId: string, manualStatus: TopicCoverageStatus | null) => {
			if (!active) return;
			const res = await fetch(
				`/api/syllabus/${encodeURIComponent(active.id)}/topics/${encodeURIComponent(topicId)}`,
				{
					method: "PATCH",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ manualStatus }),
				},
			);
			const data = (await res.json()) as { syllabus?: ComputedSyllabusView; error?: string };
			if (!res.ok || !data.syllabus) {
				setBanner({ kind: "error", text: data.error || "更新状态失败" });
				return;
			}
			setActive(data.syllabus);
			await refreshList();
		},
		[active, refreshList],
	);

	const handleStartTopic = useCallback(
		async (topic: ComputedTopicView, mode: "teach" | "practice") => {
			if (!active) return;
			const key = `${topic.id}:${mode}`;
			setStartingTopicKey(key);
			setBanner(null);
			try {
				const res = await fetch(
					`/api/syllabus/${encodeURIComponent(active.id)}/topics/${encodeURIComponent(topic.id)}/start`,
					{
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ mode }),
					},
				);
				const data = (await res.json()) as { chatId?: string; turnStarted?: boolean; turnError?: string; error?: string };
				if (!res.ok || !data.chatId) {
					throw new Error(data.error || `启动会话失败 (HTTP ${res.status})`);
				}
				router.push(`/chat/${data.chatId}`);
			} catch (err) {
				setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
				setStartingTopicKey(null);
			}
		},
		[active, router],
	);

	const selectedChapter: ComputedChapterView | null = useMemo(() => {
		if (!active) return null;
		return active.chapters.find((c) => c.id === selectedChapterId) ?? active.chapters[0] ?? null;
	}, [active, selectedChapterId]);

	const filteredTopics: ComputedTopicView[] = useMemo(() => {
		if (!selectedChapter) return [];
		const q = searchQuery.trim().toLowerCase();
		return selectedChapter.topics.filter((t) => {
			if (statusFilter !== "all" && t.effectiveStatus !== statusFilter) return false;
			if (!q) return true;
			return (
				t.title.toLowerCase().includes(q) ||
				t.description.toLowerCase().includes(q) ||
				t.keyPoints.some((k) => k.toLowerCase().includes(q)) ||
				(t.sourceRef?.toLowerCase().includes(q) ?? false)
			);
		});
	}, [searchQuery, selectedChapter, statusFilter]);

	const selectedTopic: ComputedTopicView | null = useMemo(() => {
		if (!selectedChapter) return null;
		return (
			selectedChapter.topics.find((t) => t.id === selectedTopicId) ??
			filteredTopics[0] ??
			selectedChapter.topics[0] ??
			null
		);
	}, [filteredTopics, selectedChapter, selectedTopicId]);

	const unimportedCount = useMemo(
		() => active?.chapters.filter((c) => c.extractStatus !== "imported").length ?? 0,
		[active],
	);

	return (
		<div className="flex h-full min-h-0 flex-1 flex-col bg-background text-foreground">
			{/* Top header */}
			<header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-5">
				<div className="flex min-w-0 items-center gap-2.5">
					<BookOpenIcon className="size-4 shrink-0 text-muted-foreground" />
					<h1 className="font-title truncate text-lg tracking-tight">教辅考纲与知识点覆盖</h1>
					{active && (
						<span className="hidden truncate rounded-sm border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground sm:inline">
							{active.title}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<button
						type="button"
						onClick={() => openSettings("notebooklm")}
						className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<SettingsIcon className="size-3.5" />
						<span className="hidden sm:inline">NotebookLM 设置</span>
					</button>
					<button
						type="button"
						data-testid="sync-notebooklm-btn"
						onClick={() => void openSyncModal()}
						className="inline-flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-90"
					>
						<PlusIcon className="size-3.5" />
						从 NotebookLM 同步教辅
					</button>
				</div>
			</header>

			{/* Feedback banner */}
			{banner && (
				<div
					className={cn(
						"flex shrink-0 items-center justify-between gap-3 border-b px-5 py-2 text-xs",
						banner.kind === "error" && "border-destructive/30 bg-destructive/10 text-destructive",
						banner.kind === "success" && "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
						banner.kind === "info" && "border-border bg-muted/50 text-foreground",
					)}
				>
					<span className="min-w-0 truncate">{banner.text}</span>
					<button type="button" onClick={() => setBanner(null)} className="shrink-0 opacity-70 hover:opacity-100">
						<XIcon className="size-3.5" />
					</button>
				</div>
			)}

			{/* Main 3-column workspace */}
			{!active ? (
				<div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
					<div className="flex size-12 items-center justify-center rounded-full border border-border bg-muted/40">
						<BookOpenIcon className="size-5 text-muted-foreground" />
					</div>
					<div className="max-w-md space-y-1.5">
						<h2 className="font-title text-xl">尚未同步任何教辅考纲</h2>
						<p className="font-prose text-sm text-muted-foreground">
							连接 NotebookLM 中的教辅笔记本，先快速抽取「章 → 知识点」考纲骨架，再按章深抽导入 LearnHarness 知识图谱，全程追踪每个考点的四态覆盖进度。
						</p>
					</div>
					<button
						type="button"
						onClick={() => void openSyncModal()}
						className="inline-flex h-9 items-center gap-2 rounded-md bg-foreground px-4 text-xs font-medium text-background transition-opacity hover:opacity-90"
					>
						<PlusIcon className="size-4" />
						从 NotebookLM 同步第一本教辅
					</button>
				</div>
			) : (
				<div className="flex min-h-0 flex-1 overflow-hidden">
					{/* Left column: Textbooks + Chapters */}
					<aside className="flex w-64 shrink-0 flex-col border-r border-border bg-muted/10">
						{/* Textbooks selector */}
						<div className="border-b border-border p-3">
							<div className="mb-2 flex items-center justify-between">
								<span className="text-[11px] uppercase tracking-widest text-muted-foreground">已同步教辅</span>
								<span className="text-[11px] text-muted-foreground">{syllabi.length}</span>
							</div>
							<div className="flex max-h-36 flex-col gap-1 overflow-y-auto">
								{syllabi.map((item) => (
									<div
										key={item.id}
										className={cn(
											"group flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors",
											active.id === item.id
												? "bg-accent text-foreground font-medium"
												: "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
										)}
									>
										<button
											type="button"
											onClick={() => void loadSyllabus(item.id)}
											className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
										>
											<span className="truncate">{item.title}</span>
											<span className="shrink-0 font-mono text-[10px] opacity-75">
												{item.stats.learnedPercent}%
											</span>
										</button>
										<button
											type="button"
											title="删除考纲"
											onClick={() => void handleDeleteSyllabus(item.id, item.title)}
											className="shrink-0 opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
										>
											<Trash2Icon className="size-3" />
										</button>
									</div>
								))}
							</div>
						</div>

						{/* Chapters tree */}
						<div className="flex min-h-0 flex-1 flex-col p-3">
							<div className="mb-2 flex items-center justify-between">
								<span className="text-[11px] uppercase tracking-widest text-muted-foreground">章节目录</span>
								<span className="text-[11px] text-muted-foreground">{active.chapters.length} 章</span>
							</div>
							<div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-0.5">
								{active.chapters.map((chap) => {
									const isSelected = selectedChapter?.id === chap.id;
									return (
										<button
											key={chap.id}
											type="button"
											onClick={() => {
												setSelectedChapterId(chap.id);
												setSelectedTopicId(chap.topics[0]?.id ?? null);
											}}
											className={cn(
												"flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-left transition-colors",
												isSelected
													? "border-border bg-card text-foreground shadow-xs"
													: "border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
											)}
										>
											<div className="flex items-start justify-between gap-1.5">
												<span className="line-clamp-2 text-xs font-medium leading-snug">
													{chap.title}
												</span>
												<span
													className={cn(
														"mt-0.5 shrink-0 rounded px-1 py-0.5 text-[10px] leading-none",
														chap.extractStatus === "imported" && "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
														chap.extractStatus === "extracting" && "bg-sky-500/15 text-sky-600 dark:text-sky-400",
														chap.extractStatus === "error" && "bg-destructive/15 text-destructive",
														chap.extractStatus === "idle" && "bg-muted text-muted-foreground",
													)}
												>
													{chap.extractStatus === "imported"
														? "已入图"
														: chap.extractStatus === "extracting"
															? "抽取中"
															: chap.extractStatus === "error"
																? "失败"
																: "未入图"}
												</span>
											</div>
											<div className="flex items-center gap-2">
												<div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
													<div
														className="h-full bg-emerald-500 transition-all"
														style={{ width: `${chap.stats.learnedPercent}%` }}
													/>
												</div>
												<span className="shrink-0 font-mono text-[10px] text-muted-foreground">
													{chap.stats.learnedCount}/{chap.stats.total}
												</span>
											</div>
										</button>
									);
								})}
							</div>
						</div>
					</aside>

					{/* Center column: Coverage stats + Topic list */}
					<main className="flex min-w-0 flex-1 flex-col overflow-hidden">
						{/* Coverage overview + actions */}
						<div className="shrink-0 border-b border-border bg-card/40 px-5 py-4">
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="min-w-0">
									<div className="flex items-center gap-2">
										<h2 className="font-title truncate text-lg">{active.title}</h2>
										<a
											href={`https://notebook.google.com/notebook/${active.notebookId}`}
											target="_blank"
											rel="noopener noreferrer"
											title="在 NotebookLM 中打开"
											className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
										>
											NotebookLM
											<ExternalLinkIcon className="size-3" />
										</a>
									</div>
									<p className="mt-0.5 text-xs text-muted-foreground">
										数据源：{active.sources.map((s) => s.title).join("、") || "无"} · 共 {active.stats.total} 个知识点
									</p>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<button
										type="button"
										disabled={busyAction !== null}
										onClick={() => void handleAlignGraph()}
										className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40"
									>
										{busyAction === "align" ? (
											<Loader2Icon className="size-3.5 animate-spin" />
										) : (
											<SparklesIcon className="size-3.5" />
										)}
										智能对齐已有图谱
									</button>
									{batch?.running ? (
										<button
											type="button"
											onClick={() => void handleCancelBatch()}
											className="inline-flex h-8 items-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20"
										>
											<SquareIcon className="size-3" />
											停止批量抽取 ({batch.completed}/{batch.total})
										</button>
									) : (
										<button
											type="button"
											disabled={busyAction !== null || unimportedCount === 0}
											onClick={() => void handleExtractAll()}
											className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40"
										>
											<LayersIcon className="size-3.5" />
											批量抽取未入图章节 ({unimportedCount})
										</button>
									)}
									<button
										type="button"
										disabled={busyAction !== null}
										onClick={() => void handleSyncNotebook(active.notebookId, { title: active.title, refreshExistingId: active.id })}
										title="重新从 NotebookLM 刷新骨架（保留已有学习关联与手动状态）"
										className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
									>
										<RefreshCwIcon className={cn("size-3.5", busyAction === "sync" && "animate-spin")} />
									</button>
								</div>
							</div>

							{/* Batch progress bar */}
							{batch?.running && (
								<div className="mt-3 rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-700 dark:text-sky-300">
									<div className="flex items-center justify-between gap-2">
										<span className="flex items-center gap-1.5 truncate">
											<Loader2Icon className="size-3.5 shrink-0 animate-spin" />
											正在深抽并导入：{batch.currentChapterTitle || "准备中…"}
										</span>
										<span className="shrink-0 font-mono">
											{batch.completed} / {batch.total}
											{batch.failed > 0 ? `（失败 ${batch.failed}）` : ""}
										</span>
									</div>
								</div>
							)}

							{/* 4-tier coverage bar */}
							<div className="mt-4 space-y-2">
								<div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
									{active.stats.total > 0 && (
										<>
											<div
												className={cn("h-full transition-all", STATUS_META.practiced.bar)}
												style={{ width: `${(active.stats.practiced / active.stats.total) * 100}%` }}
												title={`已练习: ${active.stats.practiced}`}
											/>
											<div
												className={cn("h-full transition-all", STATUS_META.taught.bar)}
												style={{ width: `${(active.stats.taught / active.stats.total) * 100}%` }}
												title={`已教学: ${active.stats.taught}`}
											/>
											<div
												className={cn("h-full transition-all", STATUS_META.imported.bar)}
												style={{ width: `${(active.stats.imported / active.stats.total) * 100}%` }}
												title={`已入图: ${active.stats.imported}`}
											/>
										</>
									)}
								</div>
								<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
									<div className="flex flex-wrap items-center gap-1.5">
										<button
											type="button"
											onClick={() => setStatusFilter("all")}
											className={cn(
												"rounded-full border px-2.5 py-0.5 text-[11px] transition-colors",
												statusFilter === "all"
													? "border-foreground bg-foreground text-background"
													: "border-border text-muted-foreground hover:text-foreground",
											)}
										>
											全部 {active.stats.total}
										</button>
										{COVERAGE_STATUSES.map((st) => {
											const count = active.stats[st];
											const meta = STATUS_META[st];
											return (
												<button
													key={st}
													type="button"
													onClick={() => setStatusFilter(statusFilter === st ? "all" : st)}
													className={cn(
														"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors",
														statusFilter === st
															? meta.pill
															: "border-border text-muted-foreground hover:text-foreground",
													)}
												>
													<span className={cn("size-1.5 rounded-full", meta.dot)} />
													{meta.label} {count}
												</button>
											);
										})}
									</div>
									<div className="flex items-center gap-3 font-mono text-[11px] text-muted-foreground">
										<span>入图率 {active.stats.importedPercent}%</span>
										<span>教学覆盖 {active.stats.learnedPercent}%</span>
										<span>练习覆盖 {active.stats.practicedPercent}%</span>
									</div>
								</div>
							</div>
						</div>

						{/* Selected chapter toolbar + topic list */}
						{selectedChapter && (
							<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
								<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 px-5 py-3">
									<div className="min-w-0">
										<h3 className="truncate text-sm font-semibold">{selectedChapter.title}</h3>
										{selectedChapter.summary && (
											<p className="mt-0.5 truncate text-xs text-muted-foreground">{selectedChapter.summary}</p>
										)}
									</div>
									<div className="flex shrink-0 items-center gap-2">
										<div className="relative">
											<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
											<input
												type="text"
												value={searchQuery}
												onChange={(e) => setSearchQuery(e.target.value)}
												placeholder="筛选本章考点…"
												className="h-8 w-44 rounded-md border border-border bg-background pr-2 pl-8 text-xs focus:border-foreground/50 focus:outline-none"
											/>
										</div>
										<button
											type="button"
											disabled={busyAction !== null || selectedChapter.extractStatus === "extracting"}
											onClick={() => void handleExtractChapter(selectedChapter)}
											className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40"
										>
											{busyAction === `extract:${selectedChapter.id}` || selectedChapter.extractStatus === "extracting" ? (
												<Loader2Icon className="size-3.5 animate-spin" />
											) : (
												<DatabaseIcon className="size-3.5" />
											)}
											{selectedChapter.extractStatus === "imported" ? "重新抽取本章入图" : "深抽本章并导入图谱"}
										</button>
									</div>
								</div>

								<div className="flex-1 space-y-2.5 overflow-y-auto p-5">
									{filteredTopics.length === 0 ? (
										<div className="rounded-md border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
											当前筛选条件下没有匹配的知识点。
										</div>
									) : (
										filteredTopics.map((topic) => {
											const meta = STATUS_META[topic.effectiveStatus];
											const isSelected = selectedTopic?.id === topic.id;
											const teachBusy = startingTopicKey === `${topic.id}:teach`;
											const practiceBusy = startingTopicKey === `${topic.id}:practice`;
											return (
												<div
													key={topic.id}
													onClick={() => setSelectedTopicId(topic.id)}
													className={cn(
														"cursor-pointer rounded-lg border p-3.5 transition-colors",
														isSelected
															? "border-foreground/40 bg-card shadow-xs"
															: "border-border bg-card/40 hover:border-border hover:bg-card",
													)}
												>
													<div className="flex items-start justify-between gap-3">
														<div className="min-w-0 flex-1">
															<div className="flex flex-wrap items-center gap-2">
																<span
																	className={cn(
																		"inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
																		meta.pill,
																	)}
																>
																	<span className={cn("size-1.5 rounded-full", meta.dot)} />
																	{meta.label}
																	{topic.manualStatus ? " (手动)" : ""}
																</span>
																<h4 className="text-sm font-medium text-foreground">{topic.title}</h4>
																{topic.sourceRef && (
																	<span className="font-mono text-[11px] text-muted-foreground">
																		{topic.sourceRef}
																	</span>
																)}
															</div>
															{topic.description && (
																<p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
																	{topic.description}
																</p>
															)}
															<div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
																{topic.prerequisites.length > 0 && (
																	<span>前置：{topic.prerequisites.join(" / ")}</span>
																)}
																{topic.linkedNodes.length > 0 && (
																	<span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono">
																		<NetworkIcon className="size-3" />
																		{topic.linkedNodes.length} 节点
																	</span>
																)}
																{topic.linkedTeachChats.length > 0 && (
																	<span className="inline-flex items-center gap-1 rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-700 dark:text-sky-400">
																		<GraduationCapIcon className="size-3" />
																		{topic.linkedTeachChats.length} 节教学
																	</span>
																)}
																{topic.linkedPracticeChats.length > 0 && (
																	<span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-400">
																		<DumbbellIcon className="size-3" />
																		{topic.linkedPracticeChats.length} 次练习
																	</span>
																)}
															</div>
														</div>

														{/* One-click Teach & Practice */}
														<div
															className="flex shrink-0 items-center gap-1.5"
															onClick={(e) => e.stopPropagation()}
														>
															<button
																type="button"
																disabled={startingTopicKey !== null}
																onClick={() => void handleStartTopic(topic, "teach")}
																className="inline-flex h-7 items-center gap-1 rounded-md bg-foreground px-2.5 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-40"
															>
																{teachBusy ? (
																	<Loader2Icon className="size-3 animate-spin" />
																) : (
																	<GraduationCapIcon className="size-3" />
																)}
																去学
															</button>
															<button
																type="button"
																disabled={startingTopicKey !== null}
																onClick={() => void handleStartTopic(topic, "practice")}
																className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40"
															>
																{practiceBusy ? (
																	<Loader2Icon className="size-3 animate-spin" />
																) : (
																	<DumbbellIcon className="size-3" />
																)}
																练习
															</button>
														</div>
													</div>
												</div>
											);
										})
									)}
								</div>
							</div>
						)}
					</main>

					{/* Right column: Topic & Chapter Inspector */}
					<aside className="hidden w-80 shrink-0 flex-col overflow-y-auto border-l border-border bg-muted/10 p-4 xl:flex">
						{!selectedTopic ? (
							<div className="my-auto text-center text-xs text-muted-foreground">选择任意知识点查看详情</div>
						) : (
							<div className="space-y-5">
								<div>
									<div className="flex items-center justify-between gap-2">
										<span className="text-[11px] uppercase tracking-widest text-muted-foreground">考点详情</span>
										{selectedTopic.sourceRef && (
											<span className="font-mono text-[11px] text-muted-foreground">{selectedTopic.sourceRef}</span>
										)}
									</div>
									<h3 className="mt-1 font-title text-base">{selectedTopic.title}</h3>
									{selectedTopic.description && (
										<p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
											{selectedTopic.description}
										</p>
									)}
								</div>

								{/* Manual status override */}
								<div className="space-y-1.5">
									<div className="flex items-center justify-between text-[11px] text-muted-foreground">
										<span className="uppercase tracking-widest">覆盖状态</span>
										<span>自动判定：{STATUS_META[selectedTopic.autoStatus].label}</span>
									</div>
									<div className="grid grid-cols-5 gap-1">
										<button
											type="button"
											onClick={() => void handleManualStatus(selectedTopic.id, null)}
											className={cn(
												"rounded border px-1.5 py-1 text-[11px] transition-colors",
												!selectedTopic.manualStatus
													? "border-foreground bg-foreground text-background"
													: "border-border text-muted-foreground hover:text-foreground",
											)}
										>
											自动
										</button>
										{COVERAGE_STATUSES.map((st) => (
											<button
												key={st}
												type="button"
												onClick={() => void handleManualStatus(selectedTopic.id, st)}
												className={cn(
													"rounded border px-1.5 py-1 text-[11px] transition-colors",
													selectedTopic.manualStatus === st
														? STATUS_META[st].pill
														: "border-border text-muted-foreground hover:text-foreground",
												)}
											>
												{STATUS_META[st].short}
											</button>
										))}
									</div>
								</div>

								{/* Key points */}
								{selectedTopic.keyPoints.length > 0 && (
									<div className="space-y-1.5">
										<span className="text-[11px] uppercase tracking-widest text-muted-foreground">核心要点</span>
										<ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground/90">
											{selectedTopic.keyPoints.map((kp, i) => (
												<li key={i}>{kp}</li>
											))}
										</ul>
									</div>
								)}

								{/* Prerequisites */}
								{selectedTopic.prerequisites.length > 0 && (
									<div className="space-y-1.5">
										<span className="text-[11px] uppercase tracking-widest text-muted-foreground">前置依赖</span>
										<div className="flex flex-wrap gap-1.5">
											{selectedTopic.prerequisites.map((pre, i) => (
												<span key={i} className="rounded border border-border bg-background px-2 py-0.5 text-xs">
													{pre}
												</span>
											))}
										</div>
									</div>
								)}

								{/* Common mistakes */}
								{selectedTopic.commonMistakes.length > 0 && (
									<div className="space-y-1.5">
										<span className="text-[11px] uppercase tracking-widest text-muted-foreground">常见易错点</span>
										<ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-amber-700 dark:text-amber-300/90">
											{selectedTopic.commonMistakes.map((cm, i) => (
												<li key={i}>{cm}</li>
											))}
										</ul>
									</div>
								)}

								{/* Linked Sessions */}
								{(selectedTopic.linkedTeachChats.length > 0 || selectedTopic.linkedPracticeChats.length > 0) && (
									<div className="space-y-1.5">
										<span className="text-[11px] uppercase tracking-widest text-muted-foreground">关联学习会话</span>
										<div className="flex flex-col gap-1.5">
											{[...selectedTopic.linkedTeachChats, ...selectedTopic.linkedPracticeChats].map((chat) => (
												<Link
													key={chat.id}
													href={`/chat/${chat.id}`}
													className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs transition-colors hover:bg-accent"
												>
													<span className="flex min-w-0 items-center gap-1.5">
														{chat.kind === "practice" ? (
															<DumbbellIcon className="size-3 shrink-0 text-emerald-500" />
														) : (
															<GraduationCapIcon className="size-3 shrink-0 text-sky-500" />
														)}
														<span className="truncate">{chat.title}</span>
													</span>
													<ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
												</Link>
											))}
										</div>
									</div>
								)}

								{/* Linked Graph Nodes */}
								<div className="space-y-1.5">
									<div className="flex items-center justify-between">
										<span className="text-[11px] uppercase tracking-widest text-muted-foreground">
											关联图谱命题 ({selectedTopic.linkedNodes.length})
										</span>
										<Link href="/" className="text-[11px] text-muted-foreground hover:text-foreground">
											查看图谱 →
										</Link>
									</div>
									{selectedTopic.linkedNodes.length === 0 ? (
										<p className="text-xs text-muted-foreground">
											尚未关联图谱节点。点击「深抽本章并导入图谱」或「智能对齐已有图谱」。
										</p>
									) : (
										<div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
											{selectedTopic.linkedNodes.map((node) => (
												<div
													key={node.id}
													className="rounded-md border border-border bg-background p-2 text-xs"
												>
													<div className="flex items-center justify-between gap-1.5">
														<span className="font-medium">{node.name}</span>
														<span
															className={cn(
																"shrink-0 rounded px-1 py-0.5 text-[10px]",
																node.fromTeaching
																	? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
																	: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
															)}
														>
															{node.fromTeaching ? "教学产出" : "教辅导入"}
														</span>
													</div>
													<p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
														{node.statement}
													</p>
												</div>
											))}
										</div>
									)}
								</div>

								{/* Chapter Notes Preview */}
								{selectedChapter?.notesMarkdown && (
									<details className="rounded-md border border-border bg-background p-2.5 text-xs">
										<summary className="cursor-pointer font-medium text-foreground">
											查看本章已入图 Markdown 笔记
										</summary>
										<pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">
											{selectedChapter.notesMarkdown}
										</pre>
									</details>
								)}
							</div>
						)}
					</aside>
				</div>
			)}

			{/* Sync from NotebookLM Modal */}
			{syncOpen && (
				<div
					className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
					onClick={() => !syncing && setSyncOpen(false)}
				>
					<div
						className="flex w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border bg-card shadow-xl"
						onClick={(e) => e.stopPropagation()}
					>
						<div className="flex items-center justify-between border-b border-border px-5 py-3.5">
							<h2 className="font-title text-lg">从 NotebookLM 同步教辅考纲</h2>
							<button
								type="button"
								disabled={syncing}
								onClick={() => setSyncOpen(false)}
								className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
							>
								<XIcon className="size-4" />
							</button>
						</div>
						<div className="space-y-4 p-5 text-xs">
							{loadingNlm ? (
								<div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
									<Loader2Icon className="size-4 animate-spin" />
									正在连接本机 NotebookLM MCP 并拉取笔记本列表…
								</div>
							) : !nlmStatus?.authenticated ? (
								<div className="space-y-3 rounded-md border border-destructive/30 bg-destructive/10 p-4">
									<div className="flex items-center gap-2 font-medium text-destructive">
										<AlertCircleIcon className="size-4" />
										<span>NotebookLM 未连接或登录态已过期</span>
									</div>
									{nlmStatus?.error && <p className="font-mono text-[11px] text-destructive/90">{nlmStatus.error}</p>}
									<p className="text-muted-foreground">
										请检查设置里的 NotebookLM MCP 配置，或在终端运行{" "}
										<code className="rounded bg-background px-1 py-0.5">notebooklm-mcp-server auth</code> 后重试。
									</p>
									<button
										type="button"
										onClick={() => {
											setSyncOpen(false);
											openSettings("notebooklm");
										}}
										className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-accent"
									>
										<SettingsIcon className="size-3.5" />
										打开 NotebookLM 设置
									</button>
								</div>
							) : nlmStatus.notebooks.length === 0 ? (
								<p className="py-6 text-center text-muted-foreground">当前账号下还没有 NotebookLM 笔记本。</p>
							) : (
								<>
									<div className="space-y-1.5">
										<span className="block uppercase tracking-wider text-muted-foreground">选择目标笔记本</span>
										<div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
											{nlmStatus.notebooks.map((nb) => (
												<button
													key={nb.id}
													type="button"
													disabled={syncing}
													onClick={() => setPickedNotebookId(nb.id)}
													className={cn(
														"flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors",
														pickedNotebookId === nb.id
															? "border-foreground bg-accent text-foreground"
															: "border-border bg-background text-muted-foreground hover:text-foreground",
													)}
												>
													<div className="min-w-0">
														<div className="truncate font-medium text-foreground">{nb.title}</div>
														<div className="font-mono text-[10px] text-muted-foreground">{nb.id}</div>
													</div>
													<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
														{nb.sourceCount} sources
													</span>
												</button>
											))}
										</div>
									</div>

									<label className="block space-y-1">
										<span className="block uppercase tracking-wider text-muted-foreground">
											教辅显示名称（可选，留空默认使用笔记本名）
										</span>
										<input
											type="text"
											disabled={syncing}
											value={customTitle}
											onChange={(e) => setCustomTitle(e.target.value)}
											placeholder="例如：高一数学必修1（人教A版）"
											className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs focus:border-foreground/50 focus:outline-none"
										/>
									</label>

									<div className="flex items-center justify-between gap-2 pt-2">
										<span className="text-[11px] text-muted-foreground">
											阶段一仅快速抽取「章 → 知识点」骨架，入图可在看板按章触发。
										</span>
										<button
											type="button"
											disabled={!pickedNotebookId || syncing}
											onClick={() =>
												void handleSyncNotebook(pickedNotebookId, {
													title: customTitle.trim() || undefined,
												})
											}
											className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-foreground px-3.5 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-40"
										>
											{syncing ? (
												<>
													<Loader2Icon className="size-3.5 animate-spin" />
													正在抽取考纲骨架…
												</>
											) : (
												<>
													<CheckCircle2Icon className="size-3.5" />
													开始同步骨架
												</>
											)}
										</button>
									</div>
								</>
							)}
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
