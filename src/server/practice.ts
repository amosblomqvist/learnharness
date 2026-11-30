import * as fs from "node:fs";
import * as path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { PRACTICE_DIR } from "../../config.ts";
import {
	choiceLetter, downloadName, practiceSummary, practiceTex, scoreChoice, totalPoints,
	type InAppAnswer, type PracticeConfig, type PracticeFile, type PracticeProblem, type PracticeResults, type PracticeSet, type PracticeSummary, type QuestionResult, type WorkLocation,
} from "../core/practice.ts";
import { accumulateJobUsage, piUsageToStep, type JobUsage } from "../core/contracts/jobs.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { writePractice, type WriterClaim, type WriterSource } from "../agent/practice/writer.ts";
import { gradeWork, readPage, type PageItem } from "../agent/practice/grader.ts";
import { getHeadless } from "../agent/subagents/headless.ts";
import { openPdfBytes, pdfExtract } from "../agent/subagents/pdf-ops.ts";
import {
	MAX_UPLOAD_BYTES, claimFiles, deletePracticeSet, listPracticeSets, newPracticeId, practiceDir, practiceFilePath,
	readPracticeSet, sniffFileKind, stageUpload, sweepStagedUploads, writePracticeSet,
} from "../store/practice.ts";
import { compileTex } from "./latex.ts";
import { recheckOwnCopies } from "./own-tools.ts";
import { runtimeStatus, type FeatureStage } from "./runtime/setup.ts";
import { jobCost } from "./pricing.ts";
import { stores } from "./stores.ts";

/**
 * Quizzes and exams (Just Learn Things, project 2): generation, typesetting,
 * reading the learner's work and grading. Runs in the server process,
 * single-flight per set; the client polls the set while it works.
 */

export const SCOPE_CHAR_CAP = 60_000;
export const STYLE_CHAR_CAP = 20_000;
export const MAX_WORK_PAGES = 30;
export const MAX_LINKED_CLAIMS = 200;

type Role = "teacher" | "pdfReader";
type Box = { x: number; y: number; width: number; height: number };

/** A work box with a little margin, kept on the page. Pure, for tests. */
export function paddedBox(box: Box, pad = 0.015): Box {
	const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
	return { x, y, width: Math.min(1 - x, box.width + 2 * pad), height: Math.min(1 - y, box.height + 2 * pad) };
}

/** Seams (tests swap them). */
export const practiceDeps = {
	root: () => PRACTICE_DIR,
	engine: (role: Role): PiEngine | undefined => {
		const spec = resolveRoleSpec(role, stores.settingsStore.readSettings());
		return spec ? piEngineForSpec(spec, true) : undefined;
	},
	write: writePractice,
	readPage,
	grade: gradeWork,
	compile: compileTex,
	/** Practice's setup (TeX), as the UI shows it. */
	setup: (): { stage: FeatureStage; percent: number; failure: string | null } => {
		const s = runtimeStatus();
		return { stage: s.stage.practice, percent: s.percent.practice, failure: s.failure.practice };
	},
	/** Why the user's own LaTeX no longer works (re-checked at most once a minute); none when it does. */
	recheck: () => recheckOwnCopies(["latex"]),
	renderPage: async (pdfPath: string, page: number, crop?: Box): Promise<Buffer> => {
		const [out] = await getHeadless().renderPdfPages(pdfPath, [page], crop ? { dpi: 200, crop } : { dpi: 200, fitLongSide: 1700 });
		if (!out) throw new Error(`Couldn't render page ${page}.`);
		return out.png;
	},
	/** Part of a photo, as PNG. */
	cropImage: async (bytes: Buffer, crop: Box): Promise<Buffer> => {
		const { createCanvas, loadImage } = await import("@napi-rs/canvas");
		const img = await loadImage(bytes);
		const sx = Math.round(crop.x * img.width), sy = Math.round(crop.y * img.height);
		const sw = Math.max(1, Math.round(crop.width * img.width)), sh = Math.max(1, Math.round(crop.height * img.height));
		const scale = Math.min(1, 2400 / Math.max(sw, sh));
		const canvas = createCanvas(Math.max(1, Math.round(sw * scale)), Math.max(1, Math.round(sh * scale)));
		canvas.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
		return canvas.toBuffer("image/png");
	},
	pdfPageCount: async (bytes: Uint8Array): Promise<number> => {
		const { doc, task } = await openPdfBytes(new Uint8Array(bytes));
		try { return doc.numPages; } finally { await task.destroy(); }
	},
	pdfText: (pdfPath: string) => pdfExtract(pdfPath, "all"),
	claims: (ids: readonly string[]): WriterClaim[] => {
		const want = new Set(ids);
		const out = new Map<string, WriterClaim>();
		for (const n of stores.graphStore.readNodes()) if (want.has(n.id) && !out.has(n.id)) out.set(n.id, { id: n.id, name: n.name, statement: n.statement });
		return [...out.values()];
	},
};

