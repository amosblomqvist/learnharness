/**
 * Hanson's fork: times archiving a large chat and the chat list that follows.
 *
 * Builds synthetic chats in a fresh temp data folder (never the app's data),
 * then times setChatOrganization (archive / restore / pin / move) and the
 * listChats() after each. Prints one line per chat size with medians.
 *
 *   npx tsx scripts/bench-chat-organization.ts [rounds]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const rounds = Number(process.argv[2] ?? 7);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-bench-organization-"));
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(dataDir, "auth.json");

const { chatStore, setChatOrganization } = await import("../src/store/chats.ts");
const { PATHS } = await import("../config.ts");
const route = await import("../app/api/chats/[id]/route.ts");

/** A chat record of about `megabytes` MiB: alternating learner and tutor messages. */
function syntheticChat(id: string, megabytes: number) {
	const now = new Date().toISOString();
	const messages: unknown[] = [];
	const paragraph = "The eigenvalues of a symmetric matrix are real, and its eigenvectors can be chosen orthonormal. ".repeat(20);
	let bytes = 0;
	for (let i = 0; bytes < megabytes * 1024 * 1024; i++) {
		const message =
			i % 2 === 0
				? { id: `u${i}`, role: "user", content: `Question ${i}: ${paragraph}`, timestamp: i }
				: { id: `a${i}`, role: "assistant", content: [{ type: "text", text: `Answer ${i}: ${paragraph}` }], timestamp: i };
		messages.push(message);
		bytes += JSON.stringify(message, null, "\t").length + 4;
	}
	return { id, title: `Synthetic ${megabytes} MiB`, createdAt: now, updatedAt: now, messages, version: 1 };
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const time = (fn: () => void) => {
	const start = performance.now();
	fn();
	return performance.now() - start;
};
const timeAsync = async (fn: () => Promise<unknown>) => {
	const start = performance.now();
	await fn();
	return performance.now() - start;
};

fs.mkdirSync(PATHS.chats, { recursive: true });
const sizes = [0, 9, 33];
for (const size of sizes) {
	const id = `chat_bench_${size}`;
	fs.writeFileSync(path.join(PATHS.chats, `${id}.json`), JSON.stringify(syntheticChat(id, size), null, "\t"));
}
chatStore.listChats(); // warm the summary cache, as a running server has it

try {
	for (const size of sizes) {
		const id = `chat_bench_${size}`;
		const fileBytes = fs.statSync(path.join(PATHS.chats, `${id}.json`)).size;
		const writes: number[] = [];
		const lists: number[] = [];
		const steps: Array<Parameters<typeof setChatOrganization>[1]> = [
			{ archived: true },
			{ archived: false },
			{ pinned: true },
			{ pinned: false },
			{ projectId: "p1" },
			{ projectId: null },
		];
		for (let round = 0; round < rounds; round++) {
			for (const step of steps) {
				writes.push(time(() => setChatOrganization(id, step)));
				lists.push(time(() => chatStore.listChats()));
			}
		}
		const puts: number[] = [];
		const context = { params: Promise.resolve({ id }) };
		for (let round = 0; round < rounds; round++) {
			for (const archived of [true, false]) {
				const request = new Request(`http://bench/api/chats/${id}`, { method: "PUT", body: JSON.stringify({ archived }) });
				puts.push(await timeAsync(() => route.PUT(request, context)));
			}
		}
		console.log(
			`${(fileBytes / 1024 / 1024).toFixed(1).padStart(5)} MiB chat: setChatOrganization median ${median(writes).toFixed(2)} ms (max ${Math.max(...writes).toFixed(2)}), ` +
				`listChats after it median ${median(lists).toFixed(2)} ms (max ${Math.max(...lists).toFixed(2)}), n=${writes.length}; ` +
				`archive PUT route median ${median(puts).toFixed(2)} ms (max ${Math.max(...puts).toFixed(2)}), n=${puts.length}`,
		);
	}
} finally {
	fs.rmSync(dataDir, { recursive: true, force: true });
}
