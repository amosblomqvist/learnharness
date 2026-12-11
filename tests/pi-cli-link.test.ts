/**
 * A pi CLI reached through a link keeps the link's name: multi-call
 * wrappers (one binary installed as `pi` and other names) dispatch on the
 * name they are run as, so resolving the link to its target would run a
 * different command and fail Pi's login refresh — and the expired login
 * would then go out as a request credential.
 *
 * PI_BIN is a `pi` symlink to a shell script that only acts as pi when run
 * by that name. Throwaway values only.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";

for (const name of ["OPENAI_API_KEY", "LH_IGNORE_ENV_KEYS", "PI_CODING_AGENT_DIR"]) delete process.env[name];

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pi-cli-link-"));
const PI_DIR = path.join(TMP, "pi-home", "agent");
fs.mkdirSync(PI_DIR, { recursive: true });
process.env.LH_DATA_DIR = path.join(TMP, "data");
process.env.LH_AUTH_FILE = path.join(TMP, "auth.json");
fs.writeFileSync(path.join(PI_DIR, "auth.json"), JSON.stringify({
	openai: { type: "oauth", access: "expired-access", refresh: "r", expires: 0 },
}));

const WRAPPER = path.join(TMP, "multicall");
fs.writeFileSync(WRAPPER, `#!/bin/sh
[ "$(basename "$0")" = pi ] || { echo "error: unknown command '$3'" >&2; exit 1; }
[ "$*" = "auth print-bearer-token --provider openai --min-expiry 10m" ] || exit 2
printf '{"openai":{"type":"oauth","access":"refreshed-via-link","refresh":"r","expires":%s}}' "$(( $(date +%s) * 1000 + 3600000 ))" > "$PI_CODING_AGENT_DIR/auth.json"
`, { mode: 0o755 });
const LINK = path.join(TMP, "bin", "pi");
fs.mkdirSync(path.dirname(LINK));
fs.symlinkSync(WRAPPER, LINK);
process.env.PI_BIN = LINK;

const { settingsStore } = await import("../src/store/settings.ts");
settingsStore.writeSettings({ version: 1, pi: { dir: path.join(TMP, "pi-home") } });
const { findPiCli } = await import("../src/server/pi-global.ts");
const { piModels } = await import("../src/agent/models.ts");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

it("runs a linked pi by its link name, so Pi can refresh the login", async () => {
	assert.equal(findPiCli(), LINK);
	assert.equal((await piModels().getAuth("openai"))?.auth.apiKey, "refreshed-via-link");
});
