"use client";

import { useMemo, type CSSProperties, type MouseEvent } from "react";
import { PuzzleIcon } from "lucide-react";
import type { PluginPageDirectoryEntry } from "@/src/core";
import { EntityRow, RenameEntityRow } from "@/components/sidebar-entity-row";
import { ActionIcon } from "@/components/plugin-chrome";
import { usePlugins } from "@/components/plugins";
import { cn } from "@/lib/utils";

export interface PluginPageRowProps {
	page: PluginPageDirectoryEntry;
	active: boolean;
	onOpen: () => void;
	kbdSelected?: boolean;
	onContextMenu?: (e: MouseEvent<HTMLButtonElement>) => void;
	folderPath?: string | null;
	style?: CSSProperties;
}

/** The plugin's sidebar action icon, or the generic puzzle icon when it is not loaded. */
function PluginPageIcon({ pluginId, muted }: { pluginId: string; muted: boolean }) {
	const { snapshot } = usePlugins();
	const action = useMemo(() => {
		const plugin = snapshot.plugins.find((p) => p.info.id === pluginId);
		const placement = plugin?.placements.find((p) => p.location === "sidebar");
		return plugin && placement ? plugin.actions.find((a) => a.id === placement.actionId) : undefined;
	}, [snapshot.plugins, pluginId]);
	return (
		<span
			data-testid="plugin-page-icon"
			className={cn("inline-flex shrink-0 text-muted-foreground/60", muted && "text-muted-foreground/40")}
		>
			{action ? <ActionIcon action={action} className="size-3" /> : <PuzzleIcon aria-hidden="true" className="size-3 shrink-0" />}
		</span>
	);
}

/**
 * Plugin page row renderer. Same geometry and interaction as WorkspaceRow,
 * with the plugin's own icon in place of the workspace box.
 */
export function PluginPageRow({
	page,
	active,
	onOpen,
	kbdSelected = false,
	onContextMenu,
	folderPath,
	style,
}: PluginPageRowProps) {
	const isUnavailable = page.availability && page.availability !== "available";

	return (
		<EntityRow
			title={page.title}
			updatedAt={page.updatedAt}
			availability={page.availability}
			active={active}
			kbdSelected={kbdSelected}
			onOpen={onOpen}
			onContextMenu={onContextMenu}
			folderPath={folderPath}
			style={style}
			testId={kbdSelected ? "plugin-page-row-kbd" : "plugin-page-row"}
			folderPathTestId="plugin-page-folder-path"
			ariaLabel={`Plugin page: ${page.title}${isUnavailable ? ` (${page.availability})` : ""}`}
			dataAttrs={{ "data-plugin-page-id": page.id }}
			icon={<PluginPageIcon pluginId={page.pluginId} muted={Boolean(isUnavailable)} />}
		/>
	);
}

/** Inline rename row for plugin pages; same geometry as RenameWorkspaceRow. */
export function RenamePluginPageRow({
	page,
	onCommit,
	onCancel,
	style,
}: {
	page: { id: string; title: string; pluginId: string; updatedAt: string };
	onCommit: (next: string) => void;
	onCancel: () => void;
	style?: CSSProperties;
}) {
	return (
		<RenameEntityRow
			title={page.title}
			updatedAt={page.updatedAt}
			onCommit={onCommit}
			onCancel={onCancel}
			style={style}
			testId="plugin-page-rename-row"
			inputTestId="plugin-page-rename-input"
			ariaLabel="Rename plugin page"
			icon={<PluginPageIcon pluginId={page.pluginId} muted={false} />}
		/>
	);
}
