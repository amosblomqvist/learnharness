import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { awaitAntigravityUsage, beginAntigravityOperation, interruptAntigravityUsage, trackAntigravityChild } from "../src/agent/antigravity/activity.ts";
import { parseAntigravityUsage, type RunUsageCli } from "../src/agent/antigravity/usage.ts";
import { antigravityUsageResponse } from "../src/server/antigravity-usage.ts";

const address = "http://localhost:3000";
const path = `${address}/api/antigravity/usage`;
const baseHeaders = { origin: address, "x-learnharness-antigravity": "1", "sec-fetch-site": "same-origin" };
const post = (init?: RequestInit) => new Request(path, { method: "POST", headers: baseHeaders, ...init });
const envelope = (groups: unknown[]) => ({ status: "SUCCESS", num_turns: 0, email: "private@example.test", command: { name: "usage", data: { groups, accountId: "private-account-id" } } });
const basic = { name: "My provider group", buckets: [{ name: "Current limit", window: "5h", remaining_fraction: 0 }] };
const sentinel = "never expose raw output or private@example.test";
const expected = [{ name: "My provider group", buckets: [{ name: "Current limit", window: "5h", remainingFraction: 0 }] }];

test("usage output exposes only reported display groups, usable counts/fractions and resets", () => {
	const value = envelope([basic,
		{ name: "Unknowns", description: sentinel, buckets: [{ id: sentinel, name: "Week", window: "week", reset_time: "1970-01-01T00:00:00Z" },
			{ name: "Paid pool", remaining_amount: 17, remaining_fraction: -1, reset_time: "2026-12-18T13:02:00.123+01:00" },
			{ name: "private@example.test", window: "Monthly", remaining_amount: 0 }] },
		{ name: "Workspace shared pool", buckets: [] }, { name: "Later pool" }, { name: sentinel, buckets: [] },
	]);
	assert.deepEqual(parseAntigravityUsage(JSON.stringify(value)), [
		...expected,
		{ name: "Unknowns", buckets: [{ name: "Week", window: "week" },
			{ name: "Paid pool", remainingAmount: 17, resetAt: "2026-12-18T12:02:00.123Z" },
			{ name: "Monthly", window: "Monthly", remainingAmount: 0 }] },
		{ name: "Workspace shared pool", buckets: [] }, { name: "Later pool", buckets: [] },
	]);
	for (const bad of [sentinel, "{}", JSON.stringify(envelope([])), JSON.stringify({ ...value, status: "ERROR" }), JSON.stringify({ ...value, num_turns: 1 }), JSON.stringify({ ...value, command: { ...value.command, name: "other" } })])
		assert.equal(parseAntigravityUsage(bad), null);
});

function fixture(t: TestContext) {
	const pending: Array<{
		child: ReturnType<RunUsageCli>;
		done: (output?: unknown, code?: number) => void;
		kills: string[];
	}> = [];
	const launches: Array<{ binary: string; args: string[]; cwd: string }> = [];
	let notify = () => {};
	const run: RunUsageCli = (binary, args, { cwd, env }) => {
		launches.push({ binary, args, cwd });
		assert.equal(env.LH_DESKTOP_API_SECRET, undefined);
		assert.equal(env.LH_DESKTOP_SERVER, undefined);
		assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
		const kills: string[] = [];
		const child = Object.assign(new EventEmitter(), {
			pid: 42, stdout: new PassThrough(), stderr: new PassThrough(),
			kill: (signal: string) => { kills.push(signal); return true; },
		}) as unknown as ReturnType<RunUsageCli>;
		let closed = false;
		const done = (output: unknown = envelope([basic]), code = 0) => {
			if (closed) return;
			closed = true;
			child.stdout.emit("data", Buffer.from(JSON.stringify(output)));
			child.emit("close", code, null);
		};
		pending.push({ child, kills, done });
		notify();
		return child;
	};
	t.after(() => pending.forEach(call => call.done()));
	let enabled = true;
	let installation: { binary: string; revision: string } | null = { binary: "fixture-agy", revision: "first" };
	const deps = { run, enabled: () => enabled, installationForUsage: () => installation };
	return {
		pending, launches, deps,
		setEnabled: (value: boolean) => { enabled = value; }, setBinary: (value: string | null) => { installation = value ? { binary: value, revision: "next" } : null; },
		started: (number: number) => launches.length >= number ? Promise.resolve() : new Promise<void>(resolve => { notify = resolve; }),
	};
}

