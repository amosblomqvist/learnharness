"use client";

import { useSyncExternalStore } from "react";
import { quoteFilePath } from "@/src/core";
import { appendToPrimaryInput } from "@/components/dictation";
import { INSERT_FILE_PATHS_EVENT } from "@/components/path-input";
import { ATTACHMENT_TOO_BIG, ATTACHMENT_TOO_MANY, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_FILES } from "@/lib/attachment-limits.ts";

/** A browser file plus where it sat inside a picked or dropped folder. */
export type UploadFile = { file: File; path: string };

/** Who shows the progress and the outcome: one paperclip, or the page's drop zone. */
export type UploadOwner = string;
export const PAGE_UPLOAD_OWNER: UploadOwner = "page";

type UploadState =
	| { phase: "idle" }
	| { phase: "uploading"; owner: UploadOwner }
	| { phase: "notice"; owner: UploadOwner; message: string };

const IDLE: UploadState = { phase: "idle" };
let state: UploadState = IDLE;
let running: AbortController | null = null;
const listeners = new Set<() => void>();

function publish(next: UploadState) {
	state = next;
	for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

export function useAttachmentUpload(): UploadState {
	return useSyncExternalStore(subscribe, () => state, () => IDLE);
}

/** One upload runs at a time. While it does, no input may send, or the
 * message would leave without its file. */
export function useAttachmentUploading(): boolean {
	return useAttachmentUpload().phase === "uploading";
}

/** Stops a running upload and clears any notice. */
export function cancelAttachmentUpload() {
	running?.abort();
	running = null;
	if (state.phase !== "idle") publish(IDLE);
}

export function dismissUploadNotice() {
	if (state.phase === "notice") publish(IDLE);
}

/** A paperclip that leaves the page mid-upload hands its progress to the page. */
export function releaseUploadOwner(owner: UploadOwner) {
	if (state.phase !== "idle" && state.owner === owner) publish({ ...state, owner: PAGE_UPLOAD_OWNER });
}

/** Hidden files inside a folder (.git, .DS_Store). The picked item itself is
 * the learner's explicit choice, so its own name never counts. */
const hiddenInFolder = (path: string) => path.split("/").slice(1).some((part) => part.startsWith("."));

export function filesFromPicker(files: Iterable<File>): UploadFile[] {
	return Array.from(files, (file) => ({ file, path: file.webkitRelativePath || file.name }))
		.filter(({ path }) => !hiddenInFolder(path));
}

/** Reads dropped files and whole folders. The browser empties the transfer
 * once the drop event returns, so every entry is taken before the first await. */
export function filesFromDrop(transfer: DataTransfer): Promise<UploadFile[]> {
	const items = Array.from(transfer.items).filter((item) => item.kind === "file");
	const roots = Array.from(transfer.files, (file, index) => ({ file, entry: items[index]?.webkitGetAsEntry?.() ?? null }));
	const found: UploadFile[] = [];
	const visit = async (entry: FileSystemEntry): Promise<void> => {
		const path = entry.fullPath.replace(/^\/+/, "");
		// One past the limit is enough to refuse the drop.
		if (found.length > MAX_ATTACHMENT_FILES || hiddenInFolder(path)) return;
		if (entry.isFile) {
			found.push({ path, file: await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)) });
			return;
		}
		const reader = (entry as FileSystemDirectoryEntry).createReader();
		for (;;) {
			const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
			if (batch.length === 0) return;
			for (const child of batch) await visit(child);
		}
	};
	return (async () => {
		for (const { file, entry } of roots) {
			if (entry?.isDirectory) await visit(entry);
			else found.push({ file, path: file.name });
		}
		return found;
	})();
}

function insertPaths(editor: HTMLElement | null, paths: string[]): boolean {
	if (editor?.isConnected) {
		editor.dispatchEvent(new CustomEvent(INSERT_FILE_PATHS_EVENT, { detail: paths }));
		return true;
	}
	return appendToPrimaryInput(paths.map(quoteFilePath).join(" "));
}

/** Copies files to the server and chips the paths it answers with: into
 * `editor` while it is on the page, else into the page's main input. */
export async function uploadAttachments(owner: UploadOwner, selection: UploadFile[] | Promise<UploadFile[]>, editor: HTMLElement | null): Promise<void> {
	if (running) return;
	const controller = new AbortController();
	running = controller;
	publish({ phase: "uploading", owner });
	const finish = (message: string) => {
		if (running !== controller) return; // Cancelled.
		running = null;
		const current = state.phase === "uploading" ? state.owner : owner;
		publish(message ? { phase: "notice", owner: current, message } : IDLE);
	};
	try {
		const files = await selection;
		if (controller.signal.aborted) return;
		if (files.length === 0) return finish("No files to upload.");
		if (files.length > MAX_ATTACHMENT_FILES) return finish(ATTACHMENT_TOO_MANY);
		if (files.reduce((total, { file }) => total + file.size, 0) > MAX_ATTACHMENT_BYTES) return finish(ATTACHMENT_TOO_BIG);
		const form = new FormData();
		for (const { file } of files) form.append("files", file, file.name);
		form.append("paths", JSON.stringify(files.map(({ path }) => path)));
		const response = await fetch("/api/attachments", { method: "POST", body: form, signal: controller.signal });
		const payload = (await response.json().catch(() => null)) as { paths?: string[]; error?: string; skipped?: number } | null;
		if (controller.signal.aborted) return;
		const paths = payload?.paths ?? [];
		if (!response.ok || paths.length === 0) return finish(payload?.error ?? "Upload failed. Try again.");
		if (!insertPaths(editor, paths)) return finish("Open a chat to attach files.");
		const skipped = payload?.skipped ?? 0;
		finish(skipped ? `${skipped} file${skipped === 1 ? "" : "s"} skipped.` : "");
	} catch {
		finish("Upload failed. Try again.");
	}
}
