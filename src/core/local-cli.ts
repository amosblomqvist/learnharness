export const LOCAL_CLI_PROVIDERS = [
	{ id: "claude-code", section: "claudeCode", label: "Claude Code", command: "claude" },
	{ id: "antigravity", section: "antigravity", label: "Antigravity", command: "agy" },
	{ id: "codex-cli", section: "codexCli", label: "Codex", command: "codex" },
] as const;
export type LocalCliId = typeof LOCAL_CLI_PROVIDERS[number]["id"];
export interface LocalCliOptions {
	executable?: string;
	modelIds?: string[];
	nativeTools?: boolean;
	cwd?: string;
	additionalDirectories?: string[];
	permissionMode?: "default" | "plan" | "acceptEdits" | "bypassPermissions";
	sandbox?: "read-only" | "workspace-write" | "danger-full-access";
}
export type LocalCliSettings = Partial<Record<LocalCliId, LocalCliOptions>>;

/** A structured configuration, never a shell command or arbitrary argument list. */
export function parseLocalCliOptions(value: unknown): { ok: true; settings: LocalCliOptions } | { ok: false; error: string } {
	if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "CLI settings must be an object" };
	const raw = value as Record<string, unknown>;
	const settings: LocalCliOptions = {};
	for (const key of Object.keys(raw)) if (!["executable", "modelIds", "nativeTools", "cwd", "additionalDirectories", "permissionMode", "sandbox"].includes(key)) return { ok: false, error: `Unknown CLI option: ${key}` };
	for (const key of ["executable", "cwd"] as const) {
		if (raw[key] === undefined || raw[key] === "") continue;
		if (typeof raw[key] !== "string" || raw[key].length > 4096 || /[\0\r\n]/.test(raw[key]) || !/^(\/|[A-Za-z]:[\\/])/.test(raw[key])) return { ok: false, error: `${key} must be an absolute path` };
		settings[key] = raw[key];
	}
	for (const key of ["modelIds", "additionalDirectories"] as const) {
		if (raw[key] === undefined) continue;
		if (!Array.isArray(raw[key]) || raw[key].length > 100 || raw[key].some(v => typeof v !== "string" || !v.trim() || v.length > 4096 || /[\0\r\n]/.test(v))) return { ok: false, error: `${key} must contain valid strings` };
		settings[key] = [...new Set(raw[key] as string[])];
		if (key === "additionalDirectories" && settings[key].some(v => !/^(\/|[A-Za-z]:[\\/])/.test(v))) return { ok: false, error: "Additional directories must be absolute paths" };
	}
	if (raw.nativeTools !== undefined) {
		if (typeof raw.nativeTools !== "boolean") return { ok: false, error: "nativeTools must be a boolean" };
		settings.nativeTools = raw.nativeTools;
	}
	if (raw.permissionMode !== undefined) {
		if (!["default", "plan", "acceptEdits", "bypassPermissions"].includes(raw.permissionMode as string)) return { ok: false, error: "Unsupported permission mode" };
		settings.permissionMode = raw.permissionMode as LocalCliOptions["permissionMode"];
	}
	if (raw.sandbox !== undefined) {
		if (!["read-only", "workspace-write", "danger-full-access"].includes(raw.sandbox as string)) return { ok: false, error: "Unsupported sandbox mode" };
		settings.sandbox = raw.sandbox as LocalCliOptions["sandbox"];
	}
	return { ok: true, settings };
}

export function parseLocalCliSettings(value: unknown): { ok: true; settings: LocalCliSettings } | { ok: false; error: string } {
	if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "CLI settings must be an object" };
	const settings: LocalCliSettings = {};
	for (const [id, options] of Object.entries(value)) {
		if (!LOCAL_CLI_PROVIDERS.some(p => p.id === id)) return { ok: false, error: "Unknown CLI provider" };
		const parsed = parseLocalCliOptions(options);
		if (!parsed.ok) return parsed;
		settings[id as LocalCliId] = parsed.settings;
	}
	return { ok: true, settings };
}
