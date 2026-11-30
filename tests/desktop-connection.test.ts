import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { it } from "node:test";

const electronDir = fileURLToPath(new URL("../electron/", import.meta.url));
const { createConnectionIPC } = createRequire(import.meta.url)("../electron/connection-ipc.cjs");

it("the connection IPC trusts only the configured top frame or the exact bundled recovery page", () => {
	const { connectionSenders, trustedConnectionSender } = createConnectionIPC({});
	const frame = { origin: "https://host.example", url: "https://host.example/chat/a" };
	const sender = { mainFrame: frame };
	connectionSenders.set(sender, { origin: "https://host.example", allowLocal: false });
	assert.equal(trustedConnectionSender({ sender, senderFrame: frame }), true);
	assert.equal(trustedConnectionSender({ sender, senderFrame: { ...frame } }), false, "a child frame cannot impersonate the top frame");
	frame.origin = "null";
	assert.equal(trustedConnectionSender({ sender, senderFrame: frame }), false, "a sandboxed frame is not trusted by its displayed URL");
	frame.origin = "https://other.example";
	assert.equal(trustedConnectionSender({ sender, senderFrame: frame }), false);
	connectionSenders.set(sender, { allowLocal: true });
	frame.origin = "file://";
	frame.url = pathToFileURL(join(electronDir, "connection.html")).href + "?error=Offline";
	assert.equal(trustedConnectionSender({ sender, senderFrame: frame }), true);
	frame.url = "file:///tmp/other.html";
	assert.equal(trustedConnectionSender({ sender, senderFrame: frame }), false);
});

it("the Connection page gets the selected theme's mode and window colour, dark by default", () => {
	assert.deepEqual(createConnectionIPC({}).pageAppearance(), { mode: "dark", background: "#141414" });
	assert.deepEqual(createConnectionIPC({ appearance: () => ({ mode: "light", background: "#faf9f5" }) }).pageAppearance(), { mode: "light", background: "#faf9f5" });
	assert.deepEqual(createConnectionIPC({ appearance: () => ({ mode: "light", background: "not a colour" }) }).pageAppearance(), { mode: "light", background: "#f5f5f3" });
});

it("the Connection page keeps the hooks its script needs and loads nothing from outside the app", async () => {
	const { readFile, access } = await import("node:fs/promises");
	const html = await readFile(join(electronDir, "connection.html"), "utf8");
	for (const hook of ['id="connection-form"', 'id="host"', 'id="error"', 'id="connect"', 'name="mode" value="local"', 'name="mode" value="host"', 'role="alert"', 'src="connection.js"'])
		assert.ok(html.includes(hook), `missing ${hook}`);
	const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? "";
	assert.match(csp, /default-src 'none'/);
	assert.doesNotMatch(csp, /https?:|\*|data:/, "no remote or data sources");
	assert.doesNotMatch(html.replace(/placeholder="[^"]*"/g, ""), /(?:src|href|url\()\s*=?\s*["'(]?https?:/i, "no remote asset");
	await access(join(electronDir, "fonts", "cmunbx.ttf"));
});
