import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ChatRecord, ChatSummary, GraphChain, GraphNode, NotesSource, SessionCheckpoint, CoverageEntry } from "../src/core/contracts.ts";
import { getGraph, mergeFindings } from "../src/core/graph.ts";
import type { ChatStore, CoverageLedger, GraphStore, SourceOrganizationStore } from "../src/core/ports.ts";
import { emptySourceOrganization, placeChatInFolder, type SourceOrganization } from "../src/core/source-organization.ts";
import { createExtractionPipeline } from "../src/agent/subagents/extraction.ts";
import { prepareAuditorReview, type AuditorCandidateBatch } from "../src/agent/tools/graph.ts";

function makeMemoryStores(initialOrg: SourceOrganization = emptySourceOrganization()) {
	const chats = new Map<string, ChatRecord>();
	const nodes: GraphNode[] = [];
	const chains: GraphChain[] = [];
	const checkpoints: SessionCheckpoint[] = [];
	const coverage: CoverageEntry[] = [];
	const sources = new Map<string, NotesSource>();
	let org = structuredClone(initialOrg);
	let orgReads = 0;
	let orgReadHook: (() => SourceOrganization) | null = null;

	const chatStore = {
		createChat(title: string, kind?: "practice"): ChatRecord {
			const id = `chat_${chats.size + 1}`;
			const now = new Date(2026, 9, 30, 0, 0, chats.size + 1).toISOString();
			const record: ChatRecord = {
				id,
				title,
				...(kind ? { kind } : {}),
				messages: [],
				createdAt: now,
				updatedAt: now,
			};
			chats.set(id, record);
			return record;
		},
		getChat: (id: string) => chats.get(id) ?? null,
		listChats: (): ChatSummary[] =>
			[...chats.values()].map((c) => ({
				id: c.id,
				title: c.title,
				kind: c.kind ?? "teach",
				createdAt: c.createdAt,
				updatedAt: c.updatedAt,
				messageCount: c.messages.length,
				phase: "probe",
				pendingQuestion: false,
				pendingProblem: false,
			})),
		saveMessages(id: string, messages: ChatRecord["messages"]) {
			const c = chats.get(id);
			if (c) c.messages = [...messages];
		},
		appendExtractionUsage() {},
		deleteChat: (id: string) => chats.delete(id),
	} as unknown as ChatStore;

	const graphStore: GraphStore = {
		appendNode: (n) => { nodes.push(structuredClone(n)); },
		readNodes: () => nodes.map((n) => structuredClone(n)),
		appendChain: (c) => { chains.push(structuredClone(c)); },
		readChains: () => chains.map((c) => structuredClone(c)),
		appendCheckpoint: (cp) => { checkpoints.push(structuredClone(cp)); },
		readCheckpoints: () => checkpoints.map((cp) => structuredClone(cp)),
		upsertSource: (s) => { sources.set(s.id, { ...s, extractions: sources.get(s.id)?.extractions ?? [] }); },
		readSources: () => [...sources.values()],
		deleteSources: (ids) => [...ids].reduce((count, id) => count + Number(sources.delete(id)), 0),
		appendSourceUsage: (id, usage) => { sources.get(id)?.extractions?.push(usage); },
		readPositions: () => ({}),
		writePositions: () => {},
		rewriteLedgers: (next) => {
			if (next.nodes) { nodes.length = 0; nodes.push(...next.nodes); }
			if (next.chains) { chains.length = 0; chains.push(...next.chains); }
			if (next.checkpoints) { checkpoints.length = 0; checkpoints.push(...next.checkpoints); }
		},
	};

	const coverageLedger: CoverageLedger = {
		read: () => coverage.map((e) => structuredClone(e)),
		append: (e) => { coverage.push(structuredClone(e)); },
		rewrite: (entries) => { coverage.length = 0; coverage.push(...entries.map((e) => structuredClone(e))); },
	};

	const sourceOrganizationStore: SourceOrganizationStore = {
		read() {
			orgReads++;
			if (orgReadHook) return orgReadHook();
			return structuredClone(org);
		},
		write(next) {
			org = structuredClone(next);
		},
	};

	return {
		chats,
		nodes,
		chains,
		sources,
		chatStore,
		graphStore,
		coverage: coverageLedger,
		sourceOrganizationStore,
		getOrg: () => org,
		setOrg: (next: SourceOrganization) => { org = structuredClone(next); },
		getOrgReads: () => orgReads,
		resetOrgReads: () => { orgReads = 0; },
		setOrgReadHook: (fn: (() => SourceOrganization) | null) => { orgReadHook = fn; },
	};
}