// Running work, on globalThis: Next dev gives each route its own module copy.
type PracticeGlobal = { running: Map<string, Promise<void>> };
const g = globalThis as typeof globalThis & { __jltPractice?: PracticeGlobal };
const P = (g.__jltPractice ??= { running: new Map() });

const root = () => practiceDeps.root();
const read = (id: string) => readPracticeSet(id, root());
const save = (set: PracticeSet) => writePracticeSet(set, root());

/** Apply a change to the stored set, unless it was deleted meanwhile. */
function update(id: string, change: (set: PracticeSet) => PracticeSet): PracticeSet | null {
	const current = read(id);
	return current ? save(change(current)) : null;
}

function run(id: string, work: () => Promise<void>): void {
	if (P.running.has(id)) return;
	const p = work().finally(() => P.running.delete(id));
	P.running.set(id, p);
}

/** Tests: wait for a set's running work. */
export function practiceIdle(id: string): Promise<void> {
	return P.running.get(id) ?? Promise.resolve();
}

/** A set left mid-run by a restart is failed, so it can be tried again. */
function reconcile(set: PracticeSet): PracticeSet {
	if ((set.status === "generating" || set.status === "grading") && !P.running.has(set.id)) {
		return save({ ...set, status: "failed", progress: undefined, error: { message: "Interrupted. Try again.", during: set.status } });
	}
	return set;
}

export function getPractice(id: string): PracticeSet | null {
	const set = read(id);
	return set ? reconcile(set) : null;
}

export function listPractice(): PracticeSummary[] {
	sweepStagedUploads(undefined, root());
	return listPracticeSets(root()).map((s) => practiceSummary(reconcile(s)));
}

export function practiceCost(set: Pick<PracticeSet, "usage">): number | null {
	let total: number | null = null;
	for (const usage of Object.values(set.usage)) {
		if (!usage) continue;
		const c = jobCost({ usage });
		if (c !== null) total = (total ?? 0) + c;
	}
	return total;
}

// ─── Uploads ───────────────────────────────────────────────────────────────

export class PracticeInputError extends Error {}
/** TeX isn't ready: no set is made and no model is called. */
export class PracticeSetupError extends Error {}

/** Why a set can't be made yet: TeX is still being set up or its setup failed (unsupported and
 *  skipped machines have no setup to wait for). */
function setupProblem(): string | null {
	const { stage, percent, failure } = practiceDeps.setup();
	if (stage === "ready" || stage === "unavailable") return null;
	return stage === "failed" && failure ? failure : `LaTeX is still being set up (${Math.min(99, percent)}%). Try again in a minute.`;
}

export async function stagePracticeUpload(name: string, bytes: Uint8Array): Promise<PracticeFile> {
	if (bytes.byteLength === 0) throw new PracticeInputError("That file is empty.");
	if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new PracticeInputError("That file is over 40 MB.");
	const kind = sniffFileKind(name, bytes);
	if (!kind) throw new PracticeInputError("Use a PDF, a PNG or JPEG photo, or a text file (.txt, .md, .tex).");
	let pages = 1;
	if (kind === "pdf") {
		try { pages = await practiceDeps.pdfPageCount(bytes); } catch { throw new PracticeInputError("That PDF couldn't be opened."); }
	}
	return stageUpload(name, bytes, kind, pages, root());
}

// ─── Create and generate ───────────────────────────────────────────────────

