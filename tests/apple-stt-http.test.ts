import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { AppleSpeechStatus } from "../src/core/dictation.ts";
import type { AppleSpeech } from "../src/server/local-stt/apple.ts";
import type { AppleSttDeps } from "../src/server/local-stt/apple-http.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-apple-stt-"));
process.env.LH_AUTH_FILE = path.join(tmp, "auth.json");
process.env.LH_DATA_DIR = path.join(tmp, "data");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { appleSttStatusResponse, appleSttInstallResponse, appleSttCancelResponse, transcribeApple } = await import("../src/server/local-stt/apple-http.ts");
const { writeSettings, readSettings } = await import("../src/store/settings.ts");
const { PUT: putSettings } = await import("../app/api/settings/[section]/route.ts");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const LOCALES = [
	{ id: "de_DE", label: "German (Germany)", installed: false },
	{ id: "en_US", label: "English (United States)", installed: true },
];

/** A recognizer double: `en_US` is the Mac's language and is installed. */
function fakeApple(available = true) {
	const calls: string[] = [];
	const states = new Map<string, AppleSpeechStatus>();
	const status = (requested?: string): AppleSpeechStatus => {
		if (!available) return { available: false };
		const locale = LOCALES.find(item => item.id === requested)?.id ?? "en_US";
		return states.get(locale) ?? { available: true, state: LOCALES.find(item => item.id === locale)!.installed ? "ready" : "missing", locale, label: LOCALES.find(item => item.id === locale)!.label, locales: LOCALES };
	};
	const apple: AppleSpeech = {
		status: async (requested) => { calls.push(`status ${requested ?? ""}`.trim()); return status(requested); },
		supports: async (locale) => available && LOCALES.some(item => item.id === locale),
		install: (locale) => { calls.push(`install ${locale}`); states.set(locale, { ...status(locale), state: "downloading", fraction: 0 } as AppleSpeechStatus); },
		cancel: (locale) => { calls.push(`cancel ${locale}`); states.delete(locale); },
		transcribe: async (locale, pcm, signal) => { calls.push(`transcribe ${locale} ${pcm.byteLength} ${signal?.aborted}`); return "Hallo"; },
	};
	return { apple, calls };
}
const deps = (apple: AppleSpeech, locale?: string): AppleSttDeps => ({ apple, locale: () => locale });

beforeEach(() => writeSettings({ version: 1 }));

test("status reports unavailable, or the saved language (else the Mac's) with its model", async () => {
	assert.deepEqual(await (await appleSttStatusResponse(deps(fakeApple(false).apple))).json(), { available: false });
	const { apple } = fakeApple();
	assert.equal((await (await appleSttStatusResponse(deps(apple))).json() as { locale: string }).locale, "en_US");
	const german = await appleSttStatusResponse(deps(apple, "de_DE"));
	assert.equal(german.headers.get("cache-control"), "no-store");
	assert.deepEqual(await german.json(), { available: true, state: "missing", locale: "de_DE", label: "German (Germany)", locales: LOCALES });
});

test("install asks macOS only for a missing model; cancel only stops a download", async () => {
	const { apple, calls } = fakeApple();
	await appleSttInstallResponse(deps(apple));
	assert.equal(calls.filter(call => call.startsWith("install")).length, 0, "an installed language is not fetched again");
	assert.equal((await (await appleSttInstallResponse(deps(apple, "de_DE"))).json() as { state: string }).state, "downloading");
	await appleSttInstallResponse(deps(apple, "de_DE"));
	assert.deepEqual(calls.filter(call => call.startsWith("install")), ["install de_DE"]);
	await appleSttCancelResponse(deps(apple));
	assert.deepEqual(calls.filter(call => call.startsWith("cancel")), []);
	assert.equal((await (await appleSttCancelResponse(deps(apple, "de_DE"))).json() as { state: string }).state, "missing");
	assert.equal((await appleSttInstallResponse(deps(fakeApple(false).apple))).status, 409);
});

test("transcription uses the recording's language and refuses an unavailable engine or missing model", async () => {
	const { apple, calls } = fakeApple();
	const signal = new AbortController().signal;
	assert.equal(await transcribeApple(new Uint8Array(4), "", signal, deps(apple)), "Hallo");
	assert.equal(calls.at(-1), "transcribe en_US 4 false");
	await assert.rejects(transcribeApple(new Uint8Array(4), "de_DE", signal, deps(apple)), /German \(Germany\) speech model is not downloaded/);
	await assert.rejects(transcribeApple(new Uint8Array(4), "", signal, deps(fakeApple(false).apple)), /isn't available/);
	assert.equal(calls.filter(call => call.startsWith("transcribe")).length, 1);
});

test("the dictation settings write accepts only a newly chosen language this Mac supports", async () => {
	const slot = Symbol.for("learnharness.appleStt");
	const store = globalThis as unknown as Record<symbol, AppleSttDeps | undefined>;
	const previous = store[slot];
	store[slot] = deps(fakeApple().apple);
	const put = (body: object) => putSettings(new Request("http://localhost/api/settings/dictation", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ section: "dictation" }) });
	try {
		assert.equal((await put({ engine: "apple", appleLocale: "de_DE" })).status, 200);
		assert.equal(readSettings()?.dictation?.appleLocale, "de_DE");
		const refused = await put({ engine: "apple", appleLocale: "fr_FR" });
		assert.equal(refused.status, 400);
		assert.match((await refused.json() as { error: string }).error, /doesn't support that language/);
		assert.equal((await put({ engine: "apple", appleLocale: "fr FR" })).status, 400, "malformed id");
		assert.equal((await put({ engine: "apple", appleLocale: "" })).status, 200, "empty means the Mac's language");
		// A language saved earlier, say before macOS dropped it, never traps other edits.
		writeSettings({ version: 1, dictation: { engine: "apple", appleLocale: "fr_FR" } });
		assert.equal((await put({ engine: "deepgram", appleLocale: "fr_FR" })).status, 200);
	} finally {
		store[slot] = previous;
	}
});
