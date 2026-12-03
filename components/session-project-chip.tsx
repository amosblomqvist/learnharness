"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ChevronDownIcon } from "lucide-react";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { useProject } from "@/components/project-context";
import { projectAfterMove } from "@/components/project-navigation";
import { moveSessionToProject, moveTargets } from "@/components/move-session";
import { SESSION_MOVED_EVENT, announceSessionMoved, type SessionMovedDetail } from "@/components/session-moved";

/*
 * The session page's project chip: the session's project beside its title.
 * Click lists the other projects; choosing one moves the session there, and
 * because it is the open session the current project follows. The chip lives
 * in the session top bar only, so drafts and other pages never show it.
 */

const ITEM = "flex min-w-0 items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent";

/** The menu's pure body: the other projects, or a disabled line saying there are none. */
export function SessionProjectMenuBody({ projects, sessionProjectId, onMove }: {
	projects: readonly { id: string; name: string }[];
	sessionProjectId: string;
	onMove: (projectId: string) => void;
}) {
	const targets = moveTargets(projects, sessionProjectId);
	if (targets.length === 0) {
		return <button type="button" role="menuitem" disabled data-testid="session-project-none" className={`${ITEM} cursor-default text-muted-foreground`}>No other projects</button>;
	}
	return (
		<div role="group" aria-label="Move session to project" className="flex flex-col gap-0.5">
			{targets.map((p) => (
				<button key={p.id} type="button" role="menuitem" data-testid={`session-project-option-${p.id}`} onClick={() => onMove(p.id)} className={ITEM}>
					<span className="min-w-0 truncate">{p.name}</span>
				</button>
			))}
		</div>
	);
}

export function SessionProjectChip({ chatId, projectId }: { chatId: string; projectId: string }) {
	const { projects, current, switchProject } = useProject();
	const interactions = useInteractionLayers();
	const pathname = usePathname();
	const [open, setOpen] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	// The page's own prop is the project at load; a move (here or in the
	// sidebar) changes it without reloading the page.
	const [moved, setMoved] = useState<string | null>(null);
	const anchorRef = useRef<HTMLButtonElement>(null);
	const sessionProjectId = moved ?? projectId;
	const project = projects.find((p) => p.id === sessionProjectId);

	useEffect(() => {
		const onMoved = (e: Event) => {
			const detail = (e as CustomEvent<SessionMovedDetail>).detail;
			if (detail.id === chatId) setMoved(detail.projectId);
		};
		window.addEventListener(SESSION_MOVED_EVENT, onMoved);
		return () => window.removeEventListener(SESSION_MOVED_EVENT, onMoved);
	}, [chatId]);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="session-project-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (anchorRef.current?.contains(target)) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions]);

	if (!project) return null;

	const move = async (target: string) => {
		setOpen(false);
		setFailure(null);
		const outcome = await moveSessionToProject(chatId, target);
		if (!outcome.ok) { setFailure(outcome.error); return; }
		setMoved(target);
		if (outcome.moved) {
			// The sidebar patches its list and the graph views refetch.
			announceSessionMoved({ id: chatId, projectId: target, graphRevision: outcome.graphRevision, source: "top-bar" });
			const follow = projectAfterMove(pathname, chatId, target, current);
			if (follow !== null) void switchProject(follow);
		}
	};

	return (
		<>
			<button ref={anchorRef} type="button" data-testid="session-project-chip" aria-haspopup="menu" aria-expanded={open} title="Move to another project"
				onClick={() => setOpen((o) => !o)}
				className="lh-no-drag flex min-w-0 max-w-40 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border/80 px-2 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground">
				<span className="sr-only">Project:</span>
				<span className="min-w-0 truncate">{project.name}</span>
				<ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
			</button>
			{failure && (
				<button type="button" role="alert" data-testid="session-project-error" title="Dismiss" onClick={() => setFailure(null)}
					className="lh-no-drag min-w-0 shrink truncate text-left text-xs text-error">{failure}</button>
			)}
			{open && (
				<MenuShell onClose={() => { setOpen(false); return "closed"; }} anchorRef={anchorRef} testid="session-project-menu" preferredSide="down" align="left"
					menuClass="flex w-56 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl">
					<SessionProjectMenuBody projects={projects} sessionProjectId={sessionProjectId} onMove={(id) => void move(id)} />
				</MenuShell>
			)}
		</>
	);
}
