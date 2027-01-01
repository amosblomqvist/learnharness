/** Generated session names: usable replies, bounded input, and the rule that
 *  a rename made while the model works wins. The model call is injected. */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/index.ts";
import type { SessionNamerDeps } from "../src/server/session-name.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-name-"));
process.env.LH_DATA_DIR = TMP_DATA;
const { chatStore } = await import("../src/store/chats.ts");
const { nameSession, sessionNaming, SessionNameError } = await import("../src/server/session-name.ts");
const { parseSessionName, sessionNameContext } = await import("../src/core/session-name.ts");
const { newUserMessage } = await import("../src/core/index.ts");
after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const PROMPT = "I want to learn about decorators but I'm not sure where to begin";
const engine = { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } } as PiEngine;
const usage = { input: 200, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 205, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const reply = (id: string, text: string, stopReason = "stop") =>
	({ id, role: "assistant", content: [{ type: "text", text }], stopReason }) as unknown as LhMessage;

function session(): string {
	const chat = chatStore.createChat(PROMPT);
	chatStore.saveMessages(chat.id, [newUserMessage(PROMPT)]);
	return chat.id;
}
const depsOf = (generate: NonNullable<SessionNamerDeps["generate"]>): SessionNamerDeps =>
	({ chatStore, engine: async () => engine, generate, retryDelayMs: 0 });

describe("parseSessionName", () => {
	it("cleans up a single short line and rejects everything else", () => {
		assert.equal(parseSessionName('  "Python decorators."\n'), "Python decorators");
		assert.equal(parseSessionName("Title: **Eigenvalues vs eigenvectors**"), "Eigenvalues vs eigenvectors");
		assert.equal(parseSessionName("Sure! Here is a name:\nPython decorators"), null);
		assert.equal(parseSessionName(" \n"), null);
		assert.equal(parseSessionName("word ".repeat(20)), null);
	});
});

describe("sessionNameContext", () => {
	it("keeps the first message and the newest replies of a long session in bounds", () => {
		const messages: LhMessage[] = [newUserMessage(`FIRST ${"a".repeat(5_000)}`)];
		for (let i = 0; i < 20; i++) messages.push(newUserMessage(`Q${i} ${"b".repeat(1_500)}`), reply(`r${i}`, `R${i} ${"c".repeat(1_500)}`));
		const context = sessionNameContext({ messages })!;
		assert.ok(context.length <= 8_000, `${context.length}`);
		assert.match(context, /^LEARNER:\nFIRST/);
		assert.match(context, /Q19 /);
		assert.match(context, /R19 /);
		assert.doesNotMatch(context, /Q0 /);
	});

	it("leaves out failed replies and has nothing to say about an image alone", () => {
		const image = { id: "u", role: "user", content: [{ type: "image", data: "", mimeType: "image/png" }], timestamp: 0 } as unknown as LhMessage;
		assert.equal(sessionNameContext({ messages: [image, reply("a", "half an ans", "error")] }), null);
		assert.match(sessionNameContext({ messages: [image, reply("a", "This is a Krebs cycle diagram.")] })!, /Krebs cycle/);
	});
});

describe("nameSession", () => {
	it("saves the name and records the call apart from the turns", async () => {
		const id = session();
		const result = await nameSession(depsOf(async (_engine, _system, prompt, _signal, onUsage) => {
			assert.equal(sessionNaming(id), true);
			assert.match(prompt, /decorators/);
			onUsage(usage);
			return "Python decorators";
		}), id, "initial");
		assert.deepEqual(result, { ok: true, title: "Python decorators" });
		assert.equal(sessionNaming(id), false);
		const saved = chatStore.getChat(id)!;
		assert.equal(saved.title, "Python decorators");
		assert.deepEqual(saved.turns?.map((turn) => [turn.purpose, turn.steps.length]), [["session-name", 1]]);
	});

	it("keeps a rename made while either kind of naming runs", async () => {
		for (const kind of ["initial", "regenerate"] as const) {
			const id = session();
			const result = await nameSession(depsOf(async () => {
				chatStore.renameChat(id, "My notes");
				return "Python decorators";
			}), id, kind);
			assert.deepEqual(result, { ok: true, title: "My notes" });
			assert.equal(chatStore.getChat(id)!.title, "My notes");
		}
	});

	it("replaces a typed name only on request", async () => {
		const id = session();
		chatStore.renameChat(id, "My notes");
		const deps = depsOf(async () => "Python decorators");
		await nameSession(deps, id, "initial");
		assert.equal(chatStore.getChat(id)!.title, "My notes");
		await nameSession(deps, id, "regenerate");
		assert.equal(chatStore.getChat(id)!.title, "Python decorators");
	});

	it("tries the first name three times and a requested one once, then keeps the title", async (t) => {
		t.mock.method(console, "error", () => {});
		for (const [kind, expected] of [["initial", 3], ["regenerate", 1]] as const) {
			const id = session();
			let calls = 0;
			const result = await nameSession(depsOf(async () => { calls++; return null; }), id, kind);
			assert.equal(result.ok, false);
			assert.equal(calls, expected);
			assert.equal(chatStore.getChat(id)!.title, PROMPT);
		}
	});

	it("reports a missing setup without calling a model", async () => {
		const id = session();
		const deps = { ...depsOf(async () => assert.fail("no engine, no call")), engine: async () => { throw new SessionNameError("Choose a Cheap model"); } };
		assert.deepEqual(await nameSession(deps, id, "regenerate"), { ok: false, error: "Choose a Cheap model" });
	});
});
