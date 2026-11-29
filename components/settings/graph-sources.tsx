"use client";

import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { DeleteSourceDialog } from "@/components/delete-source-dialog";
import { NotesImportErrors, NotesImportNotices, useNotesImport } from "@/components/notes-import";
import { useSourceDirectory } from "@/components/source-directory";
import { useGraphSnapshot } from "@/components/graph/use-graph-snapshot";
import { IMPORT_ACCEPT } from "@/lib/notes-import-limits.ts";
import type { SourceEntry } from "@/src/core";
import { SettingsGroup, SettingsRow } from "./controls";

const quiet = "rounded-sm border border-border px-2.5 py-1 font-ui text-xs text-foreground transition-colors hover:bg-jlt-hover disabled:opacity-40";

/** Settings → Knowledge graph: import notes, and every source with its
 *  claim count and a Delete. */
export function GraphSourcesGroups() {
	const { snapshot } = useGraphSnapshot();
	const { directory } = useSourceDirectory(true);
	const { errors, notices, importing, onImportFiles } = useNotesImport({ onFinish: () => window.dispatchEvent(new CustomEvent("lh:graph-revision")) });
	const filesRef = useRef<HTMLInputElement>(null);
	const folderRef = useRef<HTMLInputElement>(null);
	const [deleting, setDeleting] = useState<SourceEntry | null>(null);
	const onChange = (event: ChangeEvent<HTMLInputElement>) => { onImportFiles(event.target.files); event.target.value = ""; };

	const counts = useMemo(() => {
		const out = new Map<string, number>();
		for (const ids of Object.values(snapshot?.nodeSessions ?? {})) for (const id of ids) out.set(id, (out.get(id) ?? 0) + 1);
		return out;
	}, [snapshot]);
	const sources = (directory?.sources ?? []).filter((s) => s.kind !== "missing" && s.chatKind !== "practice");

	return (
		<>
			<SettingsGroup label="Import" testid="group-graph-import">
				<SettingsRow label="Import notes" hint="Markdown, text and PDF files become claims" testid="graph-row-import">
					<div className="flex shrink-0 gap-1.5">
						<input ref={filesRef} type="file" multiple accept={IMPORT_ACCEPT} className="hidden" onChange={onChange} />
						<input ref={folderRef} type="file" {...{ webkitdirectory: "" }} className="hidden" onChange={onChange} />
						<button type="button" data-testid="import-files" className={quiet} onClick={() => filesRef.current?.click()}>{importing ? "Importing" : "Files"}</button>
						<button type="button" data-testid="import-folder" className={quiet} onClick={() => folderRef.current?.click()}>Folder</button>
					</div>
				</SettingsRow>
				<NotesImportErrors errors={errors} />
				<NotesImportNotices notices={notices} />
			</SettingsGroup>
			{sources.length > 0 && (
				<SettingsGroup label="Sources" testid="group-graph-sources">
					{sources.map((s) => {
						const n = counts.get(s.id) ?? 0;
						return (
							<SettingsRow key={s.id} label={s.label ?? s.filePath ?? s.id} hint={`${s.kind === "notes" ? "Notes" : "Lesson"}, ${n} ${n === 1 ? "claim" : "claims"}`} testid={`source-row-${s.id}`}>
								<button type="button" className={quiet} onClick={() => setDeleting(s)}>Delete</button>
							</SettingsRow>
						);
					})}
				</SettingsGroup>
			)}
			<DeleteSourceDialog
				open={deleting !== null}
				sources={deleting ? [deleting] : []}
				folders={[]}
				onClose={() => setDeleting(null)}
				onDelete={async (deleteSessions) => {
					let graphRevision: number | undefined;
					try {
						const response = await fetch("/api/graph/sources", {
							method: "DELETE",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({ sourceIds: deleting ? [deleting.id] : [], folderIds: [], deleteSessions }),
						});
						const body = await response.json() as { error?: unknown; graphRevision?: number };
						if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Could not delete the source.");
						graphRevision = body.graphRevision;
					} finally {
						// The directory refreshes itself on the server's sources-changed event.
						window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision } }));
					}
				}}
			/>
		</>
	);
}