function provisionalTitle(config: PracticeConfig): string {
	const subject = config.topics[0]?.label ?? config.scope[0]?.name.replace(/\.[a-z]+$/i, "") ?? "Practice";
	return `${config.kind === "exam" ? "Practice exam" : "Quiz"}: ${subject}`;
}

export function createPractice(config: PracticeConfig): PracticeSet {
	const problem = setupProblem();
	if (problem) throw new PracticeSetupError(problem);
	const id = newPracticeId();
	const now = new Date().toISOString();
	const scope = claimFiles(id, config.scope.filter((f) => f.kind !== "image"), root());
	const style = config.style && config.style.kind !== "image" ? claimFiles(id, [config.style], root())[0] ?? null : null;
	const set = save({
		version: 1, id, title: provisionalTitle(config), kind: config.kind, createdAt: now, updatedAt: now,
		config: { ...config, scope, style }, status: "generating", progress: "Writing problems", problems: [], usage: {},
	});
	run(id, () => generate(id));
	return set;
}

/** Retake similar: the same settings, different problems. */
export function retakePractice(id: string): PracticeSet | null {
	const set = read(id);
	if (!set) return null;
	const avoid = [...(set.config.avoid ?? []), ...set.problems.map((p) => p.title)].slice(-60);
	const files = (list: PracticeFile[]) => list.map((f) => copyFileTo(set.id, f)).filter((f): f is PracticeFile => f !== null);
	return createPractice({ ...set.config, avoid, scope: files(set.config.scope), style: set.config.style ? files([set.config.style])[0] ?? null : null });
}

/** Re-stage one of a set's files so a new set can claim its own copy. */
function copyFileTo(fromSet: string, file: PracticeFile): PracticeFile | null {
	const from = practiceFilePath(file, fromSet, root());
	if (!from) return null;
	return stageUpload(file.name, fs.readFileSync(from), file.kind, file.pages, root());
}

const onUsage = (id: string, phase: keyof PracticeSet["usage"]) => (usage: Usage, model: string) => {
	update(id, (s) => ({
		...s,
		usage: { ...s.usage, [phase]: accumulateJobUsage(s.usage[phase] as JobUsage | undefined, model, piUsageToStep(usage)) },
		models: { ...s.models, [phase]: model },
	}));
};

function capTexts(sources: WriterSource[], cap: number): WriterSource[] {
	const per = Math.floor(cap / Math.max(1, sources.length));
	return sources.map((s) => ({ name: s.name, text: s.text.length > per ? `${s.text.slice(0, per)}\n[…the rest is cut for length]` : s.text }));
}

async function fileText(setId: string, file: PracticeFile): Promise<string> {
	const p = practiceFilePath(file, setId, root());
	if (!p) return "";
	if (file.kind === "text") return fs.readFileSync(p, "utf8");
	if (file.kind === "pdf") return practiceDeps.pdfText(p);
	return "";
}

function fail(id: string, during: "generating" | "grading", error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	update(id, (s) => ({ ...s, status: "failed", progress: undefined, error: { message, during } }));
}

const NO_MAIN = "Set a Main model in Settings → Models.";

async function generate(id: string): Promise<void> {
	try {
		const set = read(id);
		if (!set) return;
		const broken = await practiceDeps.recheck();
		if (broken.length) throw new Error(broken.join("\n"));
		const engine = practiceDeps.engine("teacher");
		if (!engine) throw new Error(NO_MAIN);
		const config = set.config;
		const claims = practiceDeps.claims(config.topics.flatMap((t) => t.claimIds)).slice(0, MAX_LINKED_CLAIMS);
		const scope = capTexts(await Promise.all(config.scope.map(async (f) => ({ name: f.name, text: await fileText(id, f) }))), SCOPE_CHAR_CAP);
		const style = config.style ? capTexts([{ name: config.style.name, text: await fileText(id, config.style) }], STYLE_CHAR_CAP)[0]! : null;
		const input = { config, claims, scope, style };
		let written = await practiceDeps.write({ ...input, engine, onStep: onUsage(id, "write") });
		const dir = practiceDir(id, root());
		for (let attempt = 0; ; attempt++) {
			if (!update(id, (s) => ({ ...s, title: written.title, problems: written.problems, progress: "Typesetting" }))) return;
			fs.writeFileSync(path.join(dir, "set.tex"), practiceTex({ title: written.title, kind: config.kind, config, problems: written.problems }));
			const compiled = await practiceDeps.compile(dir, "set");
			if (compiled.ok) break;
			if (attempt >= 1 || compiled.log === "") throw new Error(`Couldn't typeset the PDF: ${compiled.error.split("\n")[0]}`);
			update(id, (s) => ({ ...s, progress: "Fixing the typesetting" }));
			written = await practiceDeps.write({ ...input, engine, repair: { title: written.title, problems: written.problems, error: compiled.error }, onStep: onUsage(id, "write") });
		}
		update(id, (s) => ({ ...s, status: "ready", progress: undefined, error: undefined }));
	} catch (error) {
		fail(id, "generating", error);
	}
}

