"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useIsoLayoutEffect } from "@/components/use-iso-layout-effect";
import { useChatDrop } from "@/components/chat-drag";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronRightIcon, FolderIcon, PlusIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import type { ChatListItem, ProjectSummary } from "@/src/core";
import { capName } from "@/src/core";
import { swallowDoubleClickTail } from "@/components/double-click-tail";
import { InlineRename } from "@/components/inline-rename";
import { actionError, renameProject } from "@/components/rename";
type ProjectChats = {
	chats: ChatListItem[];
	moveChat: (id: string, projectId: string | null) => void;
	renderChat: (chat: ChatListItem) => ReactNode;
	showChats: boolean;
	/** An expanded project with no chats under the current filter. */
	emptyText?: string;
};
export function ProjectSidebar({
	projects,
	chats,
	refresh,
	moveChat,
	renderChat,
	showChats,
	emptyText,
}: { projects: ProjectSummary[]; refresh: () => void } & ProjectChats) {
	const [open, setOpen] = useState(false),
		[name, setName] = useState(""),
		[error, setError] = useState(""),
		[saving, setSaving] = useState(false);
	const router = useRouter(),
		pathname = usePathname();
	// The list is capped at 40vh: when more rows sit below the fold, its
	// bottom edge fades out, so a clipped list reads as scrollable.
	const listRef = useRef<HTMLElement>(null);
	const addRef = useRef<HTMLButtonElement>(null);
	const created = useRef(false);
	const openedAt = useRef(0);
	const [more, setMore] = useState(false);
	useEffect(() => {
		const el = listRef.current;
		if (!el) return;
		const check = () => setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
		observer?.observe(el);
		for (const child of el.children) observer?.observe(child);
		el.addEventListener("scroll", check, { passive: true });
		check();
		return () => {
			observer?.disconnect();
			el.removeEventListener("scroll", check);
		};
	}, [projects]);
	const create = async () => {
		if (!name.trim() || saving) return;
		setSaving(true);
		setError("");
		try {
			const r = await fetch("/api/projects", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name }),
			});
			const body = await r.json();
			if (!r.ok) throw new Error(body.error);
			created.current = true;
			setOpen(false);
			setName("");
			refresh();
			router.push("/project/" + body.id);
		} catch (e) {
			setError(actionError(e, "Project could not be created. Try again."));
		} finally {
			setSaving(false);
		}
	};
	return (
		<section ref={listRef} className={`mx-3 mt-2 max-h-[40vh] shrink-0 overflow-y-auto${more ? " [mask-image:linear-gradient(to_bottom,#000_calc(100%-2.5rem),transparent)]" : ""}`} aria-label="Projects">
			<div className="mb-1 flex h-8 items-center justify-between px-2 text-xs text-muted-foreground">
				<span className="uppercase tracking-widest text-muted-foreground/70">Projects</span>
				<button
					type="button"
					ref={addRef}
					aria-label="Add project"
					onClick={() => {
						created.current = false;
						openedAt.current = Date.now();
						setOpen(true);
					}}
					className="flex size-6 items-center justify-center rounded hover:bg-accent"
				>
					<PlusIcon className="size-3.5" />
				</button>
			</div>
			{projects.map((project) => (
				<ProjectFolder
					key={project.id}
					project={project}
					active={pathname === "/project/" + project.id}
					refresh={refresh}
					chats={chats.filter((chat) => chat.projectId === project.id)}
					moveChat={moveChat}
					renderChat={renderChat}
					showChats={showChats}
					emptyText={emptyText}
				/>
			))}
			<Dialog.Root
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					// Every open starts clean: no rejected name or old error.
					if (!next) {
						setName("");
						setError("");
					}
				}}
			>
				<Dialog.Portal>
					<Dialog.Overlay
						className="fixed inset-0 z-50 bg-black/50"
						// The second press of the double click that opened it keeps focus in the dialog.
						onMouseDown={(e) => { if (e.detail > 1) e.preventDefault(); }}
					/>
					<Dialog.Content
						data-lh-modal
						aria-describedby={undefined}
						// The second press of the double click that opened it is not a dismissal;
						// a dismissal's own double click must not click what was under the dialog.
						onPointerDownOutside={(e) => {
							if (Date.now() - openedAt.current < DOUBLE_CLICK_GRACE_MS) e.preventDefault();
							else swallowDoubleClickTail();
						}}
						// No Dialog.Trigger: a dismissal hands focus back to the + button
						// (a created project navigates away instead).
						onCloseAutoFocus={(e) => {
							e.preventDefault();
							if (!created.current) addRef.current?.focus();
						}}
						className="fixed left-1/2 top-1/2 z-50 w-[min(90vw,420px)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border bg-card p-6 shadow-xl"
					>
						<Dialog.Title className="text-sm font-semibold">New project</Dialog.Title>
						<form
							onSubmit={(e) => {
								e.preventDefault();
								void create();
							}}
							className="space-y-4"
						>
							<input
								aria-label="Project name"
								value={name}
								onChange={(e) => setName(capName(e.target.value))}
								autoFocus
								placeholder="Project name"
								className="lh-input w-full rounded-lg border bg-background p-3"
							/>
							{error && (
								<p role="alert" className="text-sm text-destructive">
									{error}
								</p>
							)}
							<button
								disabled={!name.trim() || saving}
								className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
							>
								Create project
							</button>
						</form>
						<Dialog.Close className="absolute right-4 top-3 text-muted-foreground" aria-label="Close new project">
							×
						</Dialog.Close>
					</Dialog.Content>
				</Dialog.Portal>
			</Dialog.Root>
		</section>
	);
}

