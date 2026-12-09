import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../../fs/atomic-write.ts";
import type { AcpMcpServer } from "./acp-client.ts";

function ensureDirectory(directory: string): void {
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	if (!fs.lstatSync(directory).isDirectory()) throw new Error("Invalid private Antigravity profile directory");
}

function linkDirectory(source: string, destination: string, platform: NodeJS.Platform): void {
	const target = fs.realpathSync.native(source);
	const existing = fs.lstatSync(destination, { throwIfNoEntry: false });
	if (!existing) {
		fs.symlinkSync(target, destination, platform === "win32" ? "junction" : "dir");
		return;
	}
	let resolvedDestination: string | null = null;
	if (existing.isSymbolicLink()) {
		try {
			resolvedDestination = fs.realpathSync.native(destination);
		} catch {
			resolvedDestination = null;
		}
	}
	if (!existing.isSymbolicLink() || resolvedDestination !== target) {
		throw new Error(`Invalid Antigravity profile link: ${destination}`);
	}
}

/** Give each CLI process its own bridge settings while retaining the native ACP store. */
export function prepareAntigravityMcpProfile(
	profileDir: string,
	runDir: string,
	server: AcpMcpServer,
	toolNames: readonly string[],
	platform: NodeJS.Platform = process.platform,
	privateRoot = path.join(runDir, "gemini"),
): string {
	const configDir = path.join(privateRoot, "config");
	ensureDirectory(privateRoot);
	ensureDirectory(configDir);
	linkDirectory(path.join(profileDir, "antigravity-acp"), path.join(privateRoot, "antigravity-acp"), platform);

	const settings = path.join(profileDir, "config", "config.json");
	try {
		const bytes = fs.readFileSync(settings);
		writeFileAtomicSync(path.join(configDir, "config.json"), bytes, { mode: 0o600 });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException)?.code;
		if (code !== "ENOENT" && code !== "EISDIR") throw error;
	}
	for (const segments of [["config", "skills"], ["skills"], ["antigravity-cli", "skills"]]) {
		const source = path.join(profileDir, ...segments);
		try {
			if (!fs.statSync(source).isDirectory()) continue;
		} catch {
			continue;
		}
		const destination = path.join(privateRoot, ...segments);
		ensureDirectory(path.dirname(destination));
		linkDirectory(source, destination, platform);
	}

	const config = {
		mcpServers: {
			[server.name]: {
				serverUrl: server.url,
				headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])),
				timeoutSeconds: -1,
				tools: Object.fromEntries(toolNames.map((name) => [name, { eager: true }])),
			},
		},
	};
	writeFileAtomicSync(path.join(configDir, "mcp_config.json"), JSON.stringify(config), { mode: 0o600 });
	return privateRoot;
}