// ─── Exam timer, rename, delete ────────────────────────────────────────────

export function startPracticeTimer(id: string): PracticeSet | null {
	return update(id, (s) => (s.kind === "exam" && s.config.timeLimitMin && !s.startedAt && s.status === "ready" ? { ...s, startedAt: new Date().toISOString() } : s));
}

export function renamePractice(id: string, title: string): PracticeSet | null {
	const t = title.trim().slice(0, 200);
	return t ? update(id, (s) => ({ ...s, title: t })) : null;
}

export function deletePractice(id: string): boolean {
	return deletePracticeSet(id, root());
}

// ─── Hand in and grade ─────────────────────────────────────────────────────

export function submitPracticeWork(id: string, files: readonly PracticeFile[]): PracticeSet {
	const set = read(id);
	if (!set) throw new PracticeInputError("That practice set is gone.");
	if (P.running.has(id)) throw new PracticeInputError("It's still working. Wait for it to finish.");
	if (set.problems.length === 0) throw new PracticeInputError("There are no problems to grade yet.");
	const claimed = claimFiles(id, files, root());
	if (claimed.length === 0) throw new PracticeInputError("Add your work first.");
	const pages = claimed.reduce((n, f) => n + (f.kind === "pdf" ? f.pages : f.kind === "image" ? 1 : 0), 0);
	if (pages === 0) throw new PracticeInputError("Upload your work as a PDF or photos.");
	if (pages > MAX_WORK_PAGES) throw new PracticeInputError(`That's ${pages} pages; the most it reads is ${MAX_WORK_PAGES}.`);
	fs.rmSync(path.join(practiceDir(id, root()), "pages"), { recursive: true, force: true });
	const next = save({ ...set, status: "grading", progress: "Reading your work", error: undefined, results: undefined, submission: { files: claimed, at: new Date().toISOString() }, usage: { write: set.usage.write } });
	run(id, () => grade(id));
	return next;
}

export function submitPracticeAnswers(id: string, raw: unknown): PracticeSet {
	const set = read(id);
	if (!set) throw new PracticeInputError("That practice set is gone.");
	if (P.running.has(id)) throw new PracticeInputError("It's still working. Wait for it to finish.");
	const answers: Record<string, InAppAnswer> = {};
	const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	for (const p of set.problems) {
		const a = given[String(p.n)] as InAppAnswer | undefined;
		if (!a || typeof a !== "object") continue;
		const choices = Array.isArray(a.choices) ? a.choices.filter((c) => Number.isInteger(c) && c >= 0 && c < (p.choices?.length ?? 0)) : undefined;
		const text = typeof a.text === "string" ? a.text.slice(0, 20_000) : undefined;
		answers[String(p.n)] = { ...(choices ? { choices } : {}), ...(text ? { text } : {}) };
	}
	const next = save({ ...set, status: "grading", progress: "Grading", error: undefined, results: undefined, submission: { answers, at: new Date().toISOString() }, usage: { write: set.usage.write } });
	run(id, () => grade(id));
	return next;
}

