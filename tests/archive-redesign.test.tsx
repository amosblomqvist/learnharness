import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	applyChatOrganizationAction,
	isChatArchived,
	emptyChatOrganization,
	type ChatOrganization,
	type ChatFolder,
} from "../src/core/chat-organization.ts";
import { MoveDestinationBody, type MoveTargetItem } from "../components/chat-organization-interactions.tsx";
import { ArchivePage } from "../components/archive-page.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { SessionsSidebar, SidebarProvider } from "../components/sidebar.tsx";
import { SettingsDialogProvider as SettingsDialogProviderBase } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

function SettingsDialogProvider({ children }: { children: React.ReactNode }) {
	return <InteractionLayersProvider><SettingsDialogProviderBase>{children}</SettingsDialogProviderBase></InteractionLayersProvider>;
}

describe("Archive Redesign: Core and Hierarchy Restoration Rules", () => {
	it("restoring an individual conversation inside an archived folder restores only its necessary ancestor folder path, leaving other archived conversations and subfolders archived", () => {
		let state: ChatOrganization = emptyChatOrganization();

		// Create hierarchy: RootFolder -> SubFolderA (with Chat1 and Chat2), and SubFolderB (with Chat3)
		const now = new Date().toISOString();
		const rootFolder: ChatFolder = { id: "f_root", name: "Science", parentId: null, createdAt: now };
		const subFolderA: ChatFolder = { id: "f_subA", name: "Physics", parentId: "f_root", createdAt: now };
		const subFolderB: ChatFolder = { id: "f_subB", name: "Chemistry", parentId: "f_root", createdAt: now };

		state.folders = [rootFolder, subFolderA, subFolderB];
		state.placements = {
			c_1: { folderId: "f_subA", archivedAt: null },
			c_2: { folderId: "f_subA", archivedAt: null },
			c_3: { folderId: "f_subB", archivedAt: null },
		};

		const chatIds = new Set(["c_1", "c_2", "c_3"]);

		// Archive the whole root folder
		state = applyChatOrganizationAction(
			state,
			{ action: "archive", kind: "folder", id: "f_root" },
			chatIds,
			{ id: "fresh_1", createdAt: now },
		);

		// Verify everything is archived
		assert.ok(state.folders.every((f) => f.archivedAt !== null));
		assert.ok(Object.values(state.placements).every((p) => p.archivedAt !== null));
		assert.equal(isChatArchived(state, "c_1"), true);
		assert.equal(isChatArchived(state, "c_2"), true);
		assert.equal(isChatArchived(state, "c_3"), true);

		// Now restore ONLY c_1 (default restore, retaining original hierarchy path)
		state = applyChatOrganizationAction(
			state,
			{ action: "restore", kind: "chat", id: "c_1" },
			chatIds,
			{ id: "fresh_2", createdAt: now },
		);

		// Chat 1 must be restored
		assert.equal(state.placements["c_1"]?.archivedAt, null);
		assert.equal(isChatArchived(state, "c_1"), false);

		// Necessary ancestor path (f_subA and f_root) must be restored
		const fSubA = state.folders.find((f) => f.id === "f_subA");
		const fRoot = state.folders.find((f) => f.id === "f_root");
		assert.equal(fSubA?.archivedAt, null, "subFolderA ancestor must be unarchived");
		assert.equal(fRoot?.archivedAt, null, "rootFolder ancestor must be unarchived");

		// Sibling chat (c_2) in the same folder MUST REMAIN ARCHIVED
		assert.ok(state.placements["c_2"]?.archivedAt !== null, "c_2 must remain archived");
		assert.equal(isChatArchived(state, "c_2"), true);

		// Unrelated subfolder (f_subB) and chat (c_3) MUST REMAIN ARCHIVED
		const fSubB = state.folders.find((f) => f.id === "f_subB");
		assert.ok(fSubB?.archivedAt !== null, "subFolderB must remain archived");
		assert.ok(state.placements["c_3"]?.archivedAt !== null, "c_3 must remain archived");
		assert.equal(isChatArchived(state, "c_3"), true);
	});

	it("prevents restoring a chat or folder into an archived folder target", () => {
		const now = new Date().toISOString();
		const state: ChatOrganization = {
			version: 1,
			folders: [
				{ id: "f_arch", name: "Archived Target", parentId: null, createdAt: now, archivedAt: now },
			],
			placements: {
				c_1: { folderId: null, archivedAt: now },
			},
		};

		assert.throws(
			() => {
				applyChatOrganizationAction(
					state,
					{ action: "restore", kind: "chat", id: "c_1", targetParentId: "f_arch" },
					new Set(["c_1"]),
					{ id: "fresh", createdAt: now },
				);
			},
			{ message: /Cannot restore into an archived folder/ },
		);
	});
});

