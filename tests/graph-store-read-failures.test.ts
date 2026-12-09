/**
 * A failed ledger or sources read must not look like an empty record.
 * ENOENT is empty. Any other ledger error throws before delete-nodes can
 * rewrite that [] over the file. sources.json that exists but cannot be
 * read or parsed throws, and upsertSource leaves its bytes alone.
 * Isolated LH_DATA_DIR, set before config loads.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graph-store-read-"));
process.env.LH_DATA_DIR = path.join(directory, "data");

const config = await import("../config.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { deleteChatTraces } = await import("../src/core/graph-deletion.ts");

after(() => fs.rmSync(directory, { recursive: true, force: true }));

const CHAT = "chat_doomed";
const NODE = {
	id: "n_keepme",
	name: "Keep",
	statement: "This node must survive a failed ledger read.",
	aliases: [] as string[],
	createdAt: "2026-12-09T00:00:00.000Z",
	provenance: [{ chatId: CHAT, messageId: "m1" }],
};
const CHAIN = {
	id: "arg_keepme",
	premises: ["n_keepme"],
	conclusion: "n_other",
	createdAt: "2026-12-09T00:00:00.000Z",
	provenance: [{ chatId: CHAT, messageId: "m1" }],
};
const COVERAGE = { chatId: CHAT, fp: "fp_keepme", tokens: 12, foldedAt: "2026-12-09T00:00:00.000Z" };
const CHECKPOINT = { chatId: CHAT, foldedAt: "2026-12-09T00:00:00.000Z" };
const NEW_SOURCE = { id: "src_new", filePath: "/vault/new.md", importedAt: "2026-02-02T00:00:00.000Z" };

const READ_ERRORS = ["EBUSY", "EPERM", "EMFILE", "EIO"] as const;

function seed(): Map<string, string> {
	graphStore.rewriteLedgers({ nodes: [NODE], chains: [CHAIN], coverage: [COVERAGE], checkpoints: [CHECKPOINT] });
	return new Map(Object.values(config.LEDGER_FILES).map((file) => [file, fs.readFileSync(file, "utf8")]));
}

const temps = (file: string) => fs.readdirSync(path.dirname(file)).filter((name) => name.includes(".tmp-"));

function mustThrow(op: () => void, label: string): void {
	let threw = false;
	try {
		op();
	} catch {
		threw = true;
	}
	assert.equal(threw, true, label);
}

describe("graph store read failures", { concurrency: false }, () => {
	describe("ledgers", () => {
		it("a missing ledger is empty and the read does not create it", () => {
			for (const file of Object.values(config.LEDGER_FILES)) fs.rmSync(file, { force: true });
			assert.deepEqual(graphStore.readNodes(), []);
			assert.deepEqual(graphStore.readChains(), []);
			assert.deepEqual(graphStore.readCoverage(), []);
			assert.deepEqual(graphStore.readCheckpoints(), []);
			for (const file of Object.values(config.LEDGER_FILES)) assert.equal(fs.existsSync(file), false);
		});

		it("a torn ledger line is skipped and the rest is kept", () => {
			seed();
			fs.appendFileSync(config.LEDGER_FILES.nodes, "{not json}\n");
			const nodes = graphStore.readNodes();
			assert.equal(nodes.length, 1);
			assert.equal(nodes[0]!.id, NODE.id);
		});

		it("delete-nodes rewrites every ledger when the reads succeed", () => {
			seed();
			const stats = deleteChatTraces(graphStore, CHAT, "delete-nodes");
			assert.equal(stats.nodesRemoved, 1);
			assert.equal(stats.chainsRemoved, 1);
			for (const file of Object.values(config.LEDGER_FILES)) assert.equal(fs.readFileSync(file, "utf8"), "");
		});

		it("preserve-graph rewrites only ledgers that lost a row", (t) => {
			seed();
			const rename = fs.renameSync;
			const targets: string[] = [];
			t.mock.method(fs, "renameSync", (...args: unknown[]) => {
				targets.push(String(args[1]));
				return Reflect.apply(rename, fs, args);
			});
			const stats = deleteChatTraces(graphStore, CHAT, "preserve-graph");
			t.mock.restoreAll();
			assert.equal(stats.coverageRemoved, 1);
			assert.equal(stats.checkpointsRemoved, 1);
			assert.equal(stats.nodesRemoved, 0);
			assert.equal(stats.chainsRemoved, 0);
			assert.deepEqual(targets, [config.LEDGER_FILES.coverage, config.LEDGER_FILES.sessions]);
		});

		it("a non-ENOENT ledger read throws and does not call the writer", (t) => {
			const before = seed();
			for (const raw of before.values()) assert.ok(raw.length > 0);
			const files = {
				nodes: config.LEDGER_FILES.nodes,
				chains: config.LEDGER_FILES.chains,
				coverage: config.LEDGER_FILES.coverage,
				checkpoints: config.LEDGER_FILES.sessions,
			} as const;
			const readers = {
				nodes: () => graphStore.readNodes(),
				chains: () => graphStore.readChains(),
				coverage: () => graphStore.readCoverage(),
				checkpoints: () => graphStore.readCheckpoints(),
			} as const;
			let failing: { file: string; code: string } | undefined;
			const read = fs.readFileSync;
			t.mock.method(fs, "readFileSync", (...args: unknown[]) => {
				if (failing && args[0] === failing.file) throw Object.assign(new Error("synthetic ledger read"), { code: failing.code });
				return Reflect.apply(read, fs, args);
			});
			const rename = t.mock.method(fs, "renameSync");
			for (const ledger of ["nodes", "chains", "coverage", "checkpoints"] as const) {
				for (const code of READ_ERRORS) {
					failing = { file: files[ledger], code };
					const calls = rename.mock.callCount();
					assert.throws(readers[ledger], { code }, `${ledger} ${code} read`);
					assert.throws(() => deleteChatTraces(graphStore, CHAT, "delete-nodes"), { code }, `${ledger} ${code} delete-nodes`);
					assert.equal(rename.mock.callCount(), calls, `${ledger} ${code} called the writer`);
				}
			}
			failing = undefined;
			t.mock.restoreAll();
			for (const [file, raw] of before) assert.equal(fs.readFileSync(file, "utf8"), raw, file);
			assert.deepEqual(temps(config.LEDGER_FILES.nodes), []);
		});
	});

	describe("sources.json", () => {
		it("a missing sources.json is empty and upsert creates it", () => {
			fs.rmSync(config.SOURCES_FILE, { force: true });
			assert.deepEqual(graphStore.readSources(), []);
			graphStore.upsertSource(NEW_SOURCE);
			assert.deepEqual(graphStore.readSources().map((source) => source.id), [NEW_SOURCE.id]);
		});

		it("upsert keeps a source already in the file", () => {
			fs.mkdirSync(path.dirname(config.SOURCES_FILE), { recursive: true });
			fs.writeFileSync(config.SOURCES_FILE, JSON.stringify({
				src_keep: { id: "src_keep", filePath: "/vault/keep.md", importedAt: "2026-01-01T00:00:00.000Z" },
			}));
			graphStore.upsertSource(NEW_SOURCE);
			assert.deepEqual(graphStore.readSources().map((source) => source.id).sort(), ["src_keep", "src_new"]);
		});

		it("a corrupt sources.json is not overwritten by upsertSource", (t) => {
			fs.mkdirSync(path.dirname(config.SOURCES_FILE), { recursive: true });
			const payloads = [
				"{not json",
				"",
				"{",
				"{\n\t\"src_keep\": {\n\t\t\"id\": \"src_keep\",\n\t\t\"filePath\": \"/vault/keep.md\",\n\t\t\"importedAt\": \"2026-01-01T00:00:00.000Z\"\n\t},\n",
				"[]",
				"null",
				"\"src\"",
				"0",
				"true",
			];
			const rename = t.mock.method(fs, "renameSync");
			for (const raw of payloads) {
				fs.writeFileSync(config.SOURCES_FILE, raw);
				const calls = rename.mock.callCount();
				const label = JSON.stringify(raw);
				mustThrow(() => graphStore.readSources(), `read ${label}`);
				mustThrow(() => graphStore.upsertSource(NEW_SOURCE), `upsert ${label}`);
				mustThrow(() => graphStore.deleteSources(new Set(["src_keep"])), `delete ${label}`);
				assert.equal(rename.mock.callCount(), calls, `writer ran for ${label}`);
				assert.equal(fs.readFileSync(config.SOURCES_FILE, "utf8"), raw);
			}
			t.mock.restoreAll();
			assert.deepEqual(temps(config.SOURCES_FILE), []);
		});

		it("upsertSource does not replace a sources.json that exists but cannot be read", (t) => {
			const raw = JSON.stringify({ src_keep: { id: "src_keep", filePath: "/vault/keep.md", importedAt: "2026-01-01T00:00:00.000Z" } });
			fs.mkdirSync(path.dirname(config.SOURCES_FILE), { recursive: true });
			fs.writeFileSync(config.SOURCES_FILE, raw);
			const failure = { code: "EIO" };
			const read = fs.readFileSync;
			t.mock.method(fs, "readFileSync", (...args: unknown[]) => {
				if (args[0] === config.SOURCES_FILE) throw Object.assign(new Error("synthetic sources read"), { code: failure.code });
				return Reflect.apply(read, fs, args);
			});
			const rename = t.mock.method(fs, "renameSync");
			for (const code of READ_ERRORS) {
				failure.code = code;
				const calls = rename.mock.callCount();
				assert.throws(() => graphStore.upsertSource(NEW_SOURCE), { code });
				assert.equal(rename.mock.callCount(), calls, `${code} called the writer`);
			}
			t.mock.restoreAll();
			assert.equal(fs.readFileSync(config.SOURCES_FILE, "utf8"), raw);
			assert.deepEqual(temps(config.SOURCES_FILE), []);
		});

		it("a dangling sources.json symlink is not replaced by upsertSource", (t) => {
			fs.rmSync(config.SOURCES_FILE, { force: true });
			fs.mkdirSync(path.dirname(config.SOURCES_FILE), { recursive: true });
			try {
				fs.symlinkSync(path.join(path.dirname(config.SOURCES_FILE), "missing-sources.json"), config.SOURCES_FILE);
			} catch {
				t.skip("symlinks need extra rights on this machine");
				return;
			}
			const rename = t.mock.method(fs, "renameSync");
			assert.throws(() => graphStore.upsertSource(NEW_SOURCE), { code: "ENOENT" });
			assert.equal(rename.mock.callCount(), 0);
			t.mock.restoreAll();
			assert.equal(fs.lstatSync(config.SOURCES_FILE).isSymbolicLink(), true);
		});
	});
});