test("usage route requires an enabled verified installation and a same-origin explicit bodyless POST", async t => {
	const f = fixture(t);
	for (const request of [
		post({ method: "GET" }), post({ headers: {} }), post({ headers: { ...baseHeaders, origin: "https://other.invalid" } }),
		post({ headers: { ...baseHeaders, "sec-fetch-site": "cross-site" } }),
	]) assert.equal((await antigravityUsageResponse(request, f.deps)).status, 403);
	assert.equal((await antigravityUsageResponse(post({ body: "irrelevant" }), f.deps)).status, 400);
	f.setEnabled(false);
	assert.equal((await antigravityUsageResponse(post(), f.deps)).status, 403);
	f.setEnabled(true);
	f.setBinary(null);
	assert.deepEqual(await (await antigravityUsageResponse(post(), f.deps)).json(), { state: "unavailable" });
	f.setBinary("fixture-agy");
	const pending = antigravityUsageResponse(post(), f.deps);
	f.setEnabled(false);
	assert.equal((await (await pending).json()).state, "unavailable");
	assert.equal(f.launches.length, 0);
});

test("a streamed POST must end without bytes before it can start a check", async t => {
	const f = fixture(t);
	for (const framing of [{}, { "content-length": "0" }, { "transfer-encoding": "chunked" }] as Record<string, string>[]) {
		const headers = { ...baseHeaders, ...framing };
		assert.equal((await antigravityUsageResponse(post({ headers, body: " " }), f.deps)).status, 400);
		const request = post({ headers, body: "" });
		assert.ok(request.body);
		const index = f.launches.length;
		const response = antigravityUsageResponse(request, f.deps);
		await Promise.race([f.started(index + 1), response]);
		assert.equal(f.launches.length, index + 1);
		f.pending[index]!.done();
		assert.equal((await (await response).json()).state, "available");
	}
	assert.equal(f.launches.length, 3);
});

