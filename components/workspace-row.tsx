"use client";

import type { CSSProperties, MouseEvent } from "react";
import { BoxIcon } from "lucide-react";
import type { WorkspaceDirectoryEntry } from "@/src/core";
import { EntityRow, RenameEntityRow } from "@/components/sidebar-entity-row";
import { cn } from "@/lib/utils";

export interface WorkspaceRowProps {
	workspace: WorkspaceDirectoryEntry;
	active: boolean;
	onOpen: () => void;
	kbdSelected?: boolean;
	onContextMenu?: (e: MouseEvent<HTMLButtonElement>) => void;
	folderPath?: string | null;
	style?: CSSProperties;
}

/**
 * Workspace row renderer.
 * Shares exact height, alignment, typography, hover, keyboard focus,
 * and context-menu interaction with SessionRow.
 * Distinct leading BoxIcon, right-aligned timeAgo (hidden when compact) and subtle unavailable indicator.
 */
export function WorkspaceRow({
	workspace,
	active,
	onOpen,
	kbdSelected = false,
	onContextMenu,
	folderPath,
	style,
}: WorkspaceRowProps) {
	const isUnavailable = workspace.availability && workspace.availability !== "available";

	return (
		<EntityRow
			title={workspace.title}
			updatedAt={workspace.updatedAt}
			availability={workspace.availability}
			active={active}
			kbdSelected={kbdSelected}
			onOpen={onOpen}
			onContextMenu={onContextMenu}
			folderPath={folderPath}
			style={style}
			testId={kbdSelected ? "workspace-row-kbd" : "workspace-row"}
			folderPathTestId="workspace-folder-path"
			ariaLabel={`Workspace: ${workspace.title}${isUnavailable ? ` (${workspace.availability})` : ""}`}
			dataAttrs={{ "data-workspace-id": workspace.id }}
			icon={
				<BoxIcon
					className={cn(
						"size-3 shrink-0 text-muted-foreground/60",
						isUnavailable && "text-muted-foreground/40",
					)}
					aria-label="Workspace"
				/>
			}
		/>
	);
}

/**
 * Inline rename row for workspaces.
 * Matches exact geometry of RenameRow in sidebar.
 */
export function RenameWorkspaceRow({
	workspace,
	onCommit,
	onCancel,
	style,
}: {
	workspace: { id: string; title: string; updatedAt: string };
	onCommit: (next: string) => void;
	onCancel: () => void;
	style?: CSSProperties;
}) {
	return (
		<RenameEntityRow
			title={workspace.title}
			updatedAt={workspace.updatedAt}
			onCommit={onCommit}
			onCancel={onCancel}
			style={style}
			testId="workspace-rename-row"
			inputTestId="workspace-rename-input"
			ariaLabel="Rename workspace"
			icon={<BoxIcon className="size-3 shrink-0 text-muted-foreground/60" aria-label="Workspace" />}
		/>
	);
}
