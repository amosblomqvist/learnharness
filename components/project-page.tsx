"use client";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRightIcon, FileIcon, FolderIcon, MessageSquareIcon, PaperclipIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { Tabs } from "radix-ui";
import { sessionMeta } from "@/components/sidebar";
import { TopBar } from "@/components/top-bar";
import { startChatDrag } from "@/components/chat-drag";
import { useChatOrganization } from "@/components/chat-organization";
import { useFileDrop } from "@/components/file-drop";
import { FileDropFeedback } from "@/components/file-drop-feedback";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { ChatListItem, ProjectView } from "@/src/core";
import { InlineRename } from "@/components/inline-rename";
import { actionError } from "@/components/rename";
import { NotFoundView } from "@/components/not-found-view";
import { APP_TITLE } from "@/lib/utils";
import { ConnectionDialog } from "@/components/settings/connection-controls";
import { clearDraft, readDraft, writeDraft } from "@/components/draft-store";
/** A project deleted here or in another window (or restored by browser Back
 *  after a delete) swaps for the not-found page, as ChatGate does for chats. */
const noSubscription = () => () => {};

export function ProjectPage({ initial }: { initial: ProjectView }) {
	const [gone, setGone] = useState(false);
	return gone ? <NotFoundView message="This project was deleted." /> : <ProjectBody initial={initial} onGone={() => setGone(true)} />;
}
function ProjectBody({ initial, onGone }: { initial: ProjectView; onGone: () => void }) {
	type Field = "name" | "instructions";
	const [project, setProject] = useState(initial);
	const [edits, setEdits] = useState<Partial<Record<Field, { value: string; expected: string }>>>({});
	const [conflicts, setConflicts] = useState<Field[]>([]);
	const [error, setError] = useState("");
	const [saved, setSaved] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [saving, setSaving] = useState(false);
	const [tab, setTab] = useState("chats");
	const [allChats, setAllChats] = useState<ChatListItem[] | null>(null);
	const chats = allChats && allChats.filter((chat) => chat.projectId === initial.id && !chat.archived);
	const [chatsError, setChatsError] = useState("");
	const [projectError, setProjectError] = useState("");
	const adopt = (next: ProjectView) => setProject((prev) => (next.updatedAt >= prev.updatedAt ? next : prev));
	const chatsRequest = useRef(0);
	const deletingHere = useRef(false); // this tab's own delete: go home, not the deleted page
	const refresh = async () => {
		const request = ++chatsRequest.current; // only the latest list request may update the view
		await Promise.all([
			fetch("/api/chats")
				.then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
				.then((body) => {
					if (request !== chatsRequest.current) return;
					setAllChats(body.chats || []);
					setChatsError("");
				})
				.catch(() => {
					if (request === chatsRequest.current) setChatsError("Could not load chats.");
				}),
			fetch("/api/projects/" + initial.id)
				.then((r) => {
					if (r.status === 404 && !deletingHere.current) onGone(); // deleted: the record never comes back
					return r.ok ? r.json() : Promise.reject(new Error(r.statusText));
				})
				.then((next) => {
					adopt(next);
					if (request === chatsRequest.current) setProjectError("");
				})
				.catch(() => {
					if (request === chatsRequest.current && !deletingHere.current) setProjectError("Could not load project details.");
				}),
		]);
	};
	// Same moves as the sidebar: queued, skipped when the chat is already here.
	const { updateError, moveStatus, chatDrop } = useChatOrganization({
		chats: allChats,
		projects: [project],
		refresh,
		dropProjectId: initial.id,
	});
	useEffect(() => {
		void refresh();
	}, [initial.id]);
	useEffect(() => {
		document.title = project.name;
		return () => {
			document.title = APP_TITLE; // not the mount-time title: the server set it to this project's
		};
	}, [project.name]);
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const eventTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const scheduleRefresh = () => {
		if (eventTimer.current) clearTimeout(eventTimer.current);
		eventTimer.current = setTimeout(() => {
			eventTimer.current = null;
			void refreshRef.current();
		}, 250);
	};
	useEffect(() => () => { if (eventTimer.current) clearTimeout(eventTimer.current); }, []);
	useServerEvent("chats-changed", scheduleRefresh);
	useServerEvent("turn-started", scheduleRefresh);
	useServerEvent("turn-settled", scheduleRefresh);
	useServerResync(() => {
		if (eventTimer.current) { clearTimeout(eventTimer.current); eventTimer.current = null; }
		void refreshRef.current();
	});
	// Unsaved instructions survive leaving the page, like the composer's draft.
	const draftKey = "project-instructions:" + initial.id;
	useLayoutEffect(() => {
		const draft = readDraft<{ value: string; expected: string }>(draftKey);
		if (typeof draft?.value === "string" && typeof draft.expected === "string" && draft.value !== initial.instructions)
			setEdits((prev) => ({ instructions: draft, ...prev }));
	}, [draftKey]);
	useEffect(() => writeDraft(draftKey, edits.instructions), [draftKey, edits.instructions]);
	const change = (field: Field, value: string) => {
		setSaved(false);
		setEdits((prev) => {
			const next = { ...prev };
			if (value === project[field]) delete next[field];
			else next[field] = { value, expected: prev[field]?.expected ?? project[field] };
			return next;
		});
	};
	const save = async (updates: object) => {
		const response = await fetch("/api/projects/" + initial.id, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(updates),
		});
		const result = await response.json();
		if (response.status === 409) {
			adopt(result.project);
			setConflicts(result.conflicts);
		}
		if (!response.ok) throw new Error(result.error || "Could not save project.");
		adopt(result);
	};
	const saveText = async () => {
		setSaving(true);
		setError("");
		setConflicts([]);
		try {
			await save({
				...Object.fromEntries(Object.entries(edits).map(([key, edit]) => [key, edit.value])),
				expected: Object.fromEntries(Object.entries(edits).map(([key, edit]) => [key, edit.expected])),
			});
			setEdits({});
			setSaved(true);
		} catch (error) {
			setError(actionError(error, "Project could not be saved. Try again."));
		} finally {
			setSaving(false);
		}
	};
	const resolveConflict = (keep: boolean) => {
		setEdits((prev) => {
			const next = { ...prev };
			for (const field of conflicts) {
				if (keep && next[field]) next[field] = { ...next[field], expected: project[field] };
				else delete next[field];
			}
			return next;
		});
		setConflicts([]);
		setError("");
	};
	const router = useRouter();
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [deleting, setDeleting] = useState(false);
	// Enter twice on "Delete project" must not confirm: an activation this soon
	// after the dialog opened is the tail of the one that opened it.
	const confirmOpenedAt = useRef(0);
	useEffect(() => { if (confirmDelete) confirmOpenedAt.current = Date.now(); }, [confirmDelete]);
	const deleteProject = async () => {
		if (deleting || Date.now() - confirmOpenedAt.current < 500) return;
		setError("");
		setDeleting(true);
		deletingHere.current = true;
		try {
			const response = await fetch("/api/projects/" + initial.id, { method: "DELETE" });
			if (!response.ok) throw new Error();
			clearDraft(draftKey);
			// Stays busy until the page goes: a second Delete would 404.
			router.push("/");
		} catch {
			deletingHere.current = false;
			setConfirmDelete(false);
			setError("Could not delete the project. Try again.");
			setDeleting(false);
		}
	};
	const instructions = edits.instructions?.value ?? project.instructions;
	const files = useFileDrop("", () => {}, {
		uploadAll: true,
		priority: 50,
		label: "project files",
		activate: () => setTab("files"),
		onUploaded: async (path) => {
			const id = path.match(/\/uploads\/([0-9a-f-]{36})\/file\//)?.[1];
			if (!id) throw new Error("The file could not be added to this project.");
			await save({ addFileIds: [id] });
		},
		onFolder: async (folder) => {
			await save({ addFolders: [folder] });
		},
	});
	// Client-only: the folder picker exists only in the local desktop app.
	const linkedFolders = project.linkedFolders ?? [];
	const canAddFolder = useSyncExternalStore(noSubscription, () => files.canAddFolder(), () => false);
	const tabClass =
		"flex items-center gap-2 rounded-md px-3 py-2 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground data-[state=active]:bg-accent data-[state=active]:text-foreground";
	const buttonClass =
		"inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs transition-colors hover:bg-accent disabled:opacity-40";
	return (
		<div {...chatDrop.handlers} data-project-page-drop={project.id} className="relative flex lh-h-screen flex-col">
			{chatDrop.over && (
				<div className="pointer-events-none absolute inset-4 z-20 flex items-center justify-center rounded-xl bg-accent/90 text-sm backdrop-blur-sm">
					Move chat to {project.name}
				</div>
			)}
			<TopBar>
				<span className="text-xs text-muted-foreground">Projects</span>
				<span className="text-xs text-muted-foreground/50">/</span>
				<button type="button" onClick={() => setRenaming(true)} title="Rename project" className="lh-no-drag truncate text-sm hover:text-foreground">
					{project.name}
				</button>
				<span className="flex-1" />
				{/* Icon-only on phones, so the header fits and the name keeps its room. */}
				<Link href={"/chat/new?project=" + project.id} className={buttonClass + " shrink-0"}>
					<PlusIcon className="size-3.5" />
					<span className="max-sm:sr-only">New chat</span>
				</Link>
				<button type="button" onClick={() => setConfirmDelete(true)} className={buttonClass + " shrink-0 text-muted-foreground hover:text-destructive"}>
					<Trash2Icon className="size-3.5" />
					<span className="max-sm:sr-only">Delete project</span>
				</button>
			</TopBar>
			{confirmDelete && (
				<ConnectionDialog label="Delete project" testid="delete-project-dialog" backdropTestid="delete-project-backdrop" busy={deleting} initialFocus="last" onClose={() => setConfirmDelete(false)}>
					<h2 className="text-sm font-semibold text-destructive">Delete project?</h2>
					<code className="mt-1.5 block font-mono text-sm text-foreground wrap-anywhere">{project.name}</code>
					<p className="mt-2 text-sm text-muted-foreground">Its chats move to Chats. Its files stay in your library.</p>
					<div className="mt-4 flex justify-end gap-2">
						<button type="button" onClick={() => setConfirmDelete(false)} disabled={deleting} className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40">
							Cancel
						</button>
						{/* aria-disabled, not disabled: a disabled button drops focus to <body>. */}
						<button type="button" data-testid="delete-project-confirm" onClick={() => void deleteProject()} aria-disabled={deleting} className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 aria-disabled:opacity-40">
							{deleting ? "Deleting…" : "Delete"}
						</button>
					</div>
				</ConnectionDialog>
			)}
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto w-full max-w-5xl px-6 py-10 md:px-12 md:py-12">
					<header className="mb-8">
						<div className="mb-3 flex items-center gap-3">
							<FolderIcon className="size-6 shrink-0 text-muted-foreground" />
							{renaming ? (
								<InlineRename
									value={project.name}
									ariaLabel="Project name"
									className="w-full py-1 font-prose text-3xl font-semibold tracking-tight"
									onCommit={async (name) => {
										setError("");
										try {
											await save({ name, expected: { name: project.name } });
										} catch (error) {
											setError(actionError(error, "Project could not be renamed. Try again."));
											throw error;
										}
									}}
									onDone={() => {
										setRenaming(false);
										setError("");
									}}
								/>
							) : (
								<h1 className="min-w-0 wrap-anywhere font-prose text-3xl font-semibold tracking-tight">
									{/* Click the name to rename the project (owner, 2026-11-01). */}
									<button type="button" onClick={() => setRenaming(true)} title="Rename project" className="text-left">
										{project.name}
									</button>
								</h1>
							)}
						</div>
						<p className="font-prose text-base text-muted-foreground">
							A shared space for your conversations, reference files, and tutor instructions.
						</p>
					</header>
					{moveStatus && (
						<p role="status" className="mb-4 text-xs text-muted-foreground">
							{moveStatus}
						</p>
					)}
					{projectError && (
						<p role="alert" className="mb-4 text-xs text-destructive">
							{projectError}
						</p>
					)}
					{updateError && (
						<p role="alert" className="mb-4 text-xs text-destructive">
							{updateError}
						</p>
					)}
					{error && (
						<p role="alert" className="mb-4 text-sm text-destructive">
							{error}
						</p>
					)}
					{!!conflicts.length && (
						<div className="mb-4 flex gap-4 text-xs">
							<button onClick={() => resolveConflict(false)} className="underline">
								Use saved version
							</button>
							<button onClick={() => resolveConflict(true)} className="underline">
								Keep my edits
							</button>
						</div>
					)}
					<Tabs.Root value={tab} onValueChange={setTab}>
						<Tabs.List aria-label="Project sections" className="mb-6 flex flex-wrap gap-1 border-b border-border/50 pb-3">
							<Tabs.Trigger value="chats" className={tabClass}>
								Chats <span className="text-muted-foreground">{chats?.length ?? "—"}</span>
							</Tabs.Trigger>
							<Tabs.Trigger value="files" className={tabClass}>
								Files <span className="text-muted-foreground">{project.files.length}</span>
							</Tabs.Trigger>
							<Tabs.Trigger value="instructions" className={tabClass}>
								Instructions
							</Tabs.Trigger>
						</Tabs.List>
						<Tabs.Content value="chats" forceMount className="data-[state=inactive]:hidden">
							<p className="mb-4 text-xs text-muted-foreground">Drag a chat here to add it to this project.</p>
							<div className="space-y-1">
								{chats?.map((chat) => (
									<Link
										key={chat.id}
										draggable
										onDragStart={(event) => startChatDrag(event, chat.id)}
										href={"/chat/" + chat.id}
										className="group flex items-center gap-3 rounded-lg px-3 py-4 transition-colors hover:bg-accent/60"
									>
										<MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" />
										<span className="min-w-0 flex-1">
											<span className="block truncate font-prose text-lg">{chat.title}</span>
											<span className="mt-1 block text-xs text-muted-foreground sm:hidden">{sessionMeta(chat)}</span>
										</span>
										<span className="hidden shrink-0 text-xs text-muted-foreground sm:block">{sessionMeta(chat)}</span>
										<ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
									</Link>
								))}
							</div>
							{chatsError && (
								<p role="alert" className="py-2 text-xs text-destructive">
									{chatsError}
								</p>
							)}
							{chats === null && !chatsError && <p className="py-8 text-xs text-muted-foreground">Loading chats…</p>}
							{chats?.length === 0 && (
								<div className="py-12 text-center">
									<MessageSquareIcon className="mx-auto mb-4 size-6 text-muted-foreground" />
									<h2 className="font-prose text-xl wrap-anywhere">Start a conversation in {project.name}</h2>
									<p className="mt-2 font-prose text-base text-muted-foreground">
										Every chat here can use this project’s files and instructions.
									</p>
									<Link href={"/chat/new?project=" + project.id} className={buttonClass + " mt-5 bg-accent"}>
										<PlusIcon className="size-3.5" />
										New chat
									</Link>
								</div>
							)}
						</Tabs.Content>
						<Tabs.Content value="files" forceMount className="data-[state=inactive]:hidden">
							<div {...files.handlers}>
								<div className="mb-6 flex flex-wrap items-start justify-between gap-4">
									<div>
										<h2 className="text-xs uppercase tracking-widest">Shared files</h2>
										<p className="mt-2 font-prose text-base text-muted-foreground">
											Reference material available to every chat in this project.
										</p>
									</div>
									<button
										type="button"
										disabled={files.uploading}
										onClick={() => files.inputRef.current?.click()}
										className={buttonClass + " bg-accent"}
									>
										<PaperclipIcon className="size-3.5" />
										Add files
									</button>
									{canAddFolder && (
										<button
											type="button"
											data-testid="project-add-folder"
											disabled={files.uploading}
											onClick={() => void files.addFolder()}
											className={buttonClass + " bg-accent"}
										>
											<FolderIcon className="size-3.5" />
											Add folder
										</button>
									)}
									<input
										ref={files.inputRef}
										type="file"
										multiple
										hidden
										onChange={(event) => {
											const incoming = Array.from(event.target.files || []);
											event.target.value = "";
											void files.addFiles(incoming);
										}}
									/>
								</div>
								{!project.files.length && !linkedFolders.length && (
									<div className="rounded-lg bg-card/50 px-6 py-10 text-center">
										<PaperclipIcon className="mx-auto mb-3 size-5 text-muted-foreground" />
										<p className="font-prose text-lg">
											{canAddFolder ? "Drop files or folders here, or choose Add files or Add folder." : "Drop files here, or choose Add files."}
										</p>
										<p className="mt-2 font-prose text-sm text-muted-foreground">
											Add notes, readings, or problem sets for the tutor to reference.
										</p>
									</div>
								)}
								{project.missingFileIds?.map((id) => (
									<div key={id} className="flex items-center gap-3 py-3 text-sm">
										<span className="flex-1 text-muted-foreground">
											File unavailable. Remove it and upload it again.
										</span>
										<button
											type="button"
											aria-label="Remove unavailable file"
											onClick={() => void save({ removeFileIds: [id] }).catch((error) => setError(actionError(error, "File could not be removed. Try again.")))}
											className={buttonClass}
										>
											<XIcon className="size-4" />
										</button>
									</div>
								))}
								<div className="space-y-1">
									{linkedFolders.map((folder) => (
										<div
											key={folder.path}
											data-testid="project-folder"
											className="group flex items-center gap-3 rounded-lg px-3 py-3 hover:bg-accent/40"
										>
											<FolderIcon className="size-4 shrink-0 text-muted-foreground" />
											<div className="min-w-0 flex-1">
												<div className="truncate font-prose text-base">{folder.name}</div>
												<div className="truncate text-xs text-muted-foreground" title={folder.path}>
													{folder.available ? folder.path : "Folder not found: " + folder.path}
												</div>
											</div>
											<span className="text-xs text-muted-foreground">Linked</span>
											<button
												type="button"
												aria-label={"Remove folder " + folder.name}
												onClick={() =>
													void save({ removeFolders: [folder.path] }).catch((error) => setError(actionError(error, "Folder could not be removed. Try again.")))
												}
												className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
											>
												<XIcon className="size-3.5" />
											</button>
										</div>
									))}
									{project.files.map((file) => (
										<div
											key={file.id}
											className="group flex items-center gap-3 rounded-lg px-3 py-3 hover:bg-accent/40"
										>
											<FileIcon className="size-4 shrink-0 text-muted-foreground" />
											<a className="min-w-0 flex-1 truncate font-prose text-base hover:underline" href={file.url}>
												{file.name}
											</a>
											<span className="text-xs text-muted-foreground">
												{Math.max(1, Math.round(file.size / 1024))} KB
											</span>
											<button
												type="button"
												aria-label={"Remove " + file.name}
												onClick={() =>
													void save({ removeFileIds: [file.id] }).catch((error) => setError(actionError(error, "File could not be removed. Try again.")))
												}
												className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
											>
												<XIcon className="size-3.5" />
											</button>
										</div>
									))}
								</div>
								<FileDropFeedback files={files} />
							</div>
						</Tabs.Content>
						<Tabs.Content value="instructions" forceMount className="data-[state=inactive]:hidden">
							<div className="mb-6">
								<h2 className="text-xs uppercase tracking-widest">Tutor instructions</h2>
								<p className="mt-2 font-prose text-base text-muted-foreground">
									Tell the tutor how to work with you across every chat in this project.
								</p>
							</div>
							<form
								onSubmit={(event) => {
									event.preventDefault();
									void saveText();
								}}
							>
								<fieldset disabled={saving} className="space-y-5">
									<label className="block text-xs text-muted-foreground">
										Instructions
										<textarea
											aria-label="Project instructions"
											value={instructions}
											onChange={(event) => change("instructions", event.target.value)}
											placeholder="For example: build physical intuition first, then derive the equations. Use the uploaded course notes."
											maxLength={32000}
											rows={8}
											className="lh-input mt-2 w-full resize-y rounded-lg border border-border/60 bg-card/50 p-4 font-prose text-lg text-foreground"
										/>
									</label>
									<div className="flex items-center gap-3">
										<button
											disabled={saving || !Object.keys(edits).length}
											className={buttonClass + " bg-accent text-foreground"}
										>
											{saving ? "Saving…" : "Save changes"}
										</button>
										{saved && (
											<span role="status" className="text-xs text-muted-foreground">
												Saved
											</span>
										)}
									</div>
								</fieldset>
							</form>
						</Tabs.Content>
					</Tabs.Root>
				</div>
			</div>
		</div>
	);
}
