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
	if (!existing.isSymbolicLink() || fs.realpathSync.native(destination) !== target) {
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
): string {
	const privateRoot = path.join(runDir, "gemini");
	const configDir = path.join(privateRoot, "config");
	ensureDirectory(privateRoot);
	ensureDirectory(configDir);
	linkDirectory(path.join(profileDir, "antigravity-acp"), path.join(privateRoot, "antigravity-acp"), platform);

	const settings = path.join(profileDir, "config", "config.json");
	if (fs.statSync(settings, { throwIfNoEntry: false })?.isFile()) {
		writeFileAtomicSync(path.join(configDir, "config.json"), fs.readFileSync(settings), { mode: 0o600 });
	}
	for (const segments of [["config", "skills"], ["skills"], ["antigravity-cli", "skills"]]) {
		const source = path.join(profileDir, ...segments);
		if (!fs.statSync(source, { throwIfNoEntry: false })?.isDirectory()) continue;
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
