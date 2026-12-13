"use client";

/**
 * Document-sourced sessions (issue #175) — the two UI pieces:
 *
 * - ChosenDocumentsList: the CREATION-stage removable chip list (home's teach
 *   composer). Triggering the picker lives in AttachFilesButton's menu.
 * - SourceDocumentsChips: the SESSION's read-only indicator (chat top bar).
 *
 * The files ride the CREATE request (start-session.ts builds the multipart
 * body); nothing is read in the browser.
 */
import { cn } from "@/lib/utils";
import { FileTextIcon, XIcon } from "lucide-react";
import type { SourceDocumentRef } from "@/src/core";

/** The creation-stage chip: a chosen file, removable until the session exists. */
export function ChosenDocumentChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
	return (
		<span
			data-testid="chosen-document-chip"
			data-glass="control"
			data-icon="start"
			className={cn("lh-pill flex max-w-56 [--pill:1.5rem] items-center gap-1 border border-border bg-card font-ui text-xs text-foreground", onRemove && "pr-[calc((var(--pill)-1rem)/2-var(--bw))]")}
		>
			<FileTextIcon aria-hidden="true" className="text-muted-foreground" />
			<span className="min-w-0 truncate" title={name}>{name}</span>
			{onRemove && (
				<button
					type="button"
					aria-label={`Remove ${name}`}
					onClick={onRemove}
					className="shrink-0 cursor-pointer rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon aria-hidden="true" className="size-3" />
				</button>
			)}
		</span>
	);
}

/** The chosen source documents as removable chips. Renders nothing when empty. */
export function ChosenDocumentsList({ documents, onRemove }: {
	documents: readonly File[];
	onRemove: (file: File) => void;
}) {
	if (documents.length === 0) return null;
	return (
		<div data-testid="chosen-documents-list" className="flex flex-wrap items-center gap-1.5">
			{documents.map((file) => (
				<ChosenDocumentChip key={file.name} name={file.name} onRemove={() => onRemove(file)} />
			))}
		</div>
	);
}

/** The session's read-only source indicator (the top bar's chip cluster):
 * one quiet chip per document, the staged material path on hover. */
export function SourceDocumentsChips({ documents }: { documents: readonly SourceDocumentRef[] }) {
	if (documents.length === 0) return null;
	return (
		<span data-testid="source-documents-chips" className="flex min-w-0 items-center gap-1">
			{documents.map((doc) => (
				<span
					key={doc.sourceId}
					title={`Source document: ${doc.name} (converted copy: ${doc.path})`}
					data-icon="start"
					className="lh-pill flex max-w-40 shrink-0 [--pill:1.25rem] items-center gap-1 border border-border text-xs font-medium tracking-wide text-muted-foreground"
				>
					<FileTextIcon aria-hidden="true" />
					<span className="min-w-0 truncate">{doc.name}</span>
				</span>
			))}
		</span>
	);
}
