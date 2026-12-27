import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { GraphChain, GraphNode } from "../src/core/contracts.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graph-strict-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { LEDGER_FILES } = await import("../config.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { graphCoverage } = await import("../src/store/coverage.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { deleteSourcesTraces, deleteNodeTraces } = await import("../src/core/graph-deletion.ts");
const { mergeFindings } = await import("../src/core/graph.ts");
const { DELETE: deleteNodeRoute } = await import("../app/api/graph/nodes/[id]/route.ts");

function makeNode(id: string, chatId: string): GraphNode {
	return {
		id,
		name: id,
		statement: `${id} statement`,
		aliases: [],
		createdAt: "2026-01-01T00:00:00.000Z",
		provenance: [{ chatId, messageId: "m1" }],
	};
}

function makeChain(id: string, premises: string[], conclusion: string, chatId: string): GraphChain {
	return {
		id,
		premises,
		conclusion,
		createdAt: "2026-01-01T00:00:00.000Z",
		provenance: [{ chatId, messageId: "m1" }],
	};
}

beforeEach(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
	fs.mkdirSync(TMP_DATA, { recursive: true });
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n");
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("R2: fail-closed strict ledger reads before destructive graph rewrites", () => {
	it("tolerant read recovers after transient non-ENOENT readFileSync error", (t) => {
		graphStore.appendNode(makeNode("n_keep", "c1"));
		const origRead = fs.readFileSync;
		let failOnce = true;
		t.mock.method(fs, "readFileSync", ((filePath: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (failOnce && String(filePath) === LEDGER_FILES.nodes) {
				failOnce = false;
				throw Object.assign(new Error("transient busy"), { code: "EBUSY" });
			}
			return (origRead as (...args: unknown[]) => unknown)(filePath, ...rest);
		}) as typeof fs.readFileSync);

		assert.deepEqual(graphStore.readNodes(), []);
		// Subsequent read on the same unchanged file must NOT see a cached empty array.
		const recovered = graphStore.readNodes();
		assert.equal(recovered.length, 1);
		assert.equal(recovered[0]?.id, "n_keep");
	});

	it("strict read throws on malformed JSON, schema-invalid records, and non-ENOENT I/O errors even after a tolerant read", (t) => {
		graphStore.appendNode(makeNode("n_ok", "c1"));
		// Append a corrupt JSON line.
		fs.appendFileSync(LEDGER_FILES.nodes, "{corrupt json\n", "utf8");
		// Tolerant read skips the corrupt line.
		assert.equal(graphStore.readNodes().length, 1);
		// Strict read must still throw on the corrupt line.
		assert.throws(() => graphStore.readNodes({ strict: true }));

		// Schema-invalid valid JSON line.
		fs.writeFileSync(LEDGER_FILES.nodes, `${JSON.stringify(makeNode("n_ok", "c1"))}\n${JSON.stringify({ bogus: true })}\n`, "utf8");
		assert.equal(graphStore.readNodes().length, 1);
		assert.throws(() => graphStore.readNodes({ strict: true }));

		// Clean file with transient non-ENOENT read error.
		graphStore.rewriteLedgers({ nodes: [makeNode("n_ok", "c1")] });
		const origRead = fs.readFileSync;
		t.mock.method(fs, "readFileSync", ((filePath: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (String(filePath) === LEDGER_FILES.nodes) {
				throw Object.assign(new Error("permission denied"), { code: "EACCES" });
			}
			return (origRead as (...args: unknown[]) => unknown)(filePath, ...rest);
		}) as typeof fs.readFileSync);
		assert.throws(() => graphStore.readNodes({ strict: true }), { code: "EACCES" });
	});

	it("coverage ledger strict read fails closed on corrupt or unreadable coverage.jsonl", (t) => {
		graphCoverage.append({ chatId: "c_keep", fp: "fp_1", tokens: 10, foldedAt: "2026-01-01T00:00:00.000Z" });
		fs.appendFileSync(LEDGER_FILES.coverage, "{corrupt coverage\n", "utf8");
		const before = fs.readFileSync(LEDGER_FILES.coverage, "utf8");
		assert.equal(graphCoverage.read().length, 1);
		assert.throws(() => graphCoverage.read({ strict: true }));
		assert.throws(() => deleteSourcesTraces({ graphStore, coverage: graphCoverage }, new Set(["c_keep"]), "preserve"));
		assert.equal(fs.readFileSync(LEDGER_FILES.coverage, "utf8"), before, "corrupt coverage.jsonl must not be rewritten");

		graphCoverage.rewrite([{ chatId: "c_keep", fp: "fp_1", tokens: 10, foldedAt: "2026-01-01T00:00:00.000Z" }]);
		const origRead = fs.readFileSync;
		t.mock.method(fs, "readFileSync", ((filePath: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (String(filePath) === LEDGER_FILES.coverage) {
				throw Object.assign(new Error("locked"), { code: "EBUSY" });
			}
			return (origRead as (...args: unknown[]) => unknown)(filePath, ...rest);
		}) as typeof fs.readFileSync);
		assert.throws(() => graphCoverage.read({ strict: true }), { code: "EBUSY" });
	});

	it("deleteSourcesTraces refuses destructive rewrite when nodes.jsonl is unreadable or corrupt, leaving ledger untouched", (t) => {
		graphStore.appendNode(makeNode("n_survivor", "c_keep"));
		graphStore.appendNode(makeNode("n_doomed", "c_del"));
		graphStore.appendChain(makeChain("arg_1", ["n_survivor"], "n_doomed", "c_del"));
		const originalNodesBytes = fs.readFileSync(LEDGER_FILES.nodes, "utf8");

		const origRead = fs.readFileSync;
		t.mock.method(fs, "readFileSync", ((filePath: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (String(filePath) === LEDGER_FILES.nodes) {
				throw Object.assign(new Error("locked"), { code: "EBUSY" });
			}
			return (origRead as (...args: unknown[]) => unknown)(filePath, ...rest);
		}) as typeof fs.readFileSync);

		assert.throws(() => deleteSourcesTraces({ graphStore, coverage: graphCoverage }, new Set(["c_del"]), "purge"));
		t.mock.restoreAll();
		assert.equal(fs.readFileSync(LEDGER_FILES.nodes, "utf8"), originalNodesBytes, "nodes.jsonl must not be wiped");
		assert.equal(graphStore.readNodes().length, 2);
	});

	it("mergeFindings skips chain simplification rewrite on corrupt chains.jsonl but still appends coverage and checkpoint", () => {
		graphStore.appendNode(makeNode("n_a", "c1"));
		graphStore.appendNode(makeNode("n_b", "c1"));
		graphStore.appendNode(makeNode("n_c", "c1"));
		// Two chains where [n_a, n_c] -> n_b is redundant given [n_a] -> n_b,
		// so simplifyChains WOULD rewrite chains.jsonl if strict read did not refuse.
		graphStore.appendChain(makeChain("arg_a", ["n_a"], "n_b", "c1"));
		graphStore.appendChain(makeChain("arg_ac", ["n_a", "n_c"], "n_b", "c1"));
		fs.appendFileSync(LEDGER_FILES.chains, "{torn-line\n", "utf8");
		const chainsBefore = fs.readFileSync(LEDGER_FILES.chains, "utf8");

		const coverageEntry = { chatId: "c2", fp: "fp_1", tokens: 42, foldedAt: "2026-01-02T00:00:00.000Z" };
		const stats = mergeFindings(
			"c2",
			{ propositions: [], chains: [] },
			{ links: [] },
			{ chatStore, graphStore, coverage: graphCoverage },
			{ foldedAt: "2026-01-02T00:00:00.000Z", coverage: [coverageEntry] },
		);
		assert.equal(stats.droppedChains, undefined);
		assert.equal(fs.readFileSync(LEDGER_FILES.chains, "utf8"), chainsBefore, "corrupt chains ledger is not destructively rewritten");
		assert.deepEqual(graphCoverage.read(), [coverageEntry], "coverage is still recorded so extraction does not loop");

		// Also verify checkpoint path (notes source without coverage array).
		mergeFindings(
			"src_1",
			{ propositions: [], chains: [] },
			{ links: [] },
			{ chatStore, graphStore, coverage: graphCoverage },
			{ foldedAt: "2026-01-03T00:00:00.000Z" },
		);
		assert.equal(graphStore.readCheckpoints().some((cp) => cp.chatId === "src_1"), true);
	});

	it("DELETE /api/graph/nodes/[id] returns HTTP 500 JSON delete_failed when nodes.jsonl is corrupt and leaves ledger intact", async () => {
		graphStore.appendNode(makeNode("n_target", "c1"));
		fs.appendFileSync(LEDGER_FILES.nodes, "{corrupt\n", "utf8");
		const before = fs.readFileSync(LEDGER_FILES.nodes, "utf8");

		assert.throws(() => deleteNodeTraces(graphStore, "n_target"));
		const res = await deleteNodeRoute(new Request("http://localhost/api/graph/nodes/n_target", { method: "DELETE" }), {
			params: Promise.resolve({ id: "n_target" }),
		});
		assert.equal(res.status, 500);
		const body = (await res.json()) as { code?: string; error?: string };
		assert.equal(body.code, "delete_failed");
		assert.equal(typeof body.error, "string");
		assert.equal(fs.readFileSync(LEDGER_FILES.nodes, "utf8"), before);
	});
});
