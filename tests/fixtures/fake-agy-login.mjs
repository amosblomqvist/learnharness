// A stand-in for `agy acp --login` in tests: prints a Google sign-in link, reads
// the pasted code from stdin, and on "good-code" writes the profile's token file.
// FAKE_AGY_URL overrides the printed link (to test link validation).
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const url = process.env.FAKE_AGY_URL ?? "https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=abc123";
process.stdout.write("Signing in to Antigravity\n");
process.stdout.write(`${url}\n`);
const rl = createInterface({ input: process.stdin });
rl.once("line", (code) => {
	if (code.trim() !== "good-code") process.exit(1);
	const dir = path.join(process.env.GEMINI_HOME, "antigravity-acp");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "antigravity-oauth-token"), "{}");
	process.exit(0);
});