/** Try the failed run again. */
export function retryPractice(id: string): PracticeSet | null {
	const set = getPractice(id);
	if (!set || set.status !== "failed" || P.running.has(id)) return set;
	if (set.error?.during === "grading" && set.submission) {
		const next = save({ ...set, status: "grading", progress: "Reading your work", error: undefined });
		run(id, () => grade(id));
		return next;
	}
	const problem = setupProblem();
	if (problem) throw new PracticeSetupError(problem);
	const next = save({ ...set, status: "generating", progress: "Writing problems", error: undefined, problems: [], usage: {} });
	run(id, () => generate(id));
	return next;
}

const PAGE_CACHE = "pages";

/** A page of the learner's work as an image: PDFs are rendered (and cached), photos served as they are. */
export async function practicePageImage(id: string, fileIndex: number, page: number): Promise<{ bytes: Buffer; mimeType: string } | null> {
	return pageImage(id, fileIndex, page);
}

/** Where the grader found a problem's work, cropped from its page. */
export async function practiceWorkImage(id: string, n: number): Promise<{ bytes: Buffer; mimeType: string } | null> {
	const where = read(id)?.results?.questions.find((q) => q.n === n)?.where;
	if (!where) return null;
	// The key carries the box, so a regrade that moves it never serves a stale crop.
	const box = where.box ? paddedBox(where.box) : undefined;
	return pageImage(id, where.file, where.page, box, box ? `q${n}-${[box.x, box.y, box.width, box.height].map((v) => Math.round(v * 1000)).join("-")}` : undefined);
}

async function pageImage(id: string, fileIndex: number, page: number, crop?: Box, cropKey?: string): Promise<{ bytes: Buffer; mimeType: string } | null> {
	const set = read(id);
	const sub = set?.submission;
	if (!set || !sub || !("files" in sub)) return null;
	const file = sub.files[fileIndex];
	if (!file || page < 1 || page > file.pages) return null;
	const source = practiceFilePath(file, id, root());
	if (!source) return null;
	const cached = path.join(practiceDir(id, root()), PAGE_CACHE, `${fileIndex}-${page}${cropKey ? `-${cropKey}` : ""}.png`);
	if (fs.existsSync(cached)) return { bytes: fs.readFileSync(cached), mimeType: "image/png" };
	if (file.kind === "image") {
		const bytes = fs.readFileSync(source);
		if (!crop) return { bytes, mimeType: bytes[0] === 0x89 ? "image/png" : "image/jpeg" };
		const png = await practiceDeps.cropImage(bytes, crop);
		fs.mkdirSync(path.dirname(cached), { recursive: true });
		fs.writeFileSync(cached, png);
		return { bytes: png, mimeType: "image/png" };
	}
	if (file.kind !== "pdf") return null;
	const png = await practiceDeps.renderPage(source, page, crop);
	fs.mkdirSync(path.dirname(cached), { recursive: true });
	fs.writeFileSync(cached, png);
	return { bytes: png, mimeType: "image/png" };
}

function choiceWork(p: PracticeProblem, a: InAppAnswer | undefined): string {
	const picked = a?.choices ?? [];
	return picked.length ? `Chose ${picked.map(choiceLetter).join(", ")}` : "";
}

