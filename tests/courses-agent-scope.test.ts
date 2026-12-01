import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-courses-agent-scope-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const { courseStore } = await import("../src/store/courses.ts");
const { fileAccessPolicy } = await import("../src/server/file-access.ts");
const { applyCourseAction, coursePromptSegment, coursePromptSegmentForSource, emptyCourseState, resolveCourseScope } = await import("../src/core/courses.ts");
const { graphSessionIndex, graphSessionPropositions } = await import("../src/core/graph.ts");
const { setFileAccessPolicy, resolvePolicy, guardSourcePath } = await import("../src/agent/tools/file-access.ts");
const { createReadTool } = await import("../src/agent/tools/read.ts");
const { createLsTool } = await import("../src/agent/tools/ls.ts");
const { createFindTool } = await import("../src/agent/tools/find.ts");
const { createGrepTool } = await import("../src/agent/tools/grep.ts");
const { jobTools } = await import("../src/agent/tools/jobs.ts");

const cvDir = fs.mkdtempSync(path.join(root, "cv-"));
const vlaDir = fs.mkdtempSync(path.join(root, "vla-"));
let s = emptyCourseState();
s = applyCourseAction(s, { action: "create", name: "CV" }, { id: "cv", at: "t" });
s = applyCourseAction(s, { action: "create", name: "VLA", includes: ["cv"] }, { id: "vla", at: "t" });
s = applyCourseAction(s, { action: "create", name: "Empty" }, { id: "empty", at: "t" });
s = applyCourseAction(s, { action: "add-folder", id: "cv", path: cvDir }, { id: "f_cv", at: "t" });
s = applyCourseAction(s, { action: "add-folder", id: "vla", path: vlaDir }, { id: "f_vla", at: "t" });
for (const [src, c] of [["chat_cv", "cv"], ["chat_vla", "vla"], ["chat_empty", "empty"]] as const) s = applyCourseAction(s, { action: "assign", sourceId: src, courseId: c }, { id: "", at: "t" });
courseStore.write(s);

it("visual PDF jobs reject files outside the chat's course before parsing or dispatch", async () => {
	const outside = path.join(vlaDir, "outside.pdf");
	fs.writeFileSync(outside, "not a PDF: scope rejection must happen first");
	setFileAccessPolicy(fileAccessPolicy);
	let dispatched = false;
	const tools = jobTools({
		chatId: "chat_cv",
		jobStore: {
			findJobByToolCallId: () => undefined,
			createJob: () => { dispatched = true; throw new Error("unexpected dispatch"); },
		} as never,
		spawn: () => { dispatched = true; },
	});
	await assert.rejects(tools.visual!.execute!("outside-pdf", { pdf: { path: outside, page: 1 } }), /Access denied/);
	assert.equal(dispatched, false);
});

it("course chats get exactly own + included folders; no-course chats keep the global policy", () => {
	assert.deepEqual(fileAccessPolicy("chat_vla"), { restricted: true, folders: [path.resolve(vlaDir), path.resolve(cvDir)] });
	assert.deepEqual(fileAccessPolicy("chat_cv"), { restricted: true, folders: [path.resolve(cvDir)] });
	assert.deepEqual(fileAccessPolicy("chat_empty"), { restricted: true, folders: [] }, "a course without folders grants no learner-source access");
	assert.deepEqual(fileAccessPolicy("chat_free"), fileAccessPolicy(), "unassigned chat = global setting, unchanged");
});

