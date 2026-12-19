import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";

// Set this test process's locations BEFORE importing config/agent modules.
// Real files only (no symlinks) so the Windows admin-share checks also run
// without SeCreateSymbolicLinkPrivilege.
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "lh-unc-access-")));
const home = path.join(root, "home");
const auth = path.join(root, "private", "auth.json");
const data = path.join(root, "private", "data");
const previous = Object.fromEntries(["HOME", "USERPROFILE", "LH_AUTH_FILE", "LH_DATA_DIR"].map((key) => [key, process.env[key]]));
Object.assign(process.env, { HOME: home, USERPROFILE: home, LH_AUTH_FILE: auth, LH_DATA_DIR: data });
after(async () => {
	for (const [key, value] of Object.entries(previous)) {
		if (value === undefined) delete process.env[key]; else process.env[key] = value;
	}
	await fs.rm(root, { recursive: true, force: true });
});

async function write(relative: string, body = "LH_UNC_SECRET_MARKER\n"): Promise<void> {
	const file = path.join(root, relative);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, body);
}
await write("home/notes/topic.md", "ordinary study notes\n");
await write("home/.ssh/id_rsa");
await write("home/.ssh/id_ed25519");
await write("private/auth.json");
await write("elsewhere/.env");
await write("private/data/chats/session.json", "ordinary learning record\n");

const { comparisonPath } = await import("../src/agent/tools/file-access.ts");
const { resolveSourcePath, walkFiles } = await import("../src/agent/tools/fs-shared.ts");
const { readTool } = await import("../src/agent/tools/read.ts");
const { lsTool } = await import("../src/agent/tools/ls.ts");
const { findTool } = await import("../src/agent/tools/find.ts");
const { grepTool } = await import("../src/agent/tools/grep.ts");

async function text(tool: AgentTool<any>, args: unknown): Promise<string> {
	const result = await tool.execute!("synthetic", args);
	assert.equal(result.content[0]?.type, "text");
	return (result.content[0] as { text: string }).text;
}
const denied = /Access denied: .* is a protected location/;

// Live Windows admin-share path for this fixture, e.g. \\localhost\C$\Users\...
async function localAdminShare(): Promise<string | undefined> {
	if (process.platform !== "win32") return undefined;
	const match = /^([A-Za-z]):\\(.*)$/.exec(root.replace(/^\\\\\?\\/, ""));
	if (!match) return undefined;
	const share = `\\\\localhost\\${match[1]!.toUpperCase()}$\\${match[2]!}`;
	try { await fs.stat(share); return share; } catch { return undefined; }
}

describe("source access: Windows local admin-share aliases", () => {
	it("denies .ssh key, auth file and .env through \\\\localhost\\<drive>$ aliases in read, grep, ls, find and resolveSourcePath", async (t) => {
		const share = await localAdminShare();
		if (!share) return t.skip("local Windows admin share is not reachable");
		const unc = (relative: string) => `${share}\\${relative.split("/").join("\\")}`;
		for (const file of [unc("home/.ssh/id_rsa"), unc("private/auth.json"), unc("elsewhere/.env")]) {
			assert.throws(() => resolveSourcePath(file), denied);
			await assert.rejects(readTool.execute!("s", { path: file }), denied);
			await assert.rejects(grepTool.execute!("s", { path: file, pattern: "LH_UNC_SECRET_MARKER" }), denied);
			await assert.rejects(lsTool.execute!("s", { path: file }), denied);
			await assert.rejects(findTool.execute!("s", { path: file, pattern: "*" }), denied);
		}
		await assert.rejects(lsTool.execute!("s", { path: unc("home/.ssh") }), denied);
		await assert.rejects(findTool.execute!("s", { path: unc("home/.ssh"), pattern: "*" }), denied);
		await assert.rejects(walkFiles(unc("home/.ssh"), () => assert.fail("protected admin-share alias must not be walked")), denied);
		assert.equal(await text(grepTool, { path: share, pattern: "LH_UNC_SECRET_MARKER" }), "No matches found");
		const found = await text(findTool, { path: share, pattern: "*" });
		assert.match(found, /private\/data\/chats\/session\.json/);
		assert.doesNotMatch(found, /id_rsa|id_ed25519|auth\.json|elsewhere\/\.env/i);
	});

	it("keeps ordinary UNC-alias reads and UNC allowed-folder containment consistent", async (t) => {
		const share = await localAdminShare();
		if (!share) return t.skip("local Windows admin share is not reachable");
		const unc = (relative: string) => `${share}\\${relative.split("/").join("\\")}`;
		const topic = unc("home/notes/topic.md");
		assert.equal(comparisonPath(resolveSourcePath(topic)), comparisonPath(path.join(home, "notes", "topic.md")));
		assert.match(await text(readTool, { path: topic }), /ordinary study notes/);
		assert.match(await text(lsTool, { path: unc("home/notes") }), /topic\.md/);
		assert.match(await text(grepTool, { path: unc("home/notes"), pattern: "ordinary study" }), /topic\.md:1: ordinary study notes/);
		const uncAllowed = { restricted: true, folders: [unc("home/notes")], unavailable: [] };
		assert.equal(comparisonPath(resolveSourcePath(topic, uncAllowed)), comparisonPath(path.join(home, "notes", "topic.md")));
		const driveAllowed = { restricted: true, folders: [path.join(home, "notes")], unavailable: [] };
		assert.equal(comparisonPath(resolveSourcePath(topic, driveAllowed)), comparisonPath(path.join(home, "notes", "topic.md")));
		assert.throws(() => resolveSourcePath(unc("elsewhere"), uncAllowed), /Access denied: .*outside the allowed folders/);
		assert.throws(() => resolveSourcePath(path.join(home, ".ssh", "id_rsa"), uncAllowed), denied);
	});
});