describe("Restore to selector lists only active valid destination folders", () => {
	it("MoveDestinationBody strictly excludes archived folders from destination list", () => {
		const activeFolder: ChatFolder = {
			id: "f_active",
			name: "Active Work",
			parentId: null,
			createdAt: "2026-01-01",
		};
		const archivedFolder: ChatFolder = {
			id: "f_archived",
			name: "Old Archive",
			parentId: null,
			createdAt: "2026-01-01",
			archivedAt: "2026-02-01",
		};

		const item: MoveTargetItem = {
			kind: "chat",
			id: "c_1",
			title: "Session to Restore",
			parentId: null,
			isRestore: true,
		};

		const html = renderToStaticMarkup(
			<MoveDestinationBody
				item={item}
				folders={[activeFolder, archivedFolder]}
				organization={{ version: 1, folders: [activeFolder, archivedFolder], placements: {} }}
				onClose={() => {}}
				onMove={() => {}}
			/>,
		);

		// Must render the active folder
		assert.ok(html.includes('data-testid="move-destination-f_active"'));
		assert.ok(html.includes("Active Work"));

		// Must NOT render the archived folder as a destination option
		assert.ok(!html.includes('data-testid="move-destination-f_archived"'));
		assert.ok(!html.includes("Old Archive"));

		// Must indicate Restore heading
		assert.ok(html.includes("Restore session"));
	});
});

describe("Archive Main Content Destination Scoping and Breadcrumbs", () => {
	const now = new Date().toISOString();
	const rootFolder: ChatFolder = { id: "f_root", name: "Science", parentId: null, createdAt: now, archivedAt: now };
	const subFolder: ChatFolder = { id: "f_sub", name: "Physics", parentId: "f_root", createdAt: now, archivedAt: now };
	const activeOriginFolder: ChatFolder = { id: "f_active", name: "Active Project", parentId: null, createdAt: now };

	const chatInFolder = {
		id: "c_in_folder",
		title: "Quantum Theory",
		kind: "teach" as const,
		folderId: "f_sub",
		createdAt: now,
		updatedAt: now,
		archivedAt: now,
	};
	const chatOriginActive = {
		id: "c_origin_active",
		title: "Active Project Notes",
		kind: "teach" as const,
		folderId: "f_active",
		createdAt: now,
		updatedAt: now,
		archivedAt: now,
	};
	const chatUnorganized = {
		id: "c_unorg",
		title: "Random Scratch",
		kind: "teach" as const,
		folderId: null,
		createdAt: now,
		updatedAt: now,
		archivedAt: now,
	};

	it("Unorganized destination scopes strictly to chats with no original folder", () => {
		const originalWindow = globalThis.window;
		try {
			(globalThis as Record<string, unknown>).window = {
				location: { pathname: "/archive", search: "?view=unorganized" },
				addEventListener: () => {},
				removeEventListener: () => {},
			};

			const html = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<ArchivePage
						initialFolders={[rootFolder, subFolder]}
						initialChats={[chatInFolder, chatOriginActive, chatUnorganized]}
						initialActiveFolders={[activeOriginFolder]}
					/>
				</ServerEventsProvider>,
			);

			// Real hierarchy breadcrumbs
			assert.ok(html.includes('data-testid="archive-breadcrumbs"'));
			assert.ok(html.includes("Unorganized"));

			// Must render unorganized list
			assert.ok(html.includes('data-testid="archive-unorganized-list"'));
			assert.ok(html.includes('data-testid="archive-chat-c_unorg"'));

			// Must NOT render chats with origin folders or in archived folders
			assert.ok(!html.includes('data-testid="archive-chat-c_in_folder"'));
			assert.ok(!html.includes('data-testid="archive-chat-c_origin_active"'), "Active origin chats must not appear in Unorganized");
			assert.ok(!html.includes('data-testid="archive-folders-section"'));
			assert.ok(!html.includes('data-testid="archive-folder-filter"'));
		} finally {
			(globalThis as Record<string, unknown>).window = originalWindow;
		}
	});
});

