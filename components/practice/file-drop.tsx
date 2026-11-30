"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileTextIcon, ImageIcon } from "lucide-react";
import type { PracticeFile } from "@/src/core";
import { uploadPracticeFile } from "./practice-api";

export const NOTES_ACCEPT = ".pdf,.txt,.md,.markdown,.tex,application/pdf,text/plain,text/markdown";
export const WORK_ACCEPT = ".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg";

/** Any uploaded file the pickers show (practice files and video sources). */
type Uploaded = { id: string; name: string; kind: string; pages: number };

export function pagesLabel(f: Pick<Uploaded, "kind" | "pages">): string {
	if (f.kind === "image") return "Photo";
	if (f.kind === "text") return "Text";
	if (f.kind === "pptx") return `${f.pages} ${f.pages === 1 ? "slide" : "slides"}`;
	return `${f.pages} ${f.pages === 1 ? "page" : "pages"}`;
}

/** One attached file: name, pages, and Remove (or Replace). */
export function FileRow({ file, onRemove, action = "Remove" }: { file: Uploaded; onRemove?: () => void; action?: string }) {
	const Icon = file.kind === "image" ? ImageIcon : FileTextIcon;
	return (
		<div data-testid="practice-file" className="flex items-center gap-2.5 rounded-sm border border-border bg-jlt-sunk px-2.5 py-2 font-ui text-[13px]">
			<Icon aria-hidden="true" className="size-4 shrink-0 text-jlt-mute" />
			<span className="min-w-0 truncate text-foreground">{file.name}</span>
			<span className="shrink-0 text-xs text-jlt-faint">{pagesLabel(file)}</span>
			{onRemove && <button type="button" onClick={onRemove} className="ml-auto shrink-0 text-xs text-jlt-mute transition-colors hover:text-foreground">{action}</button>}
		</div>
	);
}

/** Pick, drop or paste files; each is uploaded (staged) as it arrives. */
export function FileDrop<T extends Uploaded = PracticeFile>({
	accept,
	multiple = true,
	onAdded,
	label,
	paste = false,
	testid,
	upload = uploadPracticeFile as unknown as (file: File) => Promise<T>,
}: {
	accept: string;
	multiple?: boolean;
	onAdded: (file: T) => void;
	/** Where files go (default: practice uploads). */
	upload?: (file: File) => Promise<T>;
	label: React.ReactNode;
	/** Also take images pasted anywhere on the page. */
	paste?: boolean;
	testid?: string;
}) {
	const input = useRef<HTMLInputElement>(null);
	const [over, setOver] = useState(false);
	const [uploading, setUploading] = useState(0);
	const [error, setError] = useState<string | null>(null);

	const add = useCallback(async (files: File[]) => {
		const list = multiple ? files : files.slice(0, 1);
		if (list.length === 0) return;
		setError(null);
		setUploading((n) => n + list.length);
		for (const f of list) {
			try { onAdded(await upload(f)); } catch (e) { setError(`${f.name}: ${e instanceof Error ? e.message : "upload failed"}`); }
			setUploading((n) => n - 1);
		}
	}, [multiple, onAdded, upload]);

	useEffect(() => {
		if (!paste) return;
		const onPaste = (e: ClipboardEvent) => {
			const target = e.target as HTMLElement | null;
			if (target && (target.closest("input, textarea, [contenteditable=true]"))) return;
			const files = [...(e.clipboardData?.files ?? [])].filter((f) => /^image\/(png|jpeg)$|^application\/pdf$/.test(f.type));
			if (files.length === 0) return;
			e.preventDefault();
			void add(files.map((f, i) => (f.name && f.name !== "image.png" ? f : new File([f], `Pasted ${new Date().toLocaleTimeString().replace(/:/g, ".")}${i ? ` ${i + 1}` : ""}.${f.type === "application/pdf" ? "pdf" : f.type.split("/")[1]}`, { type: f.type }))));
		};
		window.addEventListener("paste", onPaste);
		return () => window.removeEventListener("paste", onPaste);
	}, [paste, add]);

	return (
		<div>
			<button
				type="button"
				data-testid={testid}
				onClick={() => input.current?.click()}
				onDragOver={(e) => { e.preventDefault(); setOver(true); }}
				onDragLeave={() => setOver(false)}
				onDrop={(e) => { e.preventDefault(); setOver(false); void add([...e.dataTransfer.files]); }}
				className={`w-full rounded-md border border-dashed px-4 py-4 text-center font-ui text-[13px] transition-colors ${over ? "border-jlt-mute bg-jlt-hover text-foreground" : "border-jlt-track text-jlt-mute hover:text-foreground"}`}
			>
				{uploading > 0 ? "Uploading" : label}
			</button>
			<input ref={input} type="file" accept={accept} multiple={multiple} hidden
				onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }} />
			{error && <p role="alert" className="mt-1.5 font-ui text-xs text-error">{error}</p>}
		</div>
	);
}
