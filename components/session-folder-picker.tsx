"use client";

import { useEffect, type RefObject } from "react";
import { CheckIcon, FolderIcon } from "lucide-react";
import { buildSessionTree, flattenSessionTree, placementOf, type SourceOrganization } from "@/src/core";
import { useInteractionLayers } from "@/components/interaction-layers";
import { MenuShell } from "@/components/menu-shell";
import { composingQuestionKey } from "@/components/plugin-question-keys";
import { SearchMenuList } from "@/components/settings/search-menu-list";
import { SIDEBAR_TREE_INDENT } from "@/components/sidebar-folders";
import { useT } from "@/components/i18n";

export function SessionFolderPicker({ organization, sessionId, anchorRef, onPick, onClose }: {
	organization: SourceOrganization;
	sessionId: string;
	anchorRef: RefObject<HTMLElement | null>;
	onPick: (folderId: string | null) => void;
	onClose: (returnFocus: boolean) => void;
}) {
	const interactions = useInteractionLayers();
	const t = useT();
	const currentFolderId = placementOf(organization, sessionId)?.folderId ?? null;
	const options: { id: string | null; name: string; depth: number; parentPath: string }[] = [
		{ id: null, name: t("sidebar.topLevel"), depth: 0, parentPath: "" },
	];
	const parents: string[] = [];
	const tree = buildSessionTree([], organization, { query: "" });
	for (const row of flattenSessionTree(tree, () => true)) {
		if (row.type !== "folder") continue;
		parents.length = row.depth;
		options.push({ id: row.folder.id, name: row.folder.name, depth: row.depth, parentPath: parents.join(" / ") });
		parents.push(row.folder.name);
	}

	useEffect(() => {
		const onPointerDown = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef !== anchorRef || !interactions.isElementEligible(popup.rootRef.current)) return;
			if (event.target instanceof Node && popup.rootRef.current?.contains(event.target)) return;
			onClose(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [anchorRef, interactions, onClose]);

	return <MenuShell
		anchorRef={anchorRef}
		testid="move-folder-menu"
		preferredSide="down"
		onClose={(reason) => {
			onClose(reason === "escape");
			return "closed";
		}}
		menuClass="flex w-64 max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
	>
		<div onKeyDown={(event) => {
			if (event.key !== "Enter" || composingQuestionKey(event)) return;
			if (event.target instanceof HTMLInputElement) event.preventDefault();
			event.stopPropagation();
		}}>
			<SearchMenuList
				items={options}
				itemKey={(item) => item.id === null ? "top" : `folder-${item.id}`}
				searchTerms={(item) => [item.name]}
				isSelected={(item) => item.id === currentFolderId}
				onPick={(item) => {
					if (item.id === currentFolderId) onClose(true);
					else onPick(item.id);
				}}
				listbox={{ optionLabel: (item) => item.parentPath ? `${item.parentPath} / ${item.name}` : item.name }}
				requireQueryOrHighlight
				searchTestid="move-folder-search"
				listTestid="move-folder-list"
				optionTestid={(item) => `move-folder-option-${item.id ?? "top"}`}
				ariaLabel={t("sidebar.folderSearchAria")}
				placeholder={t("sidebar.folderSearchPlaceholder")}
				empty={t("sidebar.noFoldersMatch")}
				renderItem={(item, searching) => (
					<span className="flex w-full min-w-0 items-center gap-2" style={{ paddingLeft: searching ? 0 : item.depth * SIDEBAR_TREE_INDENT }}>
						{item.id !== null && <FolderIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
						<span className="min-w-0 flex-1">
							<span className="block truncate text-card-foreground" title={item.parentPath ? `${item.parentPath} / ${item.name}` : item.name}>{item.name}</span>
							{searching && item.parentPath && <span className="block truncate text-muted-foreground">{item.parentPath}</span>}
						</span>
						{item.id === currentFolderId && <CheckIcon aria-label="Current location" className="size-3.5 shrink-0" />}
					</span>
				)}
			/>
		</div>
	</MenuShell>;
}