test("a stalled POST times out without reserving the CLI or waiting for cancellation", async t => {
	const f = fixture(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let cancelled = false;
	const body = new ReadableStream({ cancel() { cancelled = true; return new Promise<void>(() => {}); } });
	const check = antigravityUsageResponse(post({ body, duplex: "half" } as RequestInit), f.deps);
	t.mock.timers.tick(999);
	assert.equal(cancelled, false);
	t.mock.timers.tick(1);
	assert.equal(cancelled, true);
	assert.equal((await check).status, 400);
	assert.equal(f.launches.length, 0);
});

test("one command per manual click; competing clicks and operations never start another reader", async t => {
	const f = fixture(t);
	const operation = beginAntigravityOperation();
	assert.equal((await antigravityUsageResponse(post(), f.deps)).status, 409);
	operation.release();
	assert.equal(f.launches.length, 0);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const first = antigravityUsageResponse(post(), f.deps);
	// Reservation is established before even asynchronous scratch setup.
	assert.deepEqual(await (await antigravityUsageResponse(post(), f.deps)).json(), { state: "busy" });
	await f.started(1);
	assert.deepEqual(f.launches[0]?.args, ["usage", "--json"]);
	assert.equal(f.launches[0]?.binary, "fixture-agy");
	assert.match(f.launches[0]?.cwd ?? "", /lh-agy-usage-\w+$/);
	t.mock.timers.tick(12_000); // A slow success beyond the old eight-second deadline.
	assert.deepEqual(f.pending[0]!.kills, []);
	assert.equal((await antigravityUsageResponse(post(), f.deps)).status, 409);
	const later = beginAntigravityOperation();
	assert.ok(later.wait);
	let ready = false;
	const wait = awaitAntigravityUsage(later.wait).then(() => { ready = true; });
	await setImmediate();
	assert.equal(ready, false);
	f.pending[0]!.done();
	const response = await first;
	assert.equal(response.headers.get("cache-control"), "no-store");
	const decoded = await response.json();
	assert.deepEqual(decoded.groups, expected);
	assert.ok(Number.isFinite(Date.parse(decoded.checkedAt)));
	assert.doesNotMatch(JSON.stringify(decoded), /private@example|private-account/);
	await wait;
	assert.equal(ready, true);
	assert.equal((await antigravityUsageResponse(post(), f.deps)).status, 409, "native work owns the slot once the child is gone");
	later.release();
	const second = antigravityUsageResponse(post(), f.deps);
	await f.started(2);
	f.pending[1]!.done({}, 2);
	const failure = await (await second).json();
	assert.deepEqual(Object.keys(failure).sort(), ["checkedAt", "state"]);
	assert.equal(failure.state, "unavailable");
	assert.equal(f.launches.length, 2);
});

test("the default quota timeout is finite and distinguishable from generic failure", async t => {
	const f = fixture(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const check = antigravityUsageResponse(post(), f.deps);
	await f.started(1);
	t.mock.timers.tick(24_999);
	assert.deepEqual(f.pending[0]!.kills, []);
	t.mock.timers.tick(1);
	const decoded = await (await check).json();
	assert.equal(decoded.state, "timeout");
	assert.ok(Number.isFinite(Date.parse(decoded.checkedAt)));
	assert.deepEqual(Object.keys(decoded).sort(), ["checkedAt", "state"]);
	assert.equal(f.launches.length, 1);
	assert.deepEqual(f.pending[0]!.kills, ["SIGKILL"]);
	assert.equal((await antigravityUsageResponse(post(), f.deps)).status, 409);
	f.pending[0]!.done();
});

test("foreground skips unlaunched usage and can cancel a running check only until its child closes", async t => {
	const f = fixture(t);
	const skipped = antigravityUsageResponse(post(), f.deps);
	interruptAntigravityUsage();
	assert.equal((await skipped).status, 409);
	assert.equal(f.launches.length, 0, "preemption before scratch setup never starts the CLI");

	const started = antigravityUsageResponse(post(), f.deps);
	await f.started(1);
	const later = beginAntigravityOperation();
	assert.ok(later.wait);
	try {
		interruptAntigravityUsage(later.wait);
		interruptAntigravityUsage(later.wait);
		let admitted = false;
		const wait = awaitAntigravityUsage(later.wait).then(() => { admitted = true; });
		const preempted = await started;
		assert.equal(preempted.status, 409);
		assert.deepEqual(await preempted.json(), { state: "busy" });
		assert.deepEqual(f.pending[0]!.kills, ["SIGKILL"]);
		assert.equal(f.launches.length, 1);
		await setImmediate();
		assert.equal(admitted, false, "kill alone cannot admit another child");
		assert.equal((await antigravityUsageResponse(post(), f.deps)).status, 409);
		f.pending[0]!.done();
		await wait;
		assert.equal(admitted, true);
	} finally { later.release(); }
});

test("tracked version/catalogue/native process prevents a check through its actual close", async t => {
	const f = fixture(t);
	const child = f.deps.run("fixture-only", ["unused"], { cwd: "fixture", env: { NODE_ENV: "test", AGY_CLI_DISABLE_AUTO_UPDATE: "true" } });
	trackAntigravityChild(child);
	child.emit("exit", 0, null);
	assert.equal((await antigravityUsageResponse(post(), f.deps)).status, 409);
	assert.equal(f.launches.length, 1);
	f.pending[0]!.done();
	const request = antigravityUsageResponse(post(), f.deps);
	await f.started(2);
	f.pending[1]!.done();
	assert.equal((await request).status, 200);
});

test("a quota reply belongs to the admitted installation even when the new revision uses the same path", async t => {
	const f = fixture(t);
	const check = antigravityUsageResponse(post(), f.deps);
	await f.started(1);
	f.setBinary("fixture-agy");
	f.pending[0]!.done();
	assert.deepEqual(await (await check).json(), { state: "unavailable" });
	assert.equal(f.launches.length, 1);
});

for (const mode of ["stdout cap", "stderr cap", "cancel", "disable", "changed binary"] as const) {
	test(`usage ${mode} returns no raw output or stale quota and never retries`, async t => {
		const f = fixture(t);
		const controller = new AbortController();
		const check = antigravityUsageResponse(post({ signal: controller.signal }), f.deps);
		await f.started(1);
		const { child, done, kills } = f.pending[0]!;
		if (mode === "stdout cap" || mode === "stderr cap") child[mode === "stdout cap" ? "stdout" : "stderr"].emit("data", Buffer.alloc(65537));
		if (mode === "cancel") controller.abort();
		if (mode === "disable") { f.setEnabled(false); done(); }
		if (mode === "changed binary") { f.setBinary("other"); done(); }
		const outcome = await (await check).json();
		assert.equal(outcome.state, "unavailable");
		assert(!Object.hasOwn(outcome, "groups"));
		assert.equal(f.launches.length, 1);
		if (mode !== "disable" && mode !== "changed binary") {
			assert.deepEqual(kills, ["SIGKILL"]);
			assert.equal((await antigravityUsageResponse(post(), f.deps)).status, 409, "termination signal alone does not release the reservation");
			done({ secret: sentinel });
		}
	});
}