it("prompt segment lists own folders first, then included courses, with the own-course-first rule", () => {
	const text = coursePromptSegment(s, "vla")!;
	assert.match(text, /^## Course: VLA/);
	assert.ok(text.indexOf(vlaDir) < text.indexOf(cvDir), "own folder listed before included");
	assert.match(text, new RegExp(`- CV: ${cvDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
	assert.match(text, /THIS course's material first/);
	assert.equal(coursePromptSegment(s, "missing"), null);
});

it("prober graph session index is limited to the course scope, own sessions first", () => {
	const node = (id: string, ...chats: string[]) => ({ id, name: id, statement: id, aliases: [], createdAt: "t", provenance: chats.map((chatId) => ({ chatId, messageId: "m" })) });
	const nodes = [node("n_cv", "chat_cv"), node("n_vla", "chat_vla"), node("n_free", "chat_free")];
	const chats = ["chat_cv", "chat_vla", "chat_free"].map((id) => ({ id, title: id, kind: "teach", createdAt: "2026-11-01", updatedAt: id === "chat_cv" ? "2026-11-20" : "2026-11-02" }));
	const deps = {
		graphStore: { readNodes: () => nodes, readChains: () => [], readSources: () => [] },
		chatStore: { listChats: () => chats },
	} as unknown as Parameters<typeof graphSessionIndex>[0];
	const scope = resolveCourseScope(s, "vla")!;
	assert.deepEqual(graphSessionIndex(deps, scope).map((e) => e.id), ["chat_vla", "chat_cv"], "own first despite older activity; out-of-scope dropped");
	assert.deepEqual(graphSessionIndex(deps).map((e) => e.id).sort(), ["chat_cv", "chat_free", "chat_vla"], "no scope = global");
	assert.deepEqual(graphSessionPropositions(deps, "chat_free", scope), []);
});

it("sessionFiles grants access for that chat only and works with read, ls, find, and grep without breaking defaults", async () => {
	const outsideDir = fs.mkdtempSync(path.join(root, "outside-"));
	const attachedFile = path.join(outsideDir, "handout.md");
	const siblingFile = path.join(outsideDir, "secret.md");
	const cvNote = path.join(cvDir, "cv-note.md");
	fs.writeFileSync(attachedFile, "Session handout needle\n");
	fs.writeFileSync(siblingFile, "Sibling secret needle\n");
	fs.writeFileSync(cvNote, "CV folder needle\n");
	// The server records grants canonically (attach-session-files stores realpath).
	const grant = fs.realpathSync.native(attachedFile);

	let withSession = applyCourseAction(s, { action: "attach-session-files", chatId: "chat_cv", paths: [grant] }, { id: "", at: "t" });
	withSession = applyCourseAction(withSession, { action: "attach-session-files", chatId: "chat_empty", paths: [grant] }, { id: "", at: "t" });
	// An entry for a no-course chat must never affect its policy
	withSession = applyCourseAction(withSession, { action: "attach-session-files", chatId: "chat_free", paths: [grant] }, { id: "", at: "t" });
	courseStore.write(withSession);
	setFileAccessPolicy(fileAccessPolicy);

	try {
		assert.deepEqual(fileAccessPolicy("chat_cv"), { restricted: true, folders: [path.resolve(cvDir)], files: [grant] });
		assert.deepEqual(fileAccessPolicy("chat_vla"), { restricted: true, folders: [path.resolve(vlaDir), path.resolve(cvDir)] });
		assert.deepEqual(fileAccessPolicy("chat_empty"), { restricted: true, folders: [], files: [grant] });
		assert.deepEqual(fileAccessPolicy("chat_free"), fileAccessPolicy(), "no-course chat ignores sessionFiles");

		const resolved = resolvePolicy(fileAccessPolicy("chat_cv"));
		const realAttached = fs.realpathSync.native(attachedFile);
		assert.equal(guardSourcePath(attachedFile, resolved), realAttached);
		assert.throws(() => guardSourcePath(siblingFile, resolved), /Access denied/);
		assert.throws(() => guardSourcePath(path.join(attachedFile, "child"), resolved), /Access denied/);

		// Tools for chat_cv: read attached file, deny sibling; ls/find/grep with no path work when a root is a file
		const read = createReadTool(undefined, "chat_cv");
		const ls = createLsTool("chat_cv");
		const find = createFindTool("chat_cv");
		const grep = createGrepTool("chat_cv");

		const readRes = await read.execute!("1", { path: attachedFile });
		assert.match((readRes.content[0] as { text: string }).text, /Session handout needle/);
		await assert.rejects(read.execute!("2", { path: siblingFile }), /Access denied/);
		await assert.rejects(createReadTool(undefined, "chat_vla").execute!("3", { path: attachedFile }), /Access denied/);

		const lsOut = (await ls.execute!("4", {})).content[0] as { text: string };
		assert.ok(lsOut.text.includes(realAttached));
		await assert.rejects(ls.execute!("4b", { path: attachedFile }), /Not a directory/);

		const findOut = (await find.execute!("5", { pattern: "*.md" })).content[0] as { text: string };
		assert.ok(findOut.text.includes(realAttached));
		assert.ok(findOut.text.includes(fs.realpathSync.native(cvNote)));
		assert.ok(!findOut.text.includes(fs.realpathSync.native(siblingFile)));

		const grepOut = (await grep.execute!("6", { pattern: "needle" })).content[0] as { text: string };
		assert.ok(grepOut.text.includes(`${realAttached}:1: Session handout needle`));
		assert.ok(grepOut.text.includes(`${fs.realpathSync.native(cvNote)}:1: CV folder needle`));
		assert.ok(!grepOut.text.includes("Sibling secret"));

		// Course with ONLY a file root (chat_empty) also works for ls/find/grep with no path
		const emptyFind = (await createFindTool("chat_empty").execute!("7", { pattern: "*.md" })).content[0] as { text: string };
		assert.equal(emptyFind.text, realAttached);
		const emptyGrep = (await createGrepTool("chat_empty").execute!("8", { pattern: "needle", glob: "*.txt" })).content[0] as { text: string };
		assert.equal(emptyGrep.text, "No matches found");
	} finally {
		setFileAccessPolicy(fileAccessPolicy);
		courseStore.write(s);
	}
});

it("prompt segment puts session-attached files at the top for that chat only and omits when absent", () => {
	const attached = "/tmp/priority-notes.md";
	const withSession = applyCourseAction(s, { action: "attach-session-files", chatId: "chat_vla", paths: [attached] }, { id: "", at: "t" });

	const vlaWithFiles = coursePromptSegmentForSource(withSession, "chat_vla")!;
	assert.match(vlaWithFiles, /^## Course: VLA\nAttached for this session — rank these highest:\n- \/tmp\/priority-notes\.md\nPrefer these files over other course material/);
	assert.ok(vlaWithFiles.indexOf(attached) < vlaWithFiles.indexOf(vlaDir), "session files ranked before course folders");
	assert.ok(vlaWithFiles.indexOf(attached) < vlaWithFiles.indexOf(cvDir), "session files ranked before included folders");

	const cvWithoutFiles = coursePromptSegmentForSource(withSession, "chat_cv")!;
	assert.doesNotMatch(cvWithoutFiles, /Attached for this session/);

	const emptyWithFiles = coursePromptSegmentForSource(
		applyCourseAction(s, { action: "attach-session-files", chatId: "chat_empty", paths: [attached] }, { id: "", at: "t" }),
		"chat_empty",
	)!;
	assert.match(emptyWithFiles, /Attached for this session — rank these highest:\n- \/tmp\/priority-notes\.md/);

	assert.equal(coursePromptSegmentForSource(withSession, "chat_free"), null);
});

it("a session-file grant swapped for a symlink is refused, never promoted to a directory root", () => {
	const dir = fs.mkdtempSync(path.join(root, "swap-"));
	const privateDir = fs.mkdtempSync(path.join(root, "private-"));
	fs.writeFileSync(path.join(privateDir, "diary.md"), "private\n");
	const lecture = path.join(dir, "lecture.txt");
	fs.writeFileSync(lecture, "lecture\n");
	const grant = fs.realpathSync.native(lecture);
	const before = resolvePolicy({ restricted: true, folders: [], files: [grant] });
	assert.equal(guardSourcePath(lecture, before), grant);
	fs.rmSync(lecture);
	fs.symlinkSync(privateDir, lecture);
	const after = resolvePolicy({ restricted: true, folders: [], files: [grant] });
	assert.deepEqual(after.folders, []);
	assert.match(after.unavailable.join(), /Unavailable attached file/);
	assert.throws(() => guardSourcePath(path.join(lecture, "diary.md"), after), /Access denied/);
	assert.throws(() => guardSourcePath(path.join(privateDir, "diary.md"), after), /Access denied/);
});


it("visual PDF dispatch and runtime both use the chat course policy", async () => {
	const { tinyPdf } = await import("./helpers/tiny-pdf.ts");
	const { settingsStore } = await import("../src/store/settings.ts");
	const { jobStore } = await import("../src/store/jobs.ts");
	const { chatStore } = await import("../src/store/chats.ts");
	const { createJobRunner } = await import("../src/agent/subagents/runner.ts");
	const inside = path.join(cvDir, "allowed.pdf"), outside = path.join(vlaDir, "not-allowed.pdf");
	fs.writeFileSync(inside, tinyPdf([{}])); fs.writeFileSync(outside, tinyPdf([{}]));
	setFileAccessPolicy(fileAccessPolicy);
	const beforeSettings = settingsStore.readSettings();
	const beforeCourses = courseStore.read();
	const chat = chatStore.createChat("Course PDF regression");
	courseStore.write(applyCourseAction(beforeCourses, { action: "assign", sourceId: chat.id, courseId: "cv" }, { id: "", at: "t" }));
	try {
		settingsStore.writeSettings({ version: 1, agent: { fileAccess: { restricted: true, folders: [] } } });
		const tools = jobTools({ chatId: chat.id, jobStore, spawn: () => {} });
		await tools.visual!.execute!("allowed-course-pdf", { brief: "Find a figure", pdf: { path: inside, page: 1 } });
		assert.ok(jobStore.findJobByToolCallId(chat.id, "allowed-course-pdf"));
		settingsStore.writeSettings({ version: 1, agent: { fileAccess: { restricted: false, folders: [] } } });
		const job = jobStore.createJob({ chatId: chat.id, toolCallId: "outside-at-runtime", kind: "visual", input: { brief: "Find a figure", pdf: { path: outside, page: 1 } } });
		const runner = createJobRunner({ chatStore, jobStore, deliver: async () => {}, engineFor: () => ({ model: { id: "scope-test", provider: "test", api: "openai-responses", input: ["text", "image"] }, apiKey: "synthetic", thinkingLevel: "off" } as never) });
		await runner.runJob(job.id);
		assert.match(jobStore.getJob(job.id)?.error ?? "", /Access denied/);
	} finally {
		settingsStore.writeSettings(beforeSettings ?? { version: 1 });
		courseStore.write(beforeCourses);
	}
});
