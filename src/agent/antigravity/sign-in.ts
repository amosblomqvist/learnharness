/**
 * In-app Google sign-in for Antigravity, the way T3 Code does it: run
 * `agy acp --login` on the LearnHarness-owned profile, show the Google link
 * agy prints, and pass the code the learner pastes to agy's stdin. agy itself
 * exchanges the code and stores the token; LearnHarness never sees the token.
 *
 * Link and code checks are adapted from T3 Code's Antigravity provider
 * (apps/server/src/provider/antigravityAuthSupport.ts, MIT License,
 * Copyright (c) 2026 T3 Tools Inc.; https://github.com/pingdotgg/t3code).
 */
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import type { AntigravitySignInPhase, AntigravitySignInState } from "../../core/contracts/antigravity.ts";
import { ACP_AUTH_LINK_PREFIX, ANTIGRAVITY_BROWSER_MARKER } from "./constants.ts";
import { getAntigravityBinary } from "./binary.ts";
import { killProcessTree } from "./process-tree.ts";
import { antigravityLaunch, antigravityProfileDirectory, antigravitySignedIn, prepareAntigravityProfile } from "./profile.ts";
import { discoveredModelCount, forgetDiscoveredModels } from "./session-models.ts";

/** Where `agy acp --login` sends Google; the page shows a code to paste back. */
const CODE_REDIRECT_URI = "https://antigravity.google/oauth-callback";
const MAX_URL_LENGTH = 16_384;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

export type SignInPhase = AntigravitySignInPhase;
export type SignInStatus = AntigravitySignInState;

type PendingLink = { url: string; state: string };

/** A Google authorization link that answers to Antigravity's code page, or undefined. */
export function parseSignInLink(candidate: string): PendingLink | undefined {
	if (candidate.length > MAX_URL_LENGTH || /\s/.test(candidate)) return undefined;
	const url = URL.parse(candidate);
	if (!url) return undefined;
	const params = url.searchParams;
	const state = params.get("state");
	const ok = url.origin === "https://accounts.google.com"
		&& url.pathname === "/o/oauth2/auth"
		&& url.username === "" && url.password === "" && url.hash === ""
		&& params.getAll("state").length === 1 && params.getAll("redirect_uri").length === 1
		&& params.getAll("response_type").length === 1 && params.get("response_type") === "code"
		&& state !== null && state.length > 0 && state.length <= 512 && !/\s/.test(state)
		&& params.get("redirect_uri") === CODE_REDIRECT_URI;
	return ok ? { url: candidate, state: state! } : undefined;
}

/** What may be written to agy: the bare code, or the callback URL of this sign-in. */
export function signInResponse(pending: PendingLink, response: string): string | undefined {
	const value = response.trim();
	if (/^[\w./~-]{1,2048}$/.test(value)) return value;
	if (value.length > MAX_URL_LENGTH || /\s/.test(value)) return undefined;
	const url = URL.parse(value);
	if (!url || `${url.origin}${url.pathname}` !== CODE_REDIRECT_URI || url.username !== "" || url.password !== ""
		|| url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== pending.state
		|| url.searchParams.getAll("code").length !== 1 || !url.searchParams.get("code")) return undefined;
	return value;
}