describe("Archive Redesign: Global Content, Search, and Folder-Scoped child navigation", () => {
	const now = new Date().toISOString();
	const rootFolder: ChatFolder = { id: "f_root", name: "Science", parentId: null, createdAt: now, archivedAt: now };
	const subFolder: ChatFolder = { id: "f_sub", name: "Physics", parentId: "f_root", createdAt: now, archivedAt: now };
	const otherFolder: ChatFolder = { id: "f_other", name: "History", parentId: null, createdAt: now, archivedAt: now };

	const chatInFolder = {
		id: "c_in_folder",
		title: "Quantum Mechanics",
		kind: "teach" as const,
		folderId: "f_sub",
		createdAt: now,
		updatedAt: now,
		archivedAt: now,
	};
	const chatPracticeInFolder = {
		id: "c_practice",
		title: "Physics Problem Set",
		kind: "practice" as const,
		folderId: "f_sub",
		createdAt: now,
		updatedAt: now,
		archivedAt: now,
	};
	const chatUnorganized = {
		id: "c_unorg",
		title: "General Notes",
		kind: "teach" as const,
		folderId: null,
		createdAt: now,
		updatedAt: now,
		archivedAt: now,
	};

	it("global name search", () => {
		const originalWindow = globalThis.window;
		try {
			// Case 1: Search for folder name "Physics" which does not appear in any chat title
			(globalThis as Record<string, unknown>).window = {
				location: { pathname: "/archive", search: "?q=Physics" },
				addEventListener: () => {},
				removeEventListener: () => {},
			};

			const htmlFolderSearch = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<ArchivePage
						initialFolders={[rootFolder, subFolder, otherFolder]}
						initialChats={[chatInFolder, chatUnorganized]}
						initialSearchQuery="Physics"
					/>
				</ServerEventsProvider>,
			);

			// Matching folder row must be displayed
			assert.ok(htmlFolderSearch.includes('data-testid="archive-folder-f_sub"'), "Global name search must match folder name");
			assert.ok(htmlFolderSearch.includes("Physics"));
			assert.ok(htmlFolderSearch.includes("In: Science"), "Origin metadata on folder row must be preserved in search results");

			// Unrelated folder must be excluded
			assert.ok(!htmlFolderSearch.includes('data-testid="archive-folder-f_other"'), "Unrelated folder must be excluded from search results");

			// Empty search state must NOT trigger because a folder matched
			assert.ok(!htmlFolderSearch.includes('data-testid="archive-no-results"'), "Empty state must not show when folder matches search");

			// Case 2: Search for session title "Quantum"
			const htmlChatSearch = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<ArchivePage
						initialFolders={[rootFolder, subFolder, otherFolder]}
						initialChats={[chatInFolder, chatUnorganized]}
						initialSearchQuery="Quantum"
					/>
				</ServerEventsProvider>,
			);

			assert.ok(htmlChatSearch.includes('data-testid="archive-chat-c_in_folder"'), "Global search must match session title");
			assert.ok(htmlChatSearch.includes("In: Science / Physics"), "Origin metadata on session must be preserved in search results");
			assert.ok(!htmlChatSearch.includes('data-testid="archive-chat-c_unorg"'), "Unmatching chat must be excluded");
		} finally {
			(globalThis as Record<string, unknown>).window = originalWindow;
		}
	});

	it("folder-scoped child-folder name search", () => {
		const originalWindow = globalThis.window;
		try {
			// Viewing rootFolder (f_root), searching for "Physics"
			(globalThis as Record<string, unknown>).window = {
				location: { pathname: "/archive", search: "?folder=f_root&q=Physics" },
				addEventListener: () => {},
				removeEventListener: () => {},
			};

			const html = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<ArchivePage
						initialFolders={[rootFolder, subFolder, otherFolder]}
						initialChats={[chatInFolder, chatUnorganized]}
						initialSearchQuery="Physics"
					/>
				</ServerEventsProvider>,
			);

			// Header affordances for selected folder
			assert.ok(html.includes('data-testid="archive-folder-header"'));

			// Keeps the selected folder itself out of results
			assert.ok(!html.includes('data-testid="archive-nested-folder-f_root"'), "Selected folder must be kept out of child folder results");
			assert.ok(!html.includes('data-testid="archive-folder-f_root"'), "Selected folder must not be rendered as a redundant row");

			// Matches child folder in nested folders
			assert.ok(html.includes('data-testid="archive-nested-folders"'));
			assert.ok(html.includes('data-testid="archive-nested-folder-f_sub"'), "Folder-scoped search must match child folder name");

			// Child folder remains navigable
			assert.ok(html.includes('href="/archive?folder=f_sub"'), "Child folder must remain navigable in folder-scoped search");

			// Out-of-scope folder must not appear
			assert.ok(!html.includes('data-testid="archive-nested-folder-f_other"'), "Out-of-scope folder must not appear");
		} finally {
			(globalThis as Record<string, unknown>).window = originalWindow;
		}
	});

	it("teaching/practice filters apply to sessions and exclude folders without matching sessions, while matching folder names are preserved", () => {
		const originalWindow = globalThis.window;
		try {
			(globalThis as Record<string, unknown>).window = {
				location: { pathname: "/archive", search: "" },
				addEventListener: () => {},
				removeEventListener: () => {},
			};

			// Case 1: Kind filter = practice, no search
			// rootFolder and subFolder contain chatPracticeInFolder (kind: practice)
			// otherFolder has NO sessions
			const htmlPractice = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<ArchivePage
						initialFolders={[rootFolder, subFolder, otherFolder]}
						initialChats={[chatInFolder, chatPracticeInFolder]}
						initialKindFilter="practice"
					/>
				</ServerEventsProvider>,
			);

			// Folders with practice sessions must be included
			assert.ok(htmlPractice.includes('data-testid="archive-folder-f_sub"'));
			assert.ok(htmlPractice.includes('data-testid="archive-folder-f_root"'));

			// otherFolder has no practice sessions, so must be excluded
			assert.ok(!htmlPractice.includes('data-testid="archive-folder-f_other"'), "Folder without matching sessions must be excluded when filter is active");

			// Practice session is included, teaching session is excluded
			assert.ok(htmlPractice.includes('data-testid="archive-chat-c_practice"'));
			assert.ok(!htmlPractice.includes('data-testid="archive-chat-c_in_folder"'));

			// Case 2: Kind filter = practice, but search query matches otherFolder's name ("History")
			const htmlPracticeWithSearch = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<ArchivePage
						initialFolders={[rootFolder, subFolder, otherFolder]}
						initialChats={[chatInFolder, chatPracticeInFolder]}
						initialKindFilter="practice"
						initialSearchQuery="History"
					/>
				</ServerEventsProvider>,
			);

			// Matching folder name MUST still return relevant folder row
			assert.ok(htmlPracticeWithSearch.includes('data-testid="archive-folder-f_other"'), "Matching folder name must still return folder row even if it has no matching sessions");
			// Empty search state must NOT trigger because folder matched
			assert.ok(!htmlPracticeWithSearch.includes('data-testid="archive-no-results"'));
		} finally {
			(globalThis as Record<string, unknown>).window = originalWindow;
		}
	});
});

