import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-styles-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { PATHS, PROMPTS_OVERRIDE_DIR } = await import("../config.ts");
const {
	buildImportedStyleFromTeacherOverrides,
	IMPORTED_TEACHER_STYLE_ID,
	isValidUserStyleId,
	parseTeachingStyleFile,
	PERSONAL_INSTRUCTIONS_MAX_BYTES,
	setRestoreBlocked,
	STYLE_BODY_MAX_BYTES,
	SYNCED_DATA_DIRS,
} = await import("../src/core/index.ts");
const {
	promptOverrides,
	readSettingsRecord,
	teachingStyleStore,
	writeSettingsRecord,
} = await import("../src/server/index.ts");
const { migrateTeacherOverridesToStyle, resolveTeachingStyle } = await import("../src/server/teaching-styles.ts");
const { GET: getStyles, POST: postStyle } = await import("../app/api/styles/route.ts");
const { GET: getStyle, PUT: putStyle, DELETE: deleteStyle } = await import("../app/api/styles/[id]/route.ts");
const { GET: getPersonal, PUT: putPersonal } = await import("../app/api/personal-instructions/route.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
beforeEach(() => {
	fs.rmSync(PATHS.styles, { recursive: true, force: true });
	fs.rmSync(PROMPTS_OVERRIDE_DIR, { recursive: true, force: true });
	writeSettingsRecord({ version: 1 });
	setRestoreBlocked(false);
});

const jsonReq = (url: string, method: string, body: unknown) =>
	new Request(url, {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});

describe("teaching styles store", () => {
	it("supports CRUD and generates user- ids", () => {
		const created = teachingStyleStore.createStyle({
			name: "Analogy First",
			description: "Start every concept with a concrete analogy.",
			icon: "Brain",
			base: true,
			body: "Always begin with an everyday analogy.",
		});
		assert.ok(created.id.startsWith("user-"));
		assert.equal(isValidUserStyleId(created.id), true);

		const fetched = teachingStyleStore.getStyle(created.id);
		assert.deepEqual(fetched, created);

		const list1 = teachingStyleStore.listStyles();
		assert.equal(list1.styles.length, 1);
		assert.equal(list1.invalidFiles.length, 0);

		const updated = teachingStyleStore.updateStyle(created.id, {
			name: "Analogy Second",
			description: "Updated description.",
			icon: "Code",
			base: false,
			body: "New body.",
		});
		assert.equal(updated?.name, "Analogy Second");
		assert.equal(updated?.base, false);
		assert.equal(teachingStyleStore.getStyle(created.id)?.name, "Analogy Second");

		assert.equal(teachingStyleStore.deleteStyle(created.id), true);
		assert.equal(teachingStyleStore.getStyle(created.id), null);
		assert.equal(teachingStyleStore.deleteStyle(created.id), false);
	});

	it("skips unparsable files on list and reports them without crashing", () => {
		fs.mkdirSync(PATHS.styles, { recursive: true });
		fs.writeFileSync(path.join(PATHS.styles, "user-broken1.md"), "not valid frontmatter");
		fs.writeFileSync(path.join(PATHS.styles, "bad-id.md"), "---\nname: X\ndescription: Y\nicon: Brain\n---\n");
		const valid = teachingStyleStore.createStyle({
			name: "Valid Style",
			description: "Works.",
			icon: "Target",
			base: true,
			body: "Body.",
		});

		const res = teachingStyleStore.listStyles();
		assert.equal(res.styles.length, 1);
		assert.equal(res.styles[0]?.id, valid.id);
		assert.equal(res.invalidFiles.length, 2);
		assert.ok(res.invalidFiles.some((f) => f.file === "user-broken1.md"));
		assert.ok(res.invalidFiles.some((f) => f.file === "bad-id.md"));
	});

	it("strips leading UTF-8 BOM and accepts --- delimiter lines with trailing whitespace", () => {
		const parsed = parseTeachingStyleFile("\uFEFF---   \nname: BOM Style\ndescription: Works\nicon: Brain\n---\t \nBody text\n");
		assert.equal(parsed.name, "BOM Style");
		assert.equal(parsed.description, "Works");
		assert.equal(parsed.icon, "Brain");
		assert.equal(parsed.base, false);
		assert.equal(parsed.body, "Body text");

		assert.throws(() => parseTeachingStyleFile(" ---\nname: Bad\ndescription: Bad\nicon: Brain\n---\n"));
	});

	it("rejects path traversal and invalid ids", () => {
		for (const bad of ["../secret", "user-a/b", "user-..\\x", ".hidden", "socratic", "user-"]) {
			assert.equal(isValidUserStyleId(bad), false, `expected invalid: ${bad}`);
			assert.equal(teachingStyleStore.getStyle(bad), null);
			assert.equal(teachingStyleStore.updateStyle(bad, {
				name: "X", description: "Y", icon: "Brain", base: false, body: "",
			}), null);
			assert.equal(teachingStyleStore.deleteStyle(bad), false);
		}
	});
});

describe("/api/styles routes", () => {
	it("lists built-ins in order followed by user styles sorted by name", async () => {
		await postStyle(jsonReq("http://x/api/styles", "POST", {
			name: "Zebra", description: "Last", icon: "Code", base: true, body: "Z",
		}));
		await postStyle(jsonReq("http://x/api/styles", "POST", {
			name: "Alpha", description: "First", icon: "BookOpen", base: false, body: "A",
		}));

		const res = await getStyles();
		assert.equal(res.status, 200);
		const data = (await res.json()) as { styles: Array<{ id: string; name: string; builtin: boolean }> };
		assert.deepEqual(
			data.styles.slice(0, 3).map((s) => ({ id: s.id, builtin: s.builtin })),
			[
				{ id: "socratic", builtin: true },
				{ id: "guided-lesson", builtin: true },
				{ id: "worked-examples", builtin: true },
			],
		);
		assert.deepEqual(
			data.styles.slice(3).map((s) => ({ name: s.name, builtin: s.builtin })),
			[
				{ name: "Alpha", builtin: false },
				{ name: "Zebra", builtin: false },
			],
		);
	});

	it("warns on invalid style files during GET /api/styles without changing response shape", async () => {
		fs.mkdirSync(PATHS.styles, { recursive: true });
		fs.writeFileSync(path.join(PATHS.styles, "user-badfile.md"), "not frontmatter");
		const warns: string[] = [];
		const origWarn = console.warn;
		console.warn = (...args: unknown[]) => warns.push(args.map(String).join(" "));
		try {
			const res = await getStyles();
			assert.equal(res.status, 200);
			const data = (await res.json()) as { styles: Array<{ id: string }> };
			assert.equal(data.styles.length, 3);
			assert.equal(warns.length, 1);
			assert.match(warns[0]!, /user-badfile\.md/);
		} finally {
			console.warn = origWarn;
		}
	});

	it("GET /api/styles/[id] returns duplicate-source body for built-ins without base prompt", async () => {
		const res = await getStyle(new Request("http://x/api/styles/socratic"), {
			params: Promise.resolve({ id: "socratic" }),
		});
		assert.equal(res.status, 200);
		const data = (await res.json()) as {
			id: string; builtin: boolean; base: boolean; body: string;
		};
		assert.equal(data.id, "socratic");
		assert.equal(data.builtin, true);
		assert.equal(data.base, true);
		assert.ok(data.body.includes("---"));
		const basePrompt = fs.readFileSync(PATHS.teacherPrompt, "utf-8").trim();
		assert.equal(data.body.includes(basePrompt), false);

		const notFound = await getStyle(new Request("http://x/api/styles/user-missing1"), {
			params: Promise.resolve({ id: "user-missing1" }),
		});
		assert.equal(notFound.status, 404);
	});

	it("validates POST/PUT payloads and blocks edits/deletes on built-in styles", async () => {
		const badIcon = await postStyle(jsonReq("http://x/api/styles", "POST", {
			name: "Bad", description: "Desc", icon: "NotAnIcon", body: "hi",
		}));
		assert.equal(badIcon.status, 400);

		const tooBig = await postStyle(jsonReq("http://x/api/styles", "POST", {
			name: "Big", description: "Desc", icon: "Brain", body: "x".repeat(STYLE_BODY_MAX_BYTES + 1),
		}));
		assert.equal(tooBig.status, 400);

		const createdRes = await postStyle(jsonReq("http://x/api/styles", "POST", {
			name: "Custom", description: "Desc", icon: "FlaskConical", base: true, body: "Hello",
		}));
		assert.equal(createdRes.status, 201);
		const { style } = (await createdRes.json()) as { style: { id: string; base: boolean } };
		assert.equal(style.base, true);

		const putRes = await putStyle(jsonReq(`http://x/api/styles/${style.id}`, "PUT", {
			name: "Custom 2", description: "Desc 2", icon: "Puzzle", base: false, body: "Updated",
		}), { params: Promise.resolve({ id: style.id }) });
		assert.equal(putRes.status, 200);

		const builtinPut = await putStyle(jsonReq("http://x/api/styles/socratic", "PUT", {
			name: "Socratic Edited", description: "Custom Socratic", icon: "Brain", base: true, body: "Edited socratic body",
		}), { params: Promise.resolve({ id: "socratic" }) });
		assert.equal(builtinPut.status, 200);
		const editedGet = await getStyle(new Request("http://x/api/styles/socratic"), {
			params: Promise.resolve({ id: "socratic" }),
		});
		assert.equal(editedGet.status, 200);
		assert.equal(((await editedGet.json()) as { body: string }).body, "Edited socratic body");

		const builtinDel = await deleteStyle(new Request("http://x/api/styles/guided-lesson", { method: "DELETE" }), {
			params: Promise.resolve({ id: "guided-lesson" }),
		});
		assert.equal(builtinDel.status, 200);
		const afterDelList = await (await getStyles()).json() as {
			styles: Array<{ id: string }>;
			hiddenBuiltins: Array<{ id: string }>;
		};
		assert.equal(afterDelList.styles.some((s) => s.id === "guided-lesson"), false);
		assert.deepEqual(afterDelList.hiddenBuiltins.map((s) => s.id), ["guided-lesson"]);
		const hiddenTemplate = await getStyle(new Request("http://x/api/styles/guided-lesson"), {
			params: Promise.resolve({ id: "guided-lesson" }),
		});
		assert.equal(hiddenTemplate.status, 200);
		const builtinDelAgain = await deleteStyle(new Request("http://x/api/styles/guided-lesson", { method: "DELETE" }), {
			params: Promise.resolve({ id: "guided-lesson" }),
		});
		assert.equal(builtinDelAgain.status, 404);

		setRestoreBlocked(true);
		const blocked = await postStyle(jsonReq("http://x/api/styles", "POST", {
			name: "Blocked", description: "Desc", icon: "Brain", body: "hi",
		}));
		assert.equal(blocked.status, 409);
		setRestoreBlocked(false);

		const delRes = await deleteStyle(new Request(`http://x/api/styles/${style.id}`, { method: "DELETE" }), {
			params: Promise.resolve({ id: style.id }),
		});
		assert.equal(delRes.status, 200);
	});
});

describe("/api/personal-instructions", () => {
	it("gets empty string when missing, writes atomically, deletes on whitespace, enforces 32 KiB cap", async () => {
		const initial = await (await getPersonal()).json() as { text: string };
		assert.equal(initial.text, "");

		const put1 = await putPersonal(jsonReq("http://x/api/personal-instructions", "PUT", {
			text: "Prefer visual diagrams.",
		}));
		assert.equal(put1.status, 200);
		assert.equal(fs.readFileSync(path.join(PROMPTS_OVERRIDE_DIR, "personal.md"), "utf-8"), "Prefer visual diagrams.");

		const get1 = await (await getPersonal()).json() as { text: string };
		assert.equal(get1.text, "Prefer visual diagrams.");

		const tooBig = await putPersonal(jsonReq("http://x/api/personal-instructions", "PUT", {
			text: "a".repeat(PERSONAL_INSTRUCTIONS_MAX_BYTES + 1),
		}));
		assert.equal(tooBig.status, 400);

		const clear = await putPersonal(jsonReq("http://x/api/personal-instructions", "PUT", {
			text: "   \n  ",
		}));
		assert.equal(clear.status, 200);
		assert.equal(fs.existsSync(path.join(PROMPTS_OVERRIDE_DIR, "personal.md")), false);
	});
});

describe("resolveTeachingStyle & sync", () => {
	it("includes styles in SYNCED_DATA_DIRS and resolves built-in and user styles", () => {
		assert.equal(SYNCED_DATA_DIRS.has("styles"), true);

		const socratic = resolveTeachingStyle("socratic");
		assert.ok(socratic);
		assert.ok(socratic.body.includes(fs.readFileSync(PATHS.teacherPrompt, "utf-8").trim()));

		const custom = teachingStyleStore.createStyle({
			name: "No Base",
			description: "Standalone",
			icon: "GraduationCap",
			base: false,
			body: "Just my instructions.",
		});
		const resolved = resolveTeachingStyle(custom.id);
		assert.equal(resolved?.body, "Just my instructions.");
		assert.equal(resolveTeachingStyle("user-nonexistent"), null);
	});
});

describe("teacher override migration", () => {
	it("no-ops and warns when only teacher mechanics overrides are enabled", () => {
		promptOverrides.writeOverride("teacher/40-jobs.md", "ignored override");
		writeSettingsRecord({ version: 1, agent: { prompts: { "teacher/40-jobs.md": true } } });

		const warns: string[] = [];
		const origWarn = console.warn;
		console.warn = (...args: unknown[]) => warns.push(args.map(String).join(" "));
		try {
			const migrated = migrateTeacherOverridesToStyle();
			assert.equal(migrated, false);
			assert.equal(teachingStyleStore.listStyles().styles.length, 0);
			assert.equal(warns.length, 1);
			assert.match(warns[0]!, /teacher\/40-jobs\.md/);
			assert.match(warns[0]!, /no longer applied; teacher mechanics are fixed/);
		} finally {
			console.warn = origWarn;
		}
	});

	it("creates one Imported style with fixed id, preserves old files, and is idempotent", () => {
		promptOverrides.writeOverride("teacher/10-planning.md", "CUSTOM PLANNING OVERRIDE");
		promptOverrides.writeOverride("teacher/28-predictions.md", "DISABLED OVERRIDE");
		writeSettingsRecord({
			version: 1,
			agent: {
				prompts: {
					"teacher/10-planning.md": true,
					"teacher/28-predictions.md": false,
				},
			},
		});

		const first = migrateTeacherOverridesToStyle();
		assert.equal(first, true);

		const { styles } = teachingStyleStore.listStyles();
		assert.equal(styles.length, 1);
		const imported = styles[0]!;
		assert.equal(imported.id, IMPORTED_TEACHER_STYLE_ID);
		assert.equal(isValidUserStyleId(imported.id), true);
		assert.equal(imported.name, "Imported");
		assert.equal(imported.description, "Your previous teacher prompt edits, converted to a style.");
		assert.equal(imported.icon, "Lightbulb");
		assert.equal(imported.base, true);
		assert.ok(imported.body.includes("CUSTOM PLANNING OVERRIDE"));
		assert.equal(imported.body.includes("DISABLED OVERRIDE"), false);

		// Old override files remain untouched
		assert.equal(promptOverrides.readOverride("teacher/10-planning.md"), "CUSTOM PLANNING OVERRIDE");

		// Second run is a no-op
		const second = migrateTeacherOverridesToStyle();
		assert.equal(second, false);
		assert.equal(teachingStyleStore.listStyles().styles.length, 1);
	});

	it("skips creating Imported style when user-imported-teacher.md already exists without local marker", () => {
		const existing = teachingStyleStore.createStyle({
			name: "Synced Imported",
			description: "From another device",
			icon: "Lightbulb",
			base: true,
			body: "Synced body",
		}, IMPORTED_TEACHER_STYLE_ID);
		assert.equal(existing.id, IMPORTED_TEACHER_STYLE_ID);

		promptOverrides.writeOverride("teacher/10-planning.md", "LOCAL OVERRIDE");
		writeSettingsRecord({ version: 1, agent: { prompts: { "teacher/10-planning.md": true } } });

		const migrated = migrateTeacherOverridesToStyle();
		assert.equal(migrated, false);
		assert.equal(teachingStyleStore.listStyles().styles.length, 1);
		assert.equal(teachingStyleStore.getStyle(IMPORTED_TEACHER_STYLE_ID)?.body, "Synced body");
		assert.equal(fs.existsSync(path.join(PATHS.styles, ".teacher-overrides-migrated")), true);
	});

	it("pure builder returns null when no overrides are enabled", () => {
		const res = buildImportedStyleFromTeacherOverrides({
			socraticFragments: [{ file: "05-method.md", text: "y" }],
			switches: {},
			readOverride: () => "x",
		});
		assert.equal(res, null);
	});
});
