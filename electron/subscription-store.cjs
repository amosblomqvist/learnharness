"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const PROVIDERS = ["github-copilot", "xai", "google-antigravity"];
const failure = (code) => Object.assign(new Error(code), { code });
const nonempty = (value) => typeof value === "string" && value.length > 0 && !/[\x00-\x20\x7f]/.test(value);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function validAntigravityModel(model) {
	return !!model && nonempty(model.id) && typeof model.name === "string" && Array.isArray(model.input) && Number.isFinite(model.contextWindow) && Number.isFinite(model.maxTokens)
		&& (model.routes ? Object.values(model.routes).every(nonempty) : nonempty(model.modelId));
}
function validateAntigravityAccount(account) {
	if (!account || typeof account !== "object") throw failure("storage");
	if (!nonempty(account.id)) throw failure("storage");
	if (account.email !== undefined && typeof account.email !== "string") throw failure("storage");
	if (account.label !== undefined && typeof account.label !== "string") throw failure("storage");
	const cred = account.credential ?? (account.access && account.refresh ? {
		type: "oauth",
		access: account.access,
		refresh: account.refresh,
		expires: account.expires ?? 0,
		antigravityCatalog: account.antigravityCatalog,
		email: account.email,
		label: account.label,
		projectId: account.projectId,
	} : undefined);
	if (cred) validateCredential("google-antigravity", cred);
	return account;
}
function validateCredential(providerId, credential) {
	if (!credential || credential.type !== "oauth" || !nonempty(credential.access) || !nonempty(credential.refresh) || !Number.isFinite(credential.expires) || credential.expires < 0) throw failure("storage");
	if (providerId === "github-copilot") {
		if (credential.enterpriseUrl !== undefined && !safeDomain(credential.enterpriseUrl)) throw failure("storage");
		if (credential.availableModelIds !== undefined && (!Array.isArray(credential.availableModelIds) || !credential.availableModelIds.every(nonempty))) throw failure("storage");
	}
	if (providerId === "google-antigravity") {
		if (credential.antigravityCatalog !== undefined && (!Array.isArray(credential.antigravityCatalog) || !credential.antigravityCatalog.every(validAntigravityModel))) throw failure("storage");
		if (credential.email !== undefined && typeof credential.email !== "string") throw failure("storage");
		if (credential.label !== undefined && typeof credential.label !== "string") throw failure("storage");
		if (credential.projectId !== undefined && typeof credential.projectId !== "string") throw failure("storage");
	}
	return credential;
}
function safeDomain(value) {
	if (typeof value !== "string" || !value || /[\s/:@?#\\]/.test(value)) return false;
	try { return new URL(`https://${value}`).hostname === value; } catch { return false; }
}
function safeHttps(value) {
	try {
		const url = new URL(value);
		return url.protocol === "https:" && !url.username && !url.password;
	} catch { return false; }
}
function validateState(providerId, state) {
	if (!PROVIDERS.includes(providerId) || !state || state.version !== 1 || typeof state.allowBackgroundUse !== "boolean") throw failure("storage");
	if (providerId === "google-antigravity") {
		if (Array.isArray(state.accounts)) {
			const activeId = state.activeId ?? state.activeAccountId ?? null;
			if (!(activeId === null || nonempty(activeId))) throw failure("storage");
			const ids = new Set();
			for (const account of state.accounts) {
				validateAntigravityAccount(account);
				if (ids.has(account.id)) throw failure("storage");
				ids.add(account.id);
			}
			if (activeId !== null && !ids.has(activeId)) throw failure("storage");
			if (state.connectionId !== undefined && state.connectionId !== null && !nonempty(state.connectionId)) throw failure("storage");
			if (state.credential !== undefined) validateCredential("google-antigravity", state.credential);
			return state;
		}
		const hasId = Object.hasOwn(state, "connectionId");
		if (hasId !== Object.hasOwn(state, "credential") || (hasId && !UUID_REGEX.test(state.connectionId))) throw failure("storage");
		if (hasId) validateCredential(providerId, state.credential);
		return state;
	}
	const hasId = Object.hasOwn(state, "connectionId");
	if (hasId !== Object.hasOwn(state, "credential") || (hasId && !UUID_REGEX.test(state.connectionId))) throw failure("storage");
	if (hasId) validateCredential(providerId, state.credential);
	return state;
}
/** Main-process-only, one independent owner-only file per provider. No recovery writes on corruption. */
function fileStore(file, providerId, io = fs) {
	return {
		async read() {
			try {
				const stat = await io.lstat(file);
				if (!stat.isFile() || (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || (typeof process.getuid === "function" && stat.uid !== process.getuid())))) throw failure("storage");
				return validateState(providerId, JSON.parse(await io.readFile(file, "utf8")));
			}
			catch (error) {
				if (error.code === "ENOENT") {
					return providerId === "google-antigravity"
						? { version: 1, allowBackgroundUse: true, activeId: null, accounts: [] }
						: { version: 1, allowBackgroundUse: true };
				}
				throw failure("storage");
			}
		},
		async write(state) {
			validateState(providerId, state);
			const temporary = `${file}.${randomUUID()}.tmp`;
			let handle;
			try {
				await io.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
				handle = await io.open(temporary, "wx", 0o600);
				await handle.writeFile(`${JSON.stringify(state)}\n`);
				await handle.sync(); await handle.close(); handle = null;
				await io.rename(temporary, file);
				if (process.platform !== "win32") {
					const directory = await io.open(path.dirname(file), "r");
					try { await directory.sync(); } finally { await directory.close(); }
				}
			} catch { throw failure("storage"); }
			finally { await handle?.close().catch(() => {}); await io.unlink(temporary).catch(() => {}); }
		},
	};
}
module.exports = { PROVIDERS, failure, validateCredential, validateAntigravityAccount, validateState, safeDomain, safeHttps, fileStore };
