import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { Dispatcher } from "undici";

const require = createRequire(import.meta.url);
const { Agent, getGlobalDispatcher, setGlobalDispatcher } = require("undici");

// The module raises the timeout at import, so inspect that effect before any
// test replaces the dispatcher.
const { CONNECT_TIMEOUT_MS, raiseConnectTimeout } = await import("../src/server/connect-timeout.mjs");

/** undici keeps constructor options on a private symbol; this reads the timeout from them. */
const connectTimeout = (dispatcher: Dispatcher) => Object.getOwnPropertySymbols(dispatcher)
	.map((key) => (dispatcher as unknown as Record<symbol, { connect?: { timeout?: number } } | undefined>)[key]?.connect?.timeout)
	.find((timeout) => typeof timeout === "number");

test("the process-wide dispatcher gets a connect timeout past Node's 10s default", () => {
	assert.ok(CONNECT_TIMEOUT_MS > 10_000, "must exceed undici's default 10s connect timeout");
	assert.equal(connectTimeout(getGlobalDispatcher()), CONNECT_TIMEOUT_MS);
});

test("an existing larger connect timeout is left alone", () => {
	const original = getGlobalDispatcher();
	try {
		setGlobalDispatcher(new Agent({ connect: { timeout: CONNECT_TIMEOUT_MS * 2 } }));
		const raised = raiseConnectTimeout();
		assert.equal(raised, false);
		assert.equal(connectTimeout(getGlobalDispatcher()), CONNECT_TIMEOUT_MS * 2);
	} finally {
		setGlobalDispatcher(original);
	}
});

test("a smaller connect timeout is raised to the module's value", () => {
	const original = getGlobalDispatcher();
	try {
		setGlobalDispatcher(new Agent({ connect: { timeout: 5_000 } }));
		assert.equal(raiseConnectTimeout(), true);
		assert.equal(connectTimeout(getGlobalDispatcher()), CONNECT_TIMEOUT_MS);
	} finally {
		setGlobalDispatcher(original);
	}
});
