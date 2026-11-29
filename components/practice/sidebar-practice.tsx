"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { HostDialog } from "@/components/host-dialog";
import { useServerResync } from "@/components/server-events";
import { formatScore, type PracticeSummary } from "@/src/core";
import { PRACTICE_CHANGED, listPractice, practiceActions } from "./practice-api";

/** The sidebar's right-hand note for a set. Pure, for tests. */
export function practiceRowMeta(s: Pick<PracticeSummary, "status" | "score" | "total">): string {
	if (s.status === "generating") return "writing";
	if (s.status === "grading") return "grading";
	if (s.status === "failed") return "failed";
	if (s.status === "graded" && s.score !== null) return `${formatScore(s.score)}/${formatScore(s.total)}`;
	return "to do";
}

/** Quizzes and exams, kept fresh: refetched when one changes here, and polled
 *  while any is writing or grading. */
export function usePracticeSummaries(enabled: boolean): PracticeSummary[] | null {
	const [sets, setSets] = useState<PracticeSummary[] | null>(null);
	const refresh = useCallback(() => { listPractice().then(setSets).catch(() => setSets((prev) => prev ?? [])); }, []);
	useEffect(() => { if (enabled) refresh(); }, [enabled, refresh]);
	useEffect(() => {
		window.addEventListener(PRACTICE_CHANGED, refresh);
		return () => window.removeEventListener(PRACTICE_CHANGED, refresh);
	}, [refresh]);
	useServerResync(refresh);
	const working = sets?.some((s) => s.status === "generating" || s.status === "grading") ?? false;
	useEffect(() => {
		if (!working || !enabled) return;
		const t = window.setInterval(refresh, 3000);
		return () => window.clearInterval(t);
	}, [working, enabled, refresh]);
	return sets;
}

export function PracticeRows({ sets }: { sets: PracticeSummary[] }) {
	const pathname = usePathname();
	const router = useRouter();
	const [menuFor, setMenuFor] = useState<string | null>(null);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<PracticeSummary | null>(null);
	const anchor = useRef<HTMLElement | null>(null);

	return (
		<>
			{sets.map((s) => renaming === s.id ? (
				<RenameInput key={s.id} title={s.title} onDone={(title) => {
					setRenaming(null);
					if (title && title !== s.title) void practiceActions.rename(s.id, title).catch(() => {});
				}} />
			) : (
				<button key={s.id} type="button" data-testid="practice-row" data-practice-id={s.id}
					onClick={() => router.push(`/practice/${s.id}`)}
					onContextMenu={(e) => { e.preventDefault(); anchor.current = e.currentTarget; setMenuFor(s.id); }}
					className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors duration-100 hover:bg-jlt-hover ${pathname === `/practice/${s.id}` ? "bg-jlt-active text-foreground" : "text-jlt-strong"}`}>
					<span className="min-w-0 flex-1 truncate">{s.title}</span>
					<span className="shrink-0 font-mono text-[11px] text-jlt-faint">{practiceRowMeta(s)}</span>
				</button>
			))}
			{menuFor && (
				<MenuShell onClose={() => { setMenuFor(null); return "closed"; }} anchorRef={anchor} testid="practice-context-menu" preferredSide="down"
					menuClass="lh-pop flex w-44 flex-col gap-0.5 rounded-lg border bg-card p-1.5 text-sm">
					<button type="button" onClick={() => { setRenaming(menuFor); setMenuFor(null); }}
						className="flex items-center rounded-sm px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-jlt-hover">Rename</button>
					<button type="button" onClick={() => { setDeleting(sets.find((x) => x.id === menuFor) ?? null); setMenuFor(null); }}
						className="flex items-center rounded-sm px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-jlt-hover">Delete</button>
				</MenuShell>
			)}
			<HostDialog open={deleting !== null} onClose={() => { setDeleting(null); return "closed"; }} aria-label="Delete practice"
				backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
				frame={<div className="w-[400px] max-w-[90vw] rounded-lg border border-border bg-background p-5" onClick={(e) => e.stopPropagation()} />}>
				<h2 className="mb-1.5 font-ui text-[15px] font-medium text-foreground">{`Delete "${deleting?.title ?? ""}"?`}</h2>
				<p className="mb-5 font-ui text-sm text-jlt-mute">Its problems, your uploaded work and the grades go with it.</p>
				<div className="flex justify-end gap-2">
					<button type="button" onClick={() => setDeleting(null)} className="rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground hover:bg-jlt-hover">Cancel</button>
					<button type="button" data-testid="practice-delete-confirm" onClick={() => {
						const target = deleting;
						setDeleting(null);
						if (!target) return;
						void practiceActions.remove(target.id).then(() => { if (pathname === `/practice/${target.id}`) router.push("/"); });
					}} className="rounded-sm bg-foreground px-3 py-1.5 font-ui text-[13px] font-medium text-background hover:opacity-90">Delete</button>
				</div>
			</HostDialog>
		</>
	);
}

function RenameInput({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
	const [draft, setDraft] = useState(title);
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
	return (
		<div className="flex w-full items-center rounded-sm bg-jlt-active px-2 py-1.5">
			<input ref={ref} value={draft} aria-label="Rename practice" onChange={(e) => setDraft(e.target.value)}
				onBlur={() => onDone(draft.trim() || null)}
				onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); onDone(null); } }}
				className="w-full min-w-0 border-0 border-b border-border bg-transparent px-0 text-sm text-foreground outline-none" />
		</div>
	);
}