describe("Bug B Regression: Archive Sidebar Disclosures, Roots, and Expansion Rules", () => {
	const now = new Date().toISOString();
	const rootFolder: ChatFolder = { id: "f_root", name: "Science", parentId: null, createdAt: now, archivedAt: now };
	const midFolder: ChatFolder = { id: "f_mid", name: "Physics", parentId: "f_root", createdAt: now, archivedAt: now };
	const deepFolder: ChatFolder = { id: "f_deep", name: "Quantum", parentId: "f_mid", createdAt: now, archivedAt: now };

	it("active-parent archived child appears as navigation root", () => {
		const originalWindow = globalThis.window;
		try {
			(globalThis as Record<string, unknown>).window = {
				location: { pathname: "/archive", search: "" },
				localStorage: { getItem: () => null, setItem: () => {} },
				addEventListener: () => {},
				removeEventListener: () => {},
			};

			// f_orphan's parentId is f_active_parent which is NOT in archivedFolders
			const orphanFolder: ChatFolder = {
				id: "f_orphan",
				name: "Orphaned Subfolder",
				parentId: "f_active_parent",
				createdAt: now,
				archivedAt: now,
			};

			const html = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<SettingsDialogProvider>
						<SidebarProvider>
							<SessionsSidebar
								initialArchivedFolders={[orphanFolder]}
								initialArchivedChats={[]}
							/>
						</SidebarProvider>
					</SettingsDialogProvider>
				</ServerEventsProvider>,
			);

			// Must appear in archived folders navigation
			assert.ok(html.includes('data-testid="sidebar-archived-folders"'));
			assert.ok(html.includes('data-testid="sidebar-archive-folder-f_orphan"'), "Archived folder with non-archived parent must appear as root");
		} finally {
			(globalThis as Record<string, unknown>).window = originalWindow;
		}
	});

	it("mixed children and chats expands only child folders", () => {
		const originalWindow = globalThis.window;
		try {
			(globalThis as Record<string, unknown>).window = {
				location: { pathname: "/archive", search: "" },
				localStorage: { getItem: () => null, setItem: () => {} },
				addEventListener: () => {},
				removeEventListener: () => {},
			};

			const html = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<SettingsDialogProvider>
						<SidebarProvider>
							<SessionsSidebar
								initialArchivedFolders={[rootFolder, midFolder]}
								initialArchivedChats={[
									{ id: "c_direct_root", title: "Direct Chat in Root", kind: "teach", folderId: "f_root", createdAt: now, updatedAt: now, archivedAt: now },
									{ id: "c_in_mid", title: "Chat in Mid", kind: "teach", folderId: "f_mid", createdAt: now, updatedAt: now, archivedAt: now },
								]}
								initialExpandedFolderIds={new Set(["f_root"])}
							/>
						</SidebarProvider>
					</SettingsDialogProvider>
				</ServerEventsProvider>,
			);

			// Under rootFolder, only childFolder f_mid is rendered
			assert.ok(html.includes('data-testid="sidebar-archive-folder-f_mid"'));
			// Chats must NEVER be rendered in the sidebar tree
			assert.ok(!html.includes("Direct Chat in Root"), "Sidebar archive tree must only expand child folders, never chats");
			assert.ok(!html.includes("Chat in Mid"), "Chats must not appear in sidebar tree");
		} finally {
			(globalThis as Record<string, unknown>).window = originalWindow;
		}
	});

	it("deep ancestor auto-expansion reveals ancestor path for selected child folder", () => {
		const originalWindow = globalThis.window;
		try {
			// Selecting f_deep: ?folder=f_deep, started completely collapsed (new Set())
			(globalThis as Record<string, unknown>).window = {
				location: { pathname: "/archive", search: "?folder=f_deep" },
				localStorage: { getItem: () => null, setItem: () => {} },
				addEventListener: () => {},
				removeEventListener: () => {},
			};

			const html = renderToStaticMarkup(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<SettingsDialogProvider>
						<SidebarProvider>
							<SessionsSidebar
								initialArchivedFolders={[rootFolder, midFolder, deepFolder]}
								initialArchivedChats={[]}
								initialExpandedFolderIds={new Set()}
							/>
						</SidebarProvider>
					</SettingsDialogProvider>
				</ServerEventsProvider>,
			);

			// f_root and f_mid must both be auto-expanded so f_deep is visible
			assert.ok(html.includes('data-testid="sidebar-archive-folder-f_root"'));
			assert.ok(html.includes('data-testid="sidebar-archive-folder-f_mid"'));
			assert.ok(html.includes('data-testid="sidebar-archive-folder-f_deep"'), "Ancestor path must be auto-expanded to make selected folder visible");
			assert.ok(
				html.includes('sidebar-archive-folder-f_deep') &&
				html.includes("bg-accent text-foreground font-semibold"),
				"Selected folder f_deep must be active",
			);
		} finally {
			(globalThis as Record<string, unknown>).window = originalWindow;
		}
	});
});