/** A press this soon after opening is the second half of the opening double click. */
const DOUBLE_CLICK_GRACE_MS = 500;

function ProjectFolder({
	project,
	active,
	refresh,
	chats,
	moveChat,
	renderChat,
	showChats,
	emptyText = "No chats yet.",
}: { project: ProjectSummary; active: boolean; refresh: () => void } & ProjectChats) {
	const [expanded, setExpanded] = useState(false);
	// Right-click renames in place (owner, 2026-11-01).
	const [renaming, setRenaming] = useState(false);
	const [renameError, setRenameError] = useState("");
	const storageKey = "lh:project-expanded:" + project.id;
	// Restore before paint; initial rendering never overwrites a saved choice.
	useIsoLayoutEffect(() => {
		try {
			setExpanded(window.localStorage.getItem(storageKey) === "1");
		} catch {
			/* Storage can be unavailable. */
		}
	}, [storageKey]);
	const rememberExpanded = (next: boolean) => {
		setExpanded(next);
		try {
			window.localStorage.setItem(storageKey, next ? "1" : "0");
		} catch {
			/* Keep the in-memory choice. */
		}
	};
	const drop = useChatDrop((id) => {
		rememberExpanded(true);
		moveChat(id, project.id);
	});
	return (
		<div
			{...drop.handlers}
			data-project-drop={project.id}
			className={`group min-h-11 rounded-md pb-1 transition-colors ${drop.over ? "bg-accent/70" : ""}`}
		>
			<div
				onContextMenu={(event) => {
					event.preventDefault();
					setRenameError("");
					setRenaming(true);
				}}
				className={`flex min-h-10 items-center rounded-md transition-colors ${active ? "bg-accent" : "hover:bg-accent/60"}`}
			>
				<button
					type="button"
					aria-label={`${expanded ? "Collapse" : "Expand"} ${project.name}`}
					aria-expanded={expanded && showChats}
					disabled={!showChats}
					onClick={() => rememberExpanded(!expanded)}
					className="rounded p-1 text-muted-foreground hover:bg-accent"
				>
					<ChevronRightIcon className={`size-3 ${expanded ? "rotate-90" : ""}`} />
				</button>
				<Link
					href={"/project/" + project.id}
					aria-label={"Open " + project.name + " project"}
					title="Open project"
					className="flex h-10 w-6 shrink-0 items-center text-muted-foreground transition-colors hover:text-foreground"
				>
					<FolderIcon className="size-4" />
				</Link>
				{renaming ? (
					<InlineRename
						value={project.name}
						ariaLabel={"Rename " + project.name}
						className="mr-2 h-8 flex-1 font-prose text-(length:--lh-prose-size)"
						onCommit={async (name) => {
							try {
								await renameProject(project.id, name, project.name);
								refresh();
							} catch (error) {
								setRenameError(actionError(error, "Project could not be renamed. Try again."));
								throw error;
							}
						}}
						onDone={() => {
							setRenaming(false);
							setRenameError("");
						}}
					/>
				) : (
					<button
						type="button"
						aria-expanded={expanded && showChats}
						disabled={!showChats}
						onClick={() => rememberExpanded(!expanded)}
						title="Right-click to rename"
						className="min-w-0 flex-1 truncate py-2 pr-2 text-left font-prose text-(length:--lh-prose-size)"
					>
						{project.name}
					</button>
				)}
				<Link
					href={"/chat/new?project=" + project.id}
					aria-label={"New chat in " + project.name}
					className="mr-1 rounded p-1 text-muted-foreground opacity-0 hover:bg-accent group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
				>
					<PlusIcon className="size-3.5" />
				</Link>
			</div>
			{renameError && (
				<p role="alert" className="px-2 pb-1 text-xs text-destructive">
					{renameError}
				</p>
			)}
			{drop.over && (
				<p role="status" className="sr-only">
					Move chat to {project.name}
				</p>
			)}
			{expanded && showChats && (
				<div className="pl-5 pt-1">
					{chats.map(renderChat)}
					{!chats.length && <p className="px-3 py-2 text-xs text-muted-foreground">{emptyText}</p>}
				</div>
			)}
		</div>
	);
}
