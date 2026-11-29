import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { GraphSourcesGroups } from "../components/settings/graph-sources.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

it("lists sources with claim counts, imports, and opens the delete dialog", async () => {
	const fetch = (async (url: string) => {
		if (url === "/api/graph") return Response.json({ propositions: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: { a: ["src_1"], b: ["src_1"], c: ["s1"] } });
		if (url === "/api/graph/status") return Response.json({ runs: [] });
		if (url === "/api/graph/sources") return Response.json({
			organization: { version: 1, folders: [], placements: {} },
			sources: [
				{ id: "src_1", kind: "notes", label: "Linear algebra", createdAt: null, filePath: "/notes/la.md" },
				{ id: "s1", kind: "chat", label: "Gradient descent", createdAt: null },
				{ id: "p1", kind: "chat", chatKind: "practice", label: "Practice run", createdAt: null },
				{ id: "gone", kind: "missing", label: null, createdAt: null },
			],
		});
		return Response.json({});
	}) as typeof globalThis.fetch;
	const f = await mountPluginChrome({ activate() {} }, <GraphSourcesGroups />, { pathname: "/", fetch });
	try {
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
		assert.ok(document.querySelector('[data-testid="import-files"]'));
		assert.ok(document.querySelector('[data-testid="import-folder"]'));
		const rows = [...document.querySelectorAll('[data-testid^="source-row-"]')].map((r) => r.textContent);
		assert.deepEqual(rows, ["Linear algebraNotes, 2 claimsDelete", "Gradient descentLesson, 1 claimDelete"]);
		const del = document.querySelector<HTMLButtonElement>('[data-testid="source-row-src_1"] button')!;
		await act(async () => del.click());
		assert.ok(document.querySelector('[data-testid="delete-source-dialog"]'));
		assert.match(document.querySelector('[data-testid="source-deletion-names"]')!.textContent!, /Linear algebra/);
	} finally { await f.close(); }
});