export type SpawnAgy = (args: string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams;

export interface SignInDependencies {
	profileDirectory?: string;
	/** Read at each start, so a key or env change lands without a restart. */
	baseEnv: () => Record<string, string | undefined>;
	findBinary?: () => string | null;
	spawnAgy?: SpawnAgy;
	/** Ends running agy sessions so none keeps using the profile after sign-out. */
	closeLiveSessions?: () => Promise<void>;
	/** Reads the account's models after sign-in (see session-models.ts). Absent: the built-in list stays. */
	discoverModels?: () => Promise<unknown>;
}

export function createAntigravitySignIn(deps: SignInDependencies) {
	const profileDirectory = deps.profileDirectory ?? antigravityProfileDirectory();
	const findBinary = deps.findBinary ?? getAntigravityBinary;
	let phase: SignInPhase = "idle";
	let pending: PendingLink | undefined;
	// One-use: a new id is issued each time the page is opened, so it can be opened again.
	let browserId: string | undefined;
	let error: string | undefined;
	let child: ChildProcessWithoutNullStreams | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Bumped by every finish, so a model read that outlives its sign-in reports nothing.
	let attempt = 0;

	const status = (): SignInStatus => ({
		phase,
		...(phase === "waiting-for-code" && pending && browserId ? { browserAction: `/api/antigravity/browser?id=${browserId}` } : {}),
		...(error ? { error } : {}),
		signedIn: antigravitySignedIn(profileDirectory),
		accountModelCount: discoveredModelCount(profileDirectory),
	});

	const finish = (failure?: string) => {
		attempt++;
		if (timer) clearTimeout(timer);
		timer = undefined;
		if (child) killProcessTree(child);
		child = undefined;
		pending = undefined;
		browserId = undefined;
		phase = "idle";
		error = failure;
	};

	/** Read the account's models before reporting the sign-in done; the built-in list stays if that fails. */
	const readModels = () => {
		const discover = deps.discoverModels;
		if (!discover) { finish(); return; }
		const current = attempt;
		child = undefined;
		phase = "finishing";
		discover().then(
			() => { if (attempt === current) finish(); },
			() => { if (attempt === current) finish(MODELS_UNREAD); },
		);
	};

	const offerLink = (line: string) => {
		if (phase !== "starting" || pending) return;
		const candidate = line.startsWith(ACP_AUTH_LINK_PREFIX)
			? line.slice(ACP_AUTH_LINK_PREFIX.length)
			: line.startsWith(ANTIGRAVITY_BROWSER_MARKER)
				? safeJsonString(line.slice(ANTIGRAVITY_BROWSER_MARKER.length))
				: line.startsWith("https://accounts.google.com/") ? line : undefined;
		if (candidate === undefined) return;
		const link = parseSignInLink(candidate);
		if (!link) {
			finish("Antigravity returned a sign-in link that does not go to Google's Antigravity sign-in. Start sign-in again.");
			return;
		}
		pending = link;
		browserId = randomUUID();
		phase = "waiting-for-code";
	};

	return {
		status,
		/** The Google page for this sign-in, once per issued id. */
		takeBrowserLink(id: string): string | undefined {
			if (phase !== "waiting-for-code" || !pending || !browserId || id !== browserId) return undefined;
			browserId = randomUUID();
			return pending.url;
		},
		start(): SignInStatus {
			if (phase !== "idle") return status();
			const binary = findBinary();
			if (!binary) {
				error = "Antigravity's agy CLI was not found. Install it, then try again.";
				return status();
			}
			prepareAntigravityProfile(profileDirectory);
			const launch = antigravityLaunch({ profileDirectory, baseEnv: deps.baseEnv() });
			// Without a display agy prints the link instead of opening a browser on this machine.
			const { DISPLAY: _display, WAYLAND_DISPLAY: _wayland, ...env } = launch.env;
			const cwd = mkdtempSync(path.join(tmpdir(), "lh-agy-login-"));
			// Windows may still hold the directory for a moment after agy exits (EBUSY): retry, never throw.
			const removeCwd = () => { void rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); };
			const spawnAgy = deps.spawnAgy ?? ((args, options) => spawn(binary, args, options));
			error = undefined;
			phase = "starting";
			let started: ChildProcessWithoutNullStreams;
			try {
				started = spawnAgy([...launch.args, "--login"], { cwd, env, windowsHide: true });
			} catch {
				removeCwd();
				finish("Antigravity sign-in could not start.");
				return status();
			}
			child = started;
			const onLine = (line: string) => offerLink(line.trim());
			createInterface({ input: started.stdout, crlfDelay: Infinity }).on("line", onLine);
			createInterface({ input: started.stderr, crlfDelay: Infinity }).on("line", onLine);
			// A code written after agy exits fails with EPIPE; the exit handler reports that sign-in.
			started.stdin.on("error", () => {});
			started.on("error", () => { if (child === started) finish("Antigravity sign-in could not start."); });
			started.on("exit", (code) => {
				removeCwd();
				if (child !== started) return;
				if (code === 0 && antigravitySignedIn(profileDirectory)) readModels();
				else finish(phase === "starting"
					? "Antigravity stopped before showing a Google sign-in link. Check that agy is up to date, then try again."
					: "Antigravity could not finish Google sign-in. Start sign-in again.");
			});
			timer = setTimeout(() => { if (child === started) finish("Sign-in timed out. Start sign-in again."); }, SIGN_IN_TIMEOUT_MS);
			timer.unref?.();
			return status();
		},
		submit(response: string): SignInStatus {
			if (phase !== "waiting-for-code" || !pending || !child) return status();
			const value = signInResponse(pending, response);
			if (value === undefined) {
				error = "Paste the code shown on Google's Antigravity page.";
				return status();
			}
			error = undefined;
			phase = "finishing";
			child.stdin.write(`${value}\n`);
			return status();
		},
		cancel(): SignInStatus {
			if (phase !== "idle") finish();
			return status();
		},
		/** Remove the LearnHarness-owned profile. This does not revoke access at Google. */
		async signOut(): Promise<SignInStatus> {
			if (phase !== "idle") finish();
			await deps.closeLiveSessions?.();
			await rm(profileDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
			forgetDiscoveredModels(profileDirectory);
			error = undefined;
			return status();
		},
	};
}

const MODELS_UNREAD = "Signed in, but Antigravity's model list could not be read, so the built-in list is shown. It updates after your first Antigravity session.";

function safeJsonString(text: string): string | undefined {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "string" ? value : undefined;
	} catch {
		return undefined;
	}
}
