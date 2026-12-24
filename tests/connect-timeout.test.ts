import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { Dispatcher } from "undici";

const require = createRequire(import.meta.url);
const { Agent, ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } = require("undici");

const {
	CONNECT_TIMEOUT_ENV,
	DEFAULT_CONNECT_TIMEOUT_MS,
	connectTimeoutMs,
	raiseConnectTimeout,
} = await import("../src/server/connect-timeout.ts");

const nameOf = (dispatcher: object): string =>
	Object.getPrototypeOf(dispatcher)?.constructor?.name ?? "";

/**
 * Replace the global dispatcher for one test and always restore it.
 *
 * The assertions here compare dispatcher *identity* and class, not the private
 * timeout field: whether a dispatcher survived is the fact these tests exist to
 * protect, and reading it through the same private-symbol walk the module uses
 * would only prove the module agrees with itself.
 */
function withGlobalDispatcher(dispatcher: Dispatcher, run: () => void): void {
	const original = getGlobalDispatcher();
	try {
		setGlobalDispatcher(dispatcher as unknown as object);
		run();
	} finally {
		setGlobalDispatcher(original);
	}
}

test("the environment selects the timeout, and an unusable value falls back", () => {
	assert.equal(connectTimeoutMs({}), DEFAULT_CONNECT_TIMEOUT_MS);
	assert.equal(connectTimeoutMs({ [CONNECT_TIMEOUT_ENV]: "" }), DEFAULT_CONNECT_TIMEOUT_MS);
	assert.equal(connectTimeoutMs({ [CONNECT_TIMEOUT_ENV]: "   " }), DEFAULT_CONNECT_TIMEOUT_MS);
	assert.equal(connectTimeoutMs({ [CONNECT_TIMEOUT_ENV]: "nope" }), DEFAULT_CONNECT_TIMEOUT_MS);
	assert.equal(connectTimeoutMs({ [CONNECT_TIMEOUT_ENV]: "0" }), DEFAULT_CONNECT_TIMEOUT_MS);
	assert.equal(connectTimeoutMs({ [CONNECT_TIMEOUT_ENV]: "-5" }), DEFAULT_CONNECT_TIMEOUT_MS);
	assert.equal(connectTimeoutMs({ [CONNECT_TIMEOUT_ENV]: "45000" }), 45_000);
});

test("the default timeout is past the 10s default it replaces", () => {
	assert.ok(
		DEFAULT_CONNECT_TIMEOUT_MS > 10_000,
		"must exceed undici's 10s connect timeout, which DNS alone can exhaust",
	);
});

test("a proxy dispatcher is left installed, so proxy routing survives", () => {
	// The regression that matters: replacing a ProxyAgent with a plain Agent
	// silently drops the only route to the network. Identity is the oracle.
	const proxy = new ProxyAgent({ uri: "http://127.0.0.1:9" }) as unknown as Dispatcher;
	withGlobalDispatcher(proxy, () => {
		assert.equal(raiseConnectTimeout(60_000), false);
		assert.equal(getGlobalDispatcher(), proxy);
		assert.equal(nameOf(getGlobalDispatcher()), "ProxyAgent");
	});
});

test("an Agent configured with a larger timeout is kept", () => {
	const larger = new Agent({ connect: { timeout: 120_000 } }) as unknown as Dispatcher;
	withGlobalDispatcher(larger, () => {
		assert.equal(raiseConnectTimeout(60_000), false);
		assert.equal(getGlobalDispatcher(), larger);
	});
});

test("a plain Agent is replaced, and replacing twice changes nothing further", () => {
	withGlobalDispatcher(new Agent() as unknown as Dispatcher, () => {
		assert.equal(raiseConnectTimeout(60_000), true);
		const raised = getGlobalDispatcher();
		assert.equal(nameOf(raised), "Agent");
		assert.notEqual(nameOf(raised), "ProxyAgent");

		assert.equal(raiseConnectTimeout(60_000), false, "the raised dispatcher is already sufficient");
		assert.equal(getGlobalDispatcher(), raised);
	});
});

test("a smaller timeout already configured on an Agent is raised", () => {
	withGlobalDispatcher(new Agent({ connect: { timeout: 5_000 } }) as unknown as Dispatcher, () => {
		assert.equal(raiseConnectTimeout(60_000), true);
		assert.equal(nameOf(getGlobalDispatcher()), "Agent");
	});
});