function teacherMessage(id: string, text: string) {
	return {
		id,
		role: "assistant" as const,
		content: [{ type: "text" as const, text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop" as const,
		timestamp: Date.now(),
	};
}

function scriptedEngine(
	toolName: string,
	payload: unknown | ((context: { messages: unknown[] }) => unknown),
	onCall?: (context: { messages: unknown[] }) => void,
) {
	const faux = createFauxCore({});
	faux.setResponses([
		(ctx) => {
			const context = ctx as unknown as { messages: unknown[] };
			onCall?.(context);
			const args = typeof payload === "function" ? (payload as (c: { messages: unknown[] }) => unknown)(context) : payload;
			return fauxAssistantMessage([fauxToolCall(toolName, args as Parameters<typeof fauxToolCall>[1])], { stopReason: "toolUse" });
		},
	]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function lastPromptText(ctx: { messages: unknown[] }): string {
	const firstUser = ctx.messages.find((m) => (m as { role?: string }).role === "user") as { content?: string | Array<{ text?: string }> } | undefined;
	if (!firstUser) return "";
	if (typeof firstUser.content === "string") return firstUser.content;
	return (firstUser.content ?? []).map((p) => p.text ?? "").join("");
}

describe("folder-scoped graph audit & merge isolation", () => {
	it("isolates candidates, session views, and link verdicts across different root folders while allowing links within the same root tree", async () => {
		const env = makeMemoryStores({
			version: 1,
			folders: [
				{ id: "f_bio", name: "Biology", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
				{ id: "f_bio_w1", name: "Week 1", parentId: "f_bio", createdAt: "2026-10-02T00:00:00Z" },
				{ id: "f_phys", name: "Physics", parentId: null, createdAt: "2026-10-03T00:00:00Z" },
			],
			placements: {},
		});
		const bioChat = env.chatStore.createChat("Cell Energy");
		const bioSubChat = env.chatStore.createChat("Mitochondria");
		const physChat = env.chatStore.createChat("Thermodynamics");
		env.chatStore.saveMessages(bioChat.id, [teacherMessage("m1", "Potential gradients drive ATP synthesis.")]);
		env.chatStore.saveMessages(bioSubChat.id, [teacherMessage("m2", "Proton gradients power ATP synthase.")]);
		env.chatStore.saveMessages(physChat.id, [teacherMessage("m3", "Potential gradients drive energy flow.")]);

		let org = env.getOrg();
		org = placeChatInFolder(org, bioChat.id, { folderId: "f_bio" }, () => ({ id: "unused", createdAt: "now" }));
		org = placeChatInFolder(org, bioSubChat.id, { folderId: "f_bio_w1" }, () => ({ id: "unused", createdAt: "now" }));
		org = placeChatInFolder(org, physChat.id, { folderId: "f_phys" }, () => ({ id: "unused", createdAt: "now" }));
		env.setOrg(org);

		// 1. Seed Bio root node
		env.graphStore.appendNode({
			id: "n_bio_grad",
			name: "Potential gradient",
			statement: "Potential gradients drive ATP synthesis across membranes.",
			aliases: ["proton gradient"],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [{ chatId: bioChat.id, messageId: "m1" }],
		});

		// 2. Bio subfolder chat SHOULD see n_bio_grad and link to it
		let bioAuditorPrompt = "";
		const bioPipe = createExtractionPipeline({
			chatStore: env.chatStore,
			graphStore: env.graphStore,
			coverage: env.coverage,
			sourceOrganizationStore: env.sourceOrganizationStore,
			extractor: scriptedEngine("submit_findings", {
				propositions: [{ id: "p1", name: "Proton gradient", statement: "Proton gradients power ATP synthase across membranes.", aliases: [], messageId: "m2" }],
				chains: [],
			}),
			auditor: scriptedEngine("submit_review", { links: [{ id: "p1", linkTo: "n_bio_grad" }] }, (ctx) => {
				bioAuditorPrompt = lastPromptText(ctx);
			}),
		});
		const bioStats = await bioPipe.runExtraction(bioSubChat.id);
		assert.equal(bioStats.nodes, 0, "same root folder subtree links to existing Bio node");
		assert.ok(bioAuditorPrompt.includes("n_bio_grad"), "same root folder receives Bio candidate");

		// 3. Physics chat MUST NOT see Bio node, and attempting to link to n_bio_grad is refused by validateScopedAuditLinks
		let physAuditorPrompt = "";
		const fauxPhysAuditor = createFauxCore({});
		let physAuditorTurns = 0;
		fauxPhysAuditor.setResponses([
			(ctx) => {
				physAuditorTurns++;
				physAuditorPrompt = lastPromptText(ctx as unknown as { messages: unknown[] });
				// First attempt tries to smuggle an out-of-scope Bio node ID
				return fauxAssistantMessage([fauxToolCall("submit_review", { links: [{ id: "p1", linkTo: "n_bio_grad" }] })], { stopReason: "toolUse" });
			},
			() => {
				physAuditorTurns++;
				// After error-back rejection, submits empty links (create new node)
				return fauxAssistantMessage([fauxToolCall("submit_review", { links: [] })], { stopReason: "toolUse" });
			},
		]);
		const physPipe = createExtractionPipeline({
			chatStore: env.chatStore,
			graphStore: env.graphStore,
			coverage: env.coverage,
			sourceOrganizationStore: env.sourceOrganizationStore,
			extractor: scriptedEngine("submit_findings", {
				propositions: [{ id: "p1", name: "Potential gradient", statement: "Potential gradients drive ATP synthesis across membranes.", aliases: [], messageId: "m3" }],
				chains: [],
			}),
			auditor: { model: fauxPhysAuditor.getModel(), streamFn: fauxPhysAuditor.streamSimple },
		});
		const physStats = await physPipe.runExtraction(physChat.id);
		assert.equal(physAuditorTurns, 2, "validateScopedAuditLinks rejected out-of-scope linkTo and forced retry");
		assert.ok(!physAuditorPrompt.includes("n_bio_grad"), "Physics auditor never receives Bio candidates");
		assert.equal(physStats.nodes, 1, "Physics creates its own isolated node");

		// 4. Direct mergeFindings defense-in-depth rejects out-of-scope linkTo
		const directStats = mergeFindings(
			physChat.id,
			{ propositions: [{ id: "p2", name: "Direct guard", statement: "Attempted out-of-scope merge.", aliases: [] }], chains: [] },
			{ links: [{ id: "p2", linkTo: "n_bio_grad" }] },
			{ chatStore: env.chatStore, graphStore: env.graphStore, coverage: env.coverage },
			{ foldedAt: "2026-10-30T00:00:00Z", allowedLinkNodeIds: new Set() },
		);
		assert.equal(directStats.nodes, 1, "mergeFindings step 1 refuses out-of-scope linkTo and creates a new node");
		const bioNode = getGraph(env.graphStore).nodes.find((n) => n.id === "n_bio_grad")!;
		assert.ok(!bioNode.provenance.some((p) => p.chatId === physChat.id), "Bio node stays unpolluted by Physics");
	});

	it("prepareAuditorReview scopes find_candidates, list_sessions, and list_propositions to allowedNodeIds and allowedSessionIds", async () => {
		const env = makeMemoryStores();
		const cBio = env.chatStore.createChat("Bio lecture");
		const cPhys = env.chatStore.createChat("Phys lecture");
		env.graphStore.appendNode({
			id: "n_bio",
			name: "Potential",
			statement: "Membrane potential in cells.",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [{ chatId: cBio.id, messageId: "m1" }],
		});
		env.graphStore.appendNode({
			id: "n_phys",
			name: "Potential",
			statement: "Electric potential in circuits.",
			aliases: [],
			createdAt: "2026-10-02T00:00:00Z",
			provenance: [{ chatId: cPhys.id, messageId: "m1" }],
		});

		const review = prepareAuditorReview(
			{ chatStore: env.chatStore, graphStore: env.graphStore },
			[{ id: "p1", name: "Potential", statement: "Electric potential in circuits.", aliases: [] }],
			{ allowedNodeIds: new Set(["n_phys"]), allowedSessionIds: new Set([cPhys.id]) },
		);
		assert.deepEqual(review.initialCandidates.candidates.map((c) => c.id), ["n_phys"]);
		const found = (await review.tools.find_candidates!.execute!("tc1", { propositions: [{ id: "p1", hints: ["Membrane potential"] }] })).details as AuditorCandidateBatch;
		assert.ok(!found.candidates.some((c) => c.id === "n_bio"), "find_candidates never returns out-of-scope node even with hints");

		const sessionsOut = (await review.tools.list_sessions!.execute!("tc2", {})).details as string;
		assert.ok(sessionsOut.includes(cPhys.id));
		assert.ok(!sessionsOut.includes(cBio.id), "list_sessions excludes out-of-scope sessions");

		const blockedProps = (await review.tools.list_propositions!.execute!("tc3", { session: cBio.id })).details as string;
		assert.match(blockedProps, /No propositions born in session/);
		assert.ok(!blockedProps.includes("n_bio"), "list_propositions refuses out-of-scope session IDs");
	});

	it("preserve-graph deleted folder orphans and provenance-less nodes never match active unfiled sources, while active unfiled sources still link to each other", async () => {
		const env = makeMemoryStores(emptySourceOrganization());
		// Deleted folder chat (preserve-graph): chat record gone, placement gone, node remains
		env.graphStore.appendNode({
			id: "n_deleted_orphan",
			name: "Entropy",
			statement: "Entropy increases in isolated systems.",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [{ chatId: "chat_deleted_from_folder", messageId: "m1" }],
		});
		// Legacy node with empty provenance (birth === null)
		env.graphStore.appendNode({
			id: "n_no_birth",
			name: "Entropy",
			statement: "Entropy increases in isolated systems.",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [],
		});

		// Active unfiled chat 1 and chat 2
		const u1 = env.chatStore.createChat("Unfiled 1");
		const u2 = env.chatStore.createChat("Unfiled 2");
		env.chatStore.saveMessages(u2.id, [teacherMessage("m2", "Entropy increases in isolated systems.")]);
		env.graphStore.appendNode({
			id: "n_live_unfiled",
			name: "Entropy",
			statement: "Entropy increases in isolated systems.",
			aliases: [],
			createdAt: "2026-10-02T00:00:00Z",
			provenance: [{ chatId: u1.id, messageId: "m1" }],
		});

		let auditorPrompt = "";
		const fauxAuditor = createFauxCore({});
		let attempts = 0;
		fauxAuditor.setResponses([
			(ctx) => {
				attempts++;
				auditorPrompt = lastPromptText(ctx as unknown as { messages: unknown[] });
				// Attempt to link to deleted-folder orphan -> must be rejected
				return fauxAssistantMessage([fauxToolCall("submit_review", { links: [{ id: "p1", linkTo: "n_deleted_orphan" }] })], { stopReason: "toolUse" });
			},
			() => {
				attempts++;
				// Attempt to link to provenance-less node -> must be rejected
				return fauxAssistantMessage([fauxToolCall("submit_review", { links: [{ id: "p1", linkTo: "n_no_birth" }] })], { stopReason: "toolUse" });
			},
			() => {
				attempts++;
				// Link to active unfiled node -> must succeed!
				return fauxAssistantMessage([fauxToolCall("submit_review", { links: [{ id: "p1", linkTo: "n_live_unfiled" }] })], { stopReason: "toolUse" });
			},
		]);

		const pipe = createExtractionPipeline({
			chatStore: env.chatStore,
			graphStore: env.graphStore,
			coverage: env.coverage,
			sourceOrganizationStore: env.sourceOrganizationStore,
			extractor: scriptedEngine("submit_findings", {
				propositions: [{ id: "p1", name: "Entropy", statement: "Entropy increases in isolated systems.", aliases: [], messageId: "m2" }],
				chains: [],
			}),
			auditor: { model: fauxAuditor.getModel(), streamFn: fauxAuditor.streamSimple },
		});
		const stats = await pipe.runExtraction(u2.id);
		assert.equal(attempts, 3, "orphan and provenance-less links were rejected; live unfiled link succeeded");
		assert.ok(auditorPrompt.includes("n_live_unfiled"));
		assert.ok(!auditorPrompt.includes("n_deleted_orphan"));
		assert.ok(!auditorPrompt.includes("n_no_birth"));
		assert.equal(stats.nodes, 0, "linked cleanly to live unfiled node");
	});

	it("reads sourceOrganizationStore once per withAuditLock (0 TOCTOU even if folder placement moves mid-audit)", async () => {
		const env = makeMemoryStores({
			version: 1,
			folders: [
				{ id: "f_bio", name: "Bio", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
				{ id: "f_phys", name: "Phys", parentId: null, createdAt: "2026-10-02T00:00:00Z" },
			],
			placements: {},
		});
		const c1 = env.chatStore.createChat("Bio 1");
		const c2 = env.chatStore.createChat("Bio 2");
		env.chatStore.saveMessages(c2.id, [teacherMessage("m2", "Osmosis balances solute concentration.")]);
		let org = env.getOrg();
		org = placeChatInFolder(org, c1.id, { folderId: "f_bio" }, () => ({ id: "u", createdAt: "now" }));
		org = placeChatInFolder(org, c2.id, { folderId: "f_bio" }, () => ({ id: "u", createdAt: "now" }));
		env.setOrg(org);
		env.graphStore.appendNode({
			id: "n_bio_osmosis",
			name: "Osmosis",
			statement: "Osmosis balances solute concentration.",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [{ chatId: c1.id, messageId: "m1" }],
		});

		env.resetOrgReads();
		const pipe = createExtractionPipeline({
			chatStore: env.chatStore,
			graphStore: env.graphStore,
			coverage: env.coverage,
			sourceOrganizationStore: env.sourceOrganizationStore,
			extractor: scriptedEngine("submit_findings", {
				propositions: [{ id: "p1", name: "Osmosis", statement: "Osmosis balances solute concentration.", aliases: [], messageId: "m2" }],
				chains: [],
			}),
			auditor: scriptedEngine("submit_review", { links: [{ id: "p1", linkTo: "n_bio_osmosis" }] }, () => {
				// Simulate concurrent folder move of c2 from Bio to Phys while auditor is running
				const moved = placeChatInFolder(env.getOrg(), c2.id, { folderId: "f_phys" }, () => ({ id: "u", createdAt: "now" }));
				env.setOrg(moved);
			}),
		});
		const stats = await pipe.runExtraction(c2.id);
		assert.equal(env.getOrgReads(), 1, "sourceOrganizationStore.read() called exactly once inside withAuditLock");
		assert.equal(stats.nodes, 0, "snapshot taken at lock entry stayed consistent through validateScopedAuditLinks and mergeFindings");
	});

	it("corrupt/newer source-organization.json logs a warning and restricts linking strictly to the source's own previous nodes (0 crash, 0 cross-subject merge)", async () => {
		const env = makeMemoryStores();
		const c1 = env.chatStore.createChat("Source 1");
		const c2 = env.chatStore.createChat("Source 2");
		env.chatStore.saveMessages(c2.id, [teacherMessage("m2", "Membrane transport and ATP.")]);

		env.graphStore.appendNode({
			id: "n_other",
			name: "ATP",
			statement: "ATP is cellular energy currency.",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [{ chatId: c1.id, messageId: "m1" }],
		});
		env.graphStore.appendNode({
			id: "n_own",
			name: "Membrane transport",
			statement: "Membrane transport moves solutes across bilayers.",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [{ chatId: c2.id, messageId: "m0" }],
		});

		env.setOrgReadHook(() => { throw new Error("Could not read source organization. Its data is invalid or newer than this app."); });

		const warnings: unknown[][] = [];
		const origWarn = console.warn;
		console.warn = (...args: unknown[]) => { warnings.push(args); };
		try {
			let auditorPrompt = "";
			const fauxAuditor = createFauxCore({});
			let attempts = 0;
			fauxAuditor.setResponses([
				(ctx) => {
					attempts++;
					auditorPrompt = lastPromptText(ctx as unknown as { messages: unknown[] });
					// Try linking p2 to another source's node -> must fail validation
					return fauxAssistantMessage([fauxToolCall("submit_review", {
						links: [{ id: "p1", linkTo: "n_own" }, { id: "p2", linkTo: "n_other" }],
					})], { stopReason: "toolUse" });
				},
				() => {
					attempts++;
					// Only link p1 to own node; p2 stays new
					return fauxAssistantMessage([fauxToolCall("submit_review", {
						links: [{ id: "p1", linkTo: "n_own" }],
					})], { stopReason: "toolUse" });
				},
			]);

			const pipe = createExtractionPipeline({
				chatStore: env.chatStore,
				graphStore: env.graphStore,
				coverage: env.coverage,
				sourceOrganizationStore: env.sourceOrganizationStore,
				extractor: scriptedEngine("submit_findings", {
					propositions: [
						{ id: "p1", name: "Membrane transport", statement: "Membrane transport moves solutes across bilayers.", aliases: [], messageId: "m2" },
						{ id: "p2", name: "ATP", statement: "ATP is cellular energy currency.", aliases: [], messageId: "m2" },
					],
					chains: [],
				}),
				auditor: { model: fauxAuditor.getModel(), streamFn: fauxAuditor.streamSimple },
			});
			const stats = await pipe.runExtraction(c2.id);
			assert.equal(attempts, 2, "cross-source link rejected under corrupt org fallback");
			assert.ok(auditorPrompt.includes("n_own"), "own previous node remains linkable");
			assert.ok(!auditorPrompt.includes("n_other"), "other source node hidden under corrupt org fallback");
			assert.equal(stats.nodes, 1, "p1 linked to n_own, p2 created as new node");
			assert.ok(warnings.length >= 1, "logged console.warn on corrupt organization");
		} finally {
			console.warn = origWarn;
		}
	});

	it("protects legacy cross-linked provenance [cellbio, biophys] nodes from further biophys linking while preserving existing chain references", async () => {
		const env = makeMemoryStores({
			version: 1,
			folders: [
				{ id: "f_cellbio", name: "CellBio", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
				{ id: "f_biophys", name: "Biophys", parentId: null, createdAt: "2026-10-02T00:00:00Z" },
			],
			placements: {},
		});
		const cellbio = env.chatStore.createChat("CellBio 1");
		const biophys = env.chatStore.createChat("Biophys 1");
		const biophys2 = env.chatStore.createChat("Biophys 2");
		env.chatStore.saveMessages(biophys.id, [teacherMessage("m_bp1", "From Nernst potential we derive equilibrium flux.")]);
		env.chatStore.saveMessages(biophys2.id, [teacherMessage("m_bp2", "Nernst potential sets ion equilibrium.")]);

		let org = env.getOrg();
		org = placeChatInFolder(org, cellbio.id, { folderId: "f_cellbio" }, () => ({ id: "u", createdAt: "now" }));
		org = placeChatInFolder(org, biophys.id, { folderId: "f_biophys" }, () => ({ id: "u", createdAt: "now" }));
		org = placeChatInFolder(org, biophys2.id, { folderId: "f_biophys" }, () => ({ id: "u", createdAt: "now" }));
		env.setOrg(org);

		// Legacy cross-linked node: born in cellbio, previously linked by biophys
		env.graphStore.appendNode({
			id: "n_legacy",
			name: "Nernst potential",
			statement: "Nernst potential sets ion equilibrium across a membrane.",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [
				{ chatId: cellbio.id, messageId: "m1" },
				{ chatId: biophys.id, messageId: "m0" },
			],
		});

		// 1. New Biophys chat (biophys2) must NOT see or link to n_legacy (birth is cellbio)
		let bp2Prompt = "";
		const fauxBp2 = createFauxCore({});
		let bp2Turns = 0;
		fauxBp2.setResponses([
			(ctx) => {
				bp2Turns++;
				bp2Prompt = lastPromptText(ctx as unknown as { messages: unknown[] });
				return fauxAssistantMessage([fauxToolCall("submit_review", { links: [{ id: "p1", linkTo: "n_legacy" }] })], { stopReason: "toolUse" });
			},
			() => {
				bp2Turns++;
				return fauxAssistantMessage([fauxToolCall("submit_review", { links: [] })], { stopReason: "toolUse" });
			},
		]);
		const bp2Pipe = createExtractionPipeline({
			chatStore: env.chatStore,
			graphStore: env.graphStore,
			coverage: env.coverage,
			sourceOrganizationStore: env.sourceOrganizationStore,
			extractor: scriptedEngine("submit_findings", {
				propositions: [{ id: "p1", name: "Nernst potential", statement: "Nernst potential sets ion equilibrium.", aliases: [], messageId: "m_bp2" }],
				chains: [],
			}),
			auditor: { model: fauxBp2.getModel(), streamFn: fauxBp2.streamSimple },
		});
		const bp2Stats = await bp2Pipe.runExtraction(biophys2.id);
		assert.equal(bp2Turns, 2, "biophys2 cannot link to cellbio-born legacy node");
		assert.ok(!bp2Prompt.includes("n_legacy"), "n_legacy hidden from biophys2 auditor");
		assert.equal(bp2Stats.nodes, 1);

		// 2. Original biophys continuation referencing n_legacy in a CHAIN still passes validateFindingsChains and mergeFindings step 2!
		const bp1Pipe = createExtractionPipeline({
			chatStore: env.chatStore,
			graphStore: env.graphStore,
			coverage: env.coverage,
			sourceOrganizationStore: env.sourceOrganizationStore,
			extractor: scriptedEngine("submit_findings", {
				propositions: [{ id: "p_flux", name: "Equilibrium flux", statement: "Net flux vanishes at equilibrium potential.", aliases: [], messageId: "m_bp1" }],
				chains: [{ premises: ["n_legacy"], conclusion: "p_flux" }],
			}),
			auditor: scriptedEngine("submit_review", { links: [] }),
		});
		const bp1Stats = await bp1Pipe.runExtraction(biophys.id);
		assert.equal(bp1Stats.nodes, 1);
		assert.equal(bp1Stats.chains, 1, "chain referencing legacy digest node n_legacy resolved cleanly via full existingIds");
	});

	it("notes import extraction enforces the same root-folder boundary as chat extraction", async () => {
		const env = makeMemoryStores({
			version: 1,
			folders: [
				{ id: "f_bio", name: "Biology", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
				{ id: "f_bio_w1", name: "Week 1", parentId: "f_bio", createdAt: "2026-10-02T00:00:00Z" },
				{ id: "f_phys", name: "Physics", parentId: null, createdAt: "2026-10-03T00:00:00Z" },
			],
			placements: {},
		});
		const bioChat = env.chatStore.createChat("Bio chat");
		env.setOrg(placeChatInFolder(env.getOrg(), bioChat.id, { folderId: "f_bio" }, () => ({ id: "u", createdAt: "now" })));
		env.graphStore.appendNode({
			id: "n_bio_note_target",
			name: "Enzyme kinetics",
			statement: "Enzymes lower activation energy without altering equilibrium.",
			aliases: [],
			createdAt: "2026-10-01T00:00:00Z",
			provenance: [{ chatId: bioChat.id, messageId: "m1" }],
		});

		// Notes import placed into Physics must NOT see or link to Bio's node
		let physPrompt = "";
		const physPipe = createExtractionPipeline({
			chatStore: env.chatStore,
			graphStore: env.graphStore,
			coverage: env.coverage,
			sourceOrganizationStore: env.sourceOrganizationStore,
			extractor: scriptedEngine("submit_findings", {
				propositions: [{ id: "p1", name: "Enzyme kinetics", statement: "Enzymes lower activation energy without altering equilibrium.", aliases: [] }],
				chains: [],
			}),
			auditor: scriptedEngine("submit_review", { links: [] }, (ctx) => {
				physPrompt = lastPromptText(ctx);
			}),
		});
		const physStats = await physPipe.importNotes(
			{ filePath: "Week 1/phys-notes.md", text: "Enzymes lower activation energy." },
			() => {
				const org = env.getOrg();
				// Place imported notes source under Physics
				const id = `src_${crypto.createHash("sha256").update("Week 1/phys-notes.md").digest("hex").slice(0, 12)}`;
				env.setOrg(placeChatInFolder(org, id, { folderId: "f_phys" }, () => ({ id: "u", createdAt: "now" })));
			},
		);
		assert.equal(physStats.nodes, 1);
		assert.ok(!physPrompt.includes("n_bio_note_target"), "Physics notes import never sees Biology node");

		// Notes import placed into Bio/Week 1 SHOULD see and link to Bio's node
		let bioPrompt = "";
		const bioPipe = createExtractionPipeline({
			chatStore: env.chatStore,
			graphStore: env.graphStore,
			coverage: env.coverage,
			sourceOrganizationStore: env.sourceOrganizationStore,
			extractor: scriptedEngine("submit_findings", {
				propositions: [{ id: "p1", name: "Enzyme kinetics", statement: "Enzymes lower activation energy without altering equilibrium.", aliases: [] }],
				chains: [],
			}),
			auditor: scriptedEngine("submit_review", { links: [{ id: "p1", linkTo: "n_bio_note_target" }] }, (ctx) => {
				bioPrompt = lastPromptText(ctx);
			}),
		});
		const bioStats = await bioPipe.importNotes(
			{ filePath: "Week 1/bio-notes.md", text: "Enzymes lower activation energy." },
			() => {
				const org = env.getOrg();
				const id = `src_${crypto.createHash("sha256").update("Week 1/bio-notes.md").digest("hex").slice(0, 12)}`;
				env.setOrg(placeChatInFolder(org, id, { folderId: "f_bio_w1" }, () => ({ id: "u", createdAt: "now" })));
			},
		);
		assert.equal(bioStats.nodes, 0, "Bio/Week 1 notes import links to Bio chat node");
		assert.ok(bioPrompt.includes("n_bio_note_target"), "Bio/Week 1 notes import sees Biology node");
	});
});
