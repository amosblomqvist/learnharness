import assert from "node:assert/strict";
import test from "node:test";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import { createPluginSessionActionContext } from "../src/core/plugin-view-context.ts";
import type { PluginFrontendContext, PluginInfo, PluginActionContext, PluginSurfaceTarget } from "../src/core/index.ts";

const tick = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
const deferred = () => {
	let resolve!: () => void;
	const promise = new Promise<void>(yes => { resolve = yes; });
	return { promise, resolve };
};
function plugin(id: string, enabled = true, revision = "one"): PluginInfo {
	return { id, origin: "community", status: enabled ? "active" : "disabled", enabled, revision,
		manifest: { apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.3.7", main: "main.js" } };
}
function managerFor(modules: Record<string, (ctx: PluginFrontendContext) => void | Promise<void>>) {
	return new PluginFrontendManager({
		fetch: async () => { throw new Error("No fetch is expected for a plugin slash command"); },
		importModule: async url => {
			const [, id] = /\/api\/plugins\/([^/]+)\//.exec(url)!;
			return { activate: modules[id!]! };
		},
		pathname: () => "/chat/session-one",
		navigate: () => assert.fail("Slash aliases do not navigate on their own"),
	});
}
const surfaceTarget = {} as PluginSurfaceTarget;
function sessionContext(read: () => string, kind: "teaching" | "practice" = "teaching") {
	const sessionKindId = kind === "teaching" ? "teach" : "practice";
	return createPluginSessionActionContext({ placement: "slash-command", surface: "session", sessionId: "session-one", kind, sessionKindId, surfaceTarget }, () => ({
		sessionId: "session-one", kind, sessionKindId, title: "Current lesson", messages: [], transcript: [], status: "ready",
		reconciliation: "ready", busy: false, compacting: false, phase: kind === "teaching" ? "teach" : "practice",
		contextTokens: null, queuedSteers: [], composer: { text: read() },
		input: { type: "text", sessionId: "session-one", sessionKind: kind, sessionKindId, surfaceTarget, channels: ["content"] },
	}));
}

test("only the owner's registered action can be aliased; built-ins, invalid names and local duplicates are refused", async () => {
	let firstContext!: PluginFrontendContext;
	const manager = managerFor({
		first(ctx) {
			firstContext = ctx;
			ctx.registerAction({ id: "preview", name: "Open preview", run() {} });
		},
		second(ctx) {
			assert.throws(() => ctx.registerSlashCommand({ name: "foreign", actionId: "preview", sessions: ["teaching"] }), /already registered by this plugin/);
		},
	});
	try {
		manager.reconcile([plugin("first"), plugin("second")]); await tick();
		for (const name of ["plan", "side", "next", "compact"]) {
			assert.throws(() => firstContext.registerSlashCommand({ name, actionId: "preview", sessions: ["teaching"] }), /reserved/);
		}
		for (const name of ["", "/preview", "CheatSheet", "note1", "two words", "<script>", "a".repeat(33)]) {
			assert.throws(() => firstContext.registerSlashCommand({ name, actionId: "preview", sessions: ["teaching"] }), /lowercase name/);
		}
		assert.throws(() => firstContext.registerSlashCommand({ name: "preview", actionId: "preview", sessions: [] }), /explicit/);
		const sessions: ("teaching" | "practice")[] = ["teaching"];
		const remove = firstContext.registerSlashCommand({ name: "preview", actionId: "preview", sessions });
		sessions.push("practice");
		assert.throws(() => firstContext.registerSlashCommand({ name: "preview", actionId: "preview", sessions }), /Duplicate/);
		assert.deepEqual(manager.slashCommandsFor("teaching").map(item => item.name), ["preview"]);
		assert.deepEqual(manager.slashCommandsFor("practice"), []);
		remove();
		assert.deepEqual(manager.slashCommandsFor("teaching"), []);
	} finally { manager.dispose(); }
});

test("incomplete or disabled generations cannot dispatch; overlapping claims are hidden only where they conflict", async () => {
	const activation = deferred();
	let runs = 0;
	const alias = (ctx: PluginFrontendContext, sessions: ("teaching" | "practice")[]) => {
		ctx.registerAction({ id: "preview", name: "Open preview", run() { runs++; } });
		ctx.registerSlashCommand({ name: "preview", actionId: "preview", sessions });
	};
	const manager = managerFor({
		first(ctx) { alias(ctx, ["teaching", "practice"]); },
		async second(ctx) { alias(ctx, ["teaching"]); await activation.promise; },
	});
	let consumed = 0;
	const consume = () => { consumed++; return true; };
	try {
		manager.reconcile([plugin("first")]); await tick();
		const a = manager.slashCommandsFor("teaching")[0]!;
		assert.deepEqual(manager.slashCommandsFor("free"), []);
		assert.equal(manager.tryRunSlashCommand(a, () => ({ ...sessionContext(() => "/preview"), sessionKindId: "other:session" }), consume), false,
			"a third-party session with a teaching shape does not inherit built-in teaching aliases");
		assert.equal(consumed, 0);
		manager.reconcile([plugin("second"), plugin("first")]); await tick();
		assert.deepEqual(manager.slashCommandsFor("teaching"), [a], "loading generation is not published");
		activation.resolve(); await tick();
		assert.deepEqual(manager.slashCommandsFor("teaching"), []);
		assert.deepEqual(manager.slashCommandsFor("practice"), [a]);
		assert.equal(manager.tryRunSlashCommand(a, () => sessionContext(() => "/preview"), consume), false);
		assert.equal(consumed, 0);
		const oldPractice = manager.slashCommandsFor("practice")[0]!;
		manager.reconcile([plugin("first", false), plugin("second")]); await tick();
		assert.equal(manager.tryRunSlashCommand(oldPractice, () => sessionContext(() => "/preview", "practice"), consume), false);
		assert.deepEqual(manager.slashCommandsFor("practice"), []);
		const unique = manager.slashCommandsFor("teaching")[0]!;
		assert.equal(unique.pluginId, "second");
		assert.equal(manager.tryRunSlashCommand(unique, () => sessionContext(() => "/preview"), consume), true);
		assert.equal(runs, 1); assert.equal(consumed, 1);
	} finally { activation.resolve(); manager.dispose(); }
});

test("slash invocation checks the fresh actual view before consuming; snapshot and busy ownership are shared with the existing action", async () => {
	const run = deferred();
	let captured: PluginActionContext | undefined;
	let ended: PluginActionContext | undefined;
	let draft = "/preview";
	let disabled = false, consumed = 0;
	const manager = managerFor({ example(ctx) {
		ctx.registerAction({ id: "preview", name: "Open preview",
			disabled(context) {
				assert.equal(context.placement, "slash-command");
				return disabled;
			},
			async run(context) {
				captured = context;
				await run.promise;
				ended = context;
			},
		});
		ctx.registerSlashCommand({ name: "preview", actionId: "preview", sessions: ["teaching"] });
	} });
	const read = () => sessionContext(() => draft);
	const consume = () => { consumed++; draft = ""; return true; };
	try {
		manager.reconcile([plugin("example")]); await tick();
		const command = manager.slashCommandsFor("teaching")[0]!;
		disabled = true;
		assert.equal(manager.tryRunSlashCommand(command, read, consume), false);
		assert.equal(manager.tryRunSlashCommand(command, () => undefined, consume), false, "expired view");
		disabled = false;
		assert.equal(manager.tryRunSlashCommand(command, read, () => false), false, "editor changed before admission");
		assert.equal(consumed, 0);
		assert.equal(captured, undefined);
		assert.equal(manager.tryRunSlashCommand(command, read, consume), true);
		assert.equal(consumed, 1);
		assert.equal(manager.tryRunSlashCommand(command, read, consume), false);
		assert.equal(manager.tryRunAction("example", command.action, read), false, "same action cannot be run twice through another host surface");
		assert.equal(consumed, 1);
		const observed = captured as PluginActionContext | undefined;
		assert.equal(observed?.placement, "slash-command");
		assert.equal(observed?.surface, "session");
		if (observed?.surface !== "session") assert.fail("missing session context");
		assert.equal(observed.surfaceTarget, surfaceTarget);
		assert.equal(observed.view.composer.text, "/preview");
		assert.ok(Object.isFrozen(observed.view.composer));
		draft = "later unsent input";
		run.resolve(); await tick();
		assert.equal(ended, observed, "same detached snapshot remains through await");
	} finally { run.resolve(); manager.dispose(); }
});

test("unregistering the action retires the alias, and stale disposers cannot remove a new registration", async () => {
	let ctx!: PluginFrontendContext;
	const manager = managerFor({ example(context) { ctx = context; } });
	try {
		manager.reconcile([plugin("example")]); await tick();
		const register = () => ctx.registerAction({ id: "preview", name: "Open preview", run() {} });
		const alias = () => ctx.registerSlashCommand({ name: "preview", actionId: "preview", sessions: ["teaching"] });
		const removeAction = register();
		const disposeOld = alias();
		const old = manager.slashCommandsFor("teaching")[0]!;
		removeAction();
		assert.deepEqual(manager.slashCommandsFor("teaching"), []);
		register(); alias(); disposeOld();
		assert.notEqual(manager.slashCommandsFor("teaching")[0], old);
		assert.equal(manager.tryRunSlashCommand(old, () => sessionContext(() => "/preview"), () => assert.fail("stale alias consumed text")), false);
	} finally { manager.dispose(); }
});
