import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_CLI_PROVIDERS, parseLocalCliOptions, type LocalCliId } from "../core/local-cli.ts";
import { settingsStore } from "../store/settings.ts";
import { initAuthEnv } from "./keys.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";
import { inspectClaudeInstallation } from "../agent/claude-code/installation.ts";
import { getClaudeBinary } from "../agent/claude-code/binary.ts";
import { getAntigravityBinary } from "../agent/antigravity/binary.ts";
import { refreshAntigravityCatalog } from "./antigravity-config.ts";
import { CodexClient, codexBinary } from "../agent/codex/client.ts";
import { codexModel, codexModels, setCodexModels, type CodexModelOffer } from "../agent/codex/provider.ts";

export function codexInstalled(): boolean { return settingsStore.readSettings()?.codexCli?.enabled === true && codexBinary() !== null; }
export function codexAvailable(): boolean { return codexInstalled() && codexModels().length > 0; }
const CODEX_STATE = Symbol.for("lh.codex.discovery");
type Discovery = { identity: string; checked: number; error?: string; inflight?: Promise<number> };
const discovery = globalThis as typeof globalThis & { [CODEX_STATE]?: Discovery };
export function codexDiscoveryNeeded(): boolean { return codexInstalled() && !codexModels().length && !(discovery[CODEX_STATE]?.error && Date.now() - discovery[CODEX_STATE]!.checked < 15_000); }
export function codexCatalogError(): string | undefined { return codexInstalled() ? discovery[CODEX_STATE]?.error : undefined; }

export async function discoverCodex(force = false): Promise<number> {
	const identity = JSON.stringify([codexBinary(), settingsStore.readSettings()?.localCli?.["codex-cli"] ?? {}]);
	let state = discovery[CODEX_STATE];
	if (!state || state.identity !== identity) { state = { identity, checked: 0 }; discovery[CODEX_STATE] = state; setCodexModels([]); }
	if (state.inflight) return state.inflight;
	if (!force && codexModels().length && Date.now() - state.checked < 300_000) return codexModels().length;
	const target = state;
	state.inflight = probeCodex(() => discovery[CODEX_STATE] === target && identity === JSON.stringify([codexBinary(), settingsStore.readSettings()?.localCli?.["codex-cli"] ?? {}]))
		.then(count => { target.error = undefined; return count; })
		.catch(error => { target.error = error instanceof Error ? error.message : "Codex discovery failed"; throw error; })
		.finally(() => { target.checked = Date.now(); delete target.inflight; });
	return state.inflight;
}

async function probeCodex(isCurrent: () => boolean): Promise<number> {
	const binary = codexBinary();
	if (!binary) throw new Error("Codex executable not found. Install it or choose its absolute path.");
	const cwd = await mkdtemp(join(tmpdir(), "lh-codex-catalog-"));
	let client: CodexClient | undefined;
	try {
		client = new CodexClient(binary, cwd);
		await client.initialize();
		const offers: CodexModelOffer[] = [];
		let cursor: string | null = null;
		const seen = new Set<string>();
		do {
			const page: { data: CodexModelOffer[]; nextCursor: string | null } = await client.request("model/list", { cursor, limit: 100 });
			if (!Array.isArray(page.data) || page.data.some(m => typeof m.model !== "string" || typeof m.displayName !== "string" || !Array.isArray(m.supportedReasoningEfforts))) throw new Error("Codex returned an unsupported model catalog");
			offers.push(...page.data.filter(m => !m.hidden));
			cursor = page.nextCursor;
			if (offers.length > 1000 || (cursor && seen.has(cursor))) throw new Error("Codex model catalog exceeded its limit");
			if (cursor) seen.add(cursor);
		} while (cursor);
		if (!isCurrent()) throw new Error("Codex settings changed during discovery; check again");
		setCodexModels(offers.map(codexModel));
		return codexModels().length;
	} finally { await client?.close(); await rm(cwd, { recursive: true, force: true }); }
}

export async function localCliResponse(request: Request, id: string): Promise<Response> {
	const provider = LOCAL_CLI_PROVIDERS.find(p => p.id === id);
	if (request.method !== "GET" && request.method !== "PUT") return Response.json({ error: "Method not allowed" }, { status: 405 });
	if (!provider) return Response.json({ error: "Unknown CLI provider" }, { status: 404 });
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("x-learnharness-local-cli") !== "1" || request.headers.get("sec-fetch-site") === "cross-site" || (request.headers.has("origin") && request.headers.get("origin") !== origin)) return Response.json({ error: "CLI configuration requires a same-origin LearnHarness request" }, { status: 403 });
	initAuthEnv();
	const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
	if (request.method === "PUT") {
		const text = await request.text();
		if (text.length > 64 * 1024) return Response.json({ error: "CLI configuration is too large" }, { status: 413, headers });
		let body;
		try { body = JSON.parse(text); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400, headers }); }
		if (!body || typeof body.enabled !== "boolean") return Response.json({ error: "enabled must be a boolean" }, { status: 400, headers });
		const parsed = parseLocalCliOptions(body.options);
		if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400, headers });
		if (id === "antigravity" && parsed.settings.modelIds?.length) return Response.json({ error: "Antigravity requires a model advertised by its CLI catalog" }, { status: 400, headers });
		if (id === "claude-code" && parsed.settings.sandbox !== undefined) return Response.json({ error: "Claude Code uses permission mode; sandbox selection is unsupported" }, { status: 400, headers });
		if (id === "codex-cli" && parsed.settings.permissionMode !== undefined) return Response.json({ error: "Codex uses sandbox selection; Claude permission modes are unsupported" }, { status: 400, headers });
		if (id === "antigravity" && (parsed.settings.sandbox === "read-only" || parsed.settings.permissionMode === "bypassPermissions")) return Response.json({ error: "Antigravity does not support this permission setting" }, { status: 400, headers });
		const record = settingsStore.readSettings() ?? { version: 1 };
		try { settingsStore.writeSettings({ ...record, [provider.section]: { enabled: body.enabled }, localCli: { ...record.localCli, [id]: parsed.settings } }); }
		catch { return Response.json({ error: "Could not save CLI settings" }, { status: 500, headers }); }
		if (id === "codex-cli") { setCodexModels([]); delete discovery[CODEX_STATE]; }
	}
	const record = settingsStore.readSettings();
	const enabled = record?.[provider.section]?.enabled === true;
	const options = record?.localCli?.[id as LocalCliId] ?? {};
	let status = "Disconnected";
	let error: string | undefined;
	const binary = id === "claude-code" ? getClaudeBinary() : id === "antigravity" ? getAntigravityBinary() : codexBinary();
	if (enabled) {
		try {
			if (id === "claude-code") {
				const check = await inspectClaudeInstallation();
				status = check.state === "meets-minimum" ? `Version ${check.version} · installed` : check.state;
			} else if (id === "antigravity") {
				const check = await refreshAntigravityCatalog({ force: true });
				status = check.modelCount ? `${check.modelCount} models discovered` : check.state;
				error = check.catalogError;
			} else status = `${await discoverCodex(true)} models discovered`;
		} catch (cause) { error = cause instanceof Error ? cause.message : "CLI check failed"; status = "Connection check failed"; }
	}
	return Response.json({ enabled, options, binary, status, ...(error ? { error } : {}) }, { headers });
}
