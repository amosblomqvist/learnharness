/** Exercise the real payload builder against synthetic fixtures, never the repo payload. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer, PayloadRefusal } from "../scripts/build-server.mjs";

for (const name of ["chatgpt-credentials.json", "github-copilot-credentials.json", "xai-credentials.json"]) {
	for (const secret of [name, `${name}.fixture.tmp`])
		test(`payload builder refuses web credentials: ${secret}`, async () => {
			const root = mkdtempSync(path.join(tmpdir(), "lh-sub-payload-"));
			try {
				// The smallest tree that reaches the safety scan: a client build carrying the secret.
				mkdirSync(path.join(root, "dist-client"), { recursive: true });
				writeFileSync(path.join(root, "dist-client", "index.html"), "<html></html>");
				writeFileSync(path.join(root, "dist-client", secret), "fixture-not-real-credentials", { mode: 0o600 });
				mkdirSync(path.join(root, "scripts"));
				copyFileSync(new URL("../scripts/plugin-loader.cjs", import.meta.url), path.join(root, "scripts", "plugin-loader.cjs"));
				await assert.rejects(
					buildServer({
						root,
						bundle: (standalone: string) => {
							writeFileSync(path.join(standalone, "server.mjs"), "// fixture");
							return { externals: [] };
						},
					}),
					(error: Error) =>
						error instanceof PayloadRefusal && error.message.includes(`REFUSING: standalone contains dist-client/${secret}`),
				);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		});
}