async function grade(id: string): Promise<void> {
	const started = Date.now();
	try {
		const set = read(id);
		if (!set?.submission) return;
		const sub = set.submission;
		const work = new Map<number, string[]>();
		const where = new Map<number, WorkLocation>();
		const local = new Map<number, number>(); // locally scored (typed choices)

		if ("files" in sub) {
			const vision = practiceDeps.engine("pdfReader");
			if (!vision) throw new Error("Set a Vision model in Settings → Models to grade uploaded work.");
			if (!vision.model.input.includes("image")) throw new Error("Your Vision model can't read images. Pick one that can in Settings → Models.");
			const pages = sub.files.flatMap((f, file) => (f.kind === "pdf" || f.kind === "image" ? Array.from({ length: f.pages }, (_, i) => ({ file, page: i + 1 })) : []));
			for (const [i, at] of pages.entries()) {
				if (!update(id, (s) => ({ ...s, progress: `Reading page ${i + 1} of ${pages.length}` }))) return;
				const image = await pageImage(id, at.file, at.page);
				if (!image) continue;
				const items: PageItem[] = await practiceDeps.readPage({
					problems: set.problems, image: { data: image.bytes.toString("base64"), mimeType: image.mimeType },
					label: `page ${i + 1} of ${pages.length}`, engine: vision, onStep: onUsage(id, "read"),
				});
				for (const item of items) {
					work.set(item.problem, [...(work.get(item.problem) ?? []), item.text]);
					if (!where.has(item.problem)) where.set(item.problem, { file: at.file, page: at.page, box: item.box });
				}
			}
		} else {
			for (const p of set.problems) {
				const a = sub.answers[String(p.n)];
				if (p.type === "mc" || p.type === "multi") {
					local.set(p.n, scoreChoice(p, a?.choices ?? []));
					const w = choiceWork(p, a);
					if (w) work.set(p.n, [w]);
				} else if (a?.text?.trim()) {
					work.set(p.n, [a.text.trim()]);
				}
			}
		}

		const toGrade = set.problems.filter((p) => !local.has(p.n));
		const grades = new Map<number, { score: number; wrong?: string; missedStep?: number }>();
		if (toGrade.length > 0) {
			if (!update(id, (s) => ({ ...s, progress: "Grading" }))) return;
			const engine = practiceDeps.engine("teacher");
			if (!engine) throw new Error(NO_MAIN);
			const out = await practiceDeps.grade({ items: toGrade.map((p) => ({ problem: p, work: (work.get(p.n) ?? []).join("\n\n") })), engine, onStep: onUsage(id, "grade") });
			for (const g of out) grades.set(g.problem, g);
		}

		const questions: QuestionResult[] = set.problems.map((p) => {
			const w = (work.get(p.n) ?? []).join("\n\n");
			const base = { n: p.n, points: p.points, ...(w ? { work: w } : {}), ...(where.has(p.n) ? { where: where.get(p.n) } : {}) };
			if (local.has(p.n)) {
				const score = local.get(p.n)!;
				const right = (p.answer.choices ?? []).map(choiceLetter).join(", ");
				return { ...base, score, ...(score < p.points ? { wrong: w ? `The right ${p.type === "mc" ? "answer is" : "answers are"} ${right}.` : "No answer given." } : {}) };
			}
			const g = grades.get(p.n);
			return { ...base, score: g?.score ?? 0, ...(g?.wrong ? { wrong: g.wrong } : !g ? { wrong: "No work found for this problem." } : {}), ...(g?.missedStep ? { missedStep: g.missedStep } : {}) };
		});
		const results: PracticeResults = {
			score: questions.reduce((s, q) => s + q.score, 0),
			total: totalPoints(set.problems),
			gradedAt: new Date().toISOString(),
			seconds: Math.round((Date.now() - started) / 1000),
			questions,
		};
		update(id, (s) => ({ ...s, status: "graded", progress: undefined, error: undefined, results }));
	} catch (error) {
		fail(id, "grading", error);
	}
}

/** The set's PDF or .tex as a response. */
export function practiceDownload(id: string, ext: "pdf" | "tex", attachment: boolean): Response {
	const set = read(id);
	const file = set ? path.join(practiceDir(id, root()), `set.${ext}`) : null;
	if (!set || !file || !fs.existsSync(file)) return Response.json({ error: "Not found." }, { status: 404 });
	const name = downloadName(set.title, ext);
	return new Response(new Uint8Array(fs.readFileSync(file)), {
		headers: {
			"Content-Type": ext === "pdf" ? "application/pdf" : "application/x-tex; charset=utf-8",
			"Content-Disposition": `${attachment ? "attachment" : "inline"}; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
			"Cache-Control": "no-store",
		},
	});
}

/** Spend on quizzes and exams for Settings → Usage: each set's cost (null
 *  when unpriced, like Claude Code) and tokens, dated by its last activity. */
export function practiceUsage(): { id: string; title: string; at: string; cost: number | null; tokens: number }[] {
	return listPracticeSets(root()).map((s) => {
		let tokens = 0;
		for (const u of Object.values(s.usage)) if (u) tokens += (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
		return { id: s.id, title: s.title, at: s.updatedAt, cost: practiceCost(s), tokens };
	});
}
