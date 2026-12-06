import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createAntigravitySignIn, type SignInDependencies, type SignInStatus } from "../src/agent/antigravity/sign-in.ts";

const FAKE_AGY = path.resolve("tests/fixtures/fake-agy-login.mjs");

function signInFixture(env: Record<string, string> = {}, extra: Partial<SignInDependencies> = {}) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-agy-sign-in-"));
	const profileDirectory = path.join(root, "antigravity-profile");
	const launched: string[][] = [];
	const signIn = createAntigravitySignIn({
		profileDirectory,
		baseEnv: () => ({ ...process.env, ...env }),
		findBinary: () => "agy",
		// Run the fake under Node with the same arguments the app would pass to agy.
		spawnAgy: (args, options) => { launched.push(args); return spawn(process.execPath, [FAKE_AGY, ...args], options); },
		...extra,
	});
	return { signIn, profileDirectory, launched, dispose: () => { signIn.cancel(); rmSync(root, { recursive: true, force: true }); } };
}

async function until(read: () => SignInStatus, done: (status: SignInStatus) => boolean): Promise<SignInStatus> {
	for (let i = 0; i < 200; i++) {
		const status = read();
		if (done(status)) return status;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`sign-in never settled: ${JSON.stringify(read())}`);
}

test("sign-in shows Google's link, passes the pasted code to agy, and ends signed in", async (t) => {
	const f = signInFixture();
	t.after(f.dispose);
	assert.equal(f.signIn.status().signedIn, false);
	f.signIn.start();
	const waiting = await until(f.signIn.status, (s) => s.phase === "waiting-for-code");
	assert.ok(f.launched[0]!.includes("--login"));
	assert.ok(f.launched[0]!.includes(f.profileDirectory));
	f.signIn.submit("good-code");
	const done = await until(f.signIn.status, (s) => s.phase === "idle");
	assert.deepEqual({ signedIn: done.signedIn, error: done.error }, { signedIn: true, error: undefined });
	assert.equal(waiting.phase, "waiting-for-code");
});

test("the Google link stays on the server: status carries a one-use same-origin action instead", async (t) => {
	const f = signInFixture();
	t.after(f.dispose);
	f.signIn.start();
	const waiting = await until(f.signIn.status, (s) => s.phase === "waiting-for-code");
	assert.equal(JSON.stringify(waiting).includes("accounts.google.com"), false);
	const action = waiting.browserAction!;
	assert.match(action, /^\/api\/antigravity\/browser\?id=[0-9a-f-]{36}$/);
	const id = new URL(action, "http://x").searchParams.get("id")!;
	assert.match(f.signIn.takeBrowserLink(id)!, /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);
	assert.equal(f.signIn.takeBrowserLink(id), undefined);
	// A fresh action lets the learner open the page again.
	const next = f.signIn.status().browserAction!;
	assert.notEqual(next, action);
	assert.ok(f.signIn.takeBrowserLink(new URL(next, "http://x").searchParams.get("id")!));
	const pending = f.signIn.status().browserAction!;
	f.signIn.cancel();
	assert.equal(f.signIn.status().browserAction, undefined);
	assert.equal(f.signIn.takeBrowserLink(new URL(pending, "http://x").searchParams.get("id")!), undefined);
});

test("a pasted value that is not a code or this sign-in's callback never reaches agy", async (t) => {
	const f = signInFixture();
	t.after(f.dispose);
	f.signIn.start();
	await until(f.signIn.status, (s) => s.phase === "waiting-for-code");
	const refused = f.signIn.submit("good-code\nsecond line");
	assert.equal(refused.phase, "waiting-for-code");
	assert.match(refused.error!, /code/i);
	f.signIn.submit("https://antigravity.google/oauth-callback?state=abc123&code=good-code");
	// The fake accepts only the bare code, so a valid callback URL is passed through and then fails there.
	const done = await until(f.signIn.status, (s) => s.phase === "idle");
	assert.equal(done.signedIn, false);
	assert.ok(done.error);
});

test("a link that does not go to Google's Antigravity sign-in is refused", async (t) => {
	const f = signInFixture({ FAKE_AGY_URL: "https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fevil.example%2F&response_type=code&state=s" });
	t.after(f.dispose);
	f.signIn.start();
	const failed = await until(f.signIn.status, (s) => s.phase === "idle" && !!s.error);
	assert.equal(failed.browserAction, undefined);
	assert.equal(failed.signedIn, false);
});

test("after Google sign-in, the account's models are read before sign-in reports done", async (t) => {
	let release!: () => void;
	let reads = 0;
	const f = signInFixture({}, { discoverModels: () => { reads++; return new Promise<void>((resolve) => { release = resolve; }); } });
	t.after(f.dispose);
	f.signIn.start();
	await until(f.signIn.status, (s) => s.phase === "waiting-for-code");
	f.signIn.submit("good-code");
	await until(f.signIn.status, () => reads === 1);
	assert.equal(f.signIn.status().phase, "finishing");
	release();
	const done = await until(f.signIn.status, (s) => s.phase === "idle");
	assert.deepEqual({ signedIn: done.signedIn, error: done.error }, { signedIn: true, error: undefined });
});

test("a model list that cannot be read leaves the learner signed in on the built-in list, with a note", async (t) => {
	const f = signInFixture({}, { discoverModels: async () => { throw new Error("agy hung"); } });
	t.after(f.dispose);
	f.signIn.start();
	await until(f.signIn.status, (s) => s.phase === "waiting-for-code");
	f.signIn.submit("good-code");
	const done = await until(f.signIn.status, (s) => s.phase === "idle");
	assert.equal(done.signedIn, true);
	assert.match(done.error!, /built-in/);
});

test("an agy that cannot be launched leaves sign-in idle with an error, and it can be started again", async (t) => {
	const root = mkdtempSync(path.join(tmpdir(), "lh-agy-sign-in-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	let attempts = 0;
	const signIn = createAntigravitySignIn({
		profileDirectory: path.join(root, "antigravity-profile"),
		baseEnv: () => ({ ...process.env }),
		findBinary: () => "agy",
		spawnAgy: () => { attempts++; throw new Error("spawn EACCES"); },
	});
	const first = signIn.start();
	assert.equal(first.phase, "idle");
	assert.match(first.error!, /could not start/i);
	assert.equal(signIn.start().phase, "idle");
	assert.equal(attempts, 2);
});

test("signing out closes live Antigravity sessions before it removes the profile", async (t) => {
	const root = mkdtempSync(path.join(tmpdir(), "lh-agy-sign-in-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const profileDirectory = path.join(root, "antigravity-profile");
	mkdirSync(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
	writeFileSync(path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"), "x");
	const seen: boolean[] = [];
	const signIn = createAntigravitySignIn({
		profileDirectory,
		baseEnv: () => ({ ...process.env }),
		findBinary: () => "agy",
		closeLiveSessions: async () => { seen.push(existsSync(profileDirectory)); },
	});
	const out = await signIn.signOut();
	assert.deepEqual(seen, [true]);
	assert.equal(out.signedIn, false);
	assert.equal(existsSync(profileDirectory), false);
});

test("signing out removes the LearnHarness-owned profile", async (t) => {
	const f = signInFixture();
	t.after(f.dispose);
	f.signIn.start();
	await until(f.signIn.status, (s) => s.phase === "waiting-for-code");
	f.signIn.submit("good-code");
	await until(f.signIn.status, (s) => s.phase === "idle" && s.signedIn);
	const out = await f.signIn.signOut();
	assert.equal(out.signedIn, false);
});
