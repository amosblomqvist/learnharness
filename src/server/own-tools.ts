import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { emit } from "../core/events.ts";
import { TOOL_ITEMS, type ToolItem, type ToolsSettings } from "../core/settings.ts";
import { readSettings, writeSettings } from "../store/settings.ts";
import type { PieceId } from "./runtime/manifest.ts";
import { runtimeEnv, runtimePaths, runtimeSupported, type RuntimePaths } from "./runtime/paths.ts";
import { PINS } from "./runtime/pins.ts";
import { hfSnapshot, installerEnv } from "./runtime/pieces/common.ts";
import type { Feature } from "./runtime/setup.ts";
import { installRoot, killTree } from "./video-sandbox.ts";

// The sandbox opens exactly the install roots ownCopyRoots() derives from the saved items.

export { TOOL_ITEMS, type ToolItem } from "../core/settings.ts";

export const TOOL_LABELS: Record<ToolItem, string> = {
	latex: "LaTeX",
	videoPython: "Video Python",
	ffmpeg: "ffmpeg",
	voiceModel: "Voice model",
	dictationPython: "Dictation Python",
	dictationModel: "Dictation model",
	clonePython: "Voice clone Python",
	cloneModel: "Voice clone model",
};

export const TOOL_PIECES: Record<ToolItem, PieceId> = {
	latex: "tex",
	videoPython: "video-env",
	ffmpeg: "ffmpeg",
	voiceModel: "kokoro",
	dictationPython: "whisper-env",
	dictationModel: "whisper-model",
	clonePython: "zonos-env",
	cloneModel: "zonos-model",
};

// LaTeX belongs to practice's TeX download, which videos use too.
export const TOOL_FEATURES: Record<ToolItem, Feature> = {
	latex: "practice",
	videoPython: "videos",
	ffmpeg: "videos",
	voiceModel: "videos",
	dictationPython: "dictation",
	dictationModel: "dictation",
	clonePython: "voice",
	cloneModel: "voice",
};

export const VIDEO_ITEMS: ToolItem[] = ["latex", "videoPython", "ffmpeg", "voiceModel"];

export type CheckResult = { ok: true } | { ok: false; problem: string };

// Only where setup runs; elsewhere saved copies are ignored and none can be saved.
export const ownCopiesActive = (): boolean => runtimeSupported() && !process.env.CI;

const CHECK_TIMEOUT_MS = 180_000;
const MAX_SCAN_ENTRIES = 500_000;

export const noLongerWorks = (item: ToolItem, problem: string) => `Your ${TOOL_LABELS[item]} no longer works: ${problem}`;

// en_core_web_sm: misaki pip-installs it on first use when missing, which must never happen to the user's env.
const VIDEO_MODULES = ["manim", "kokoro", "pydub", "soundfile", "fitz", "pptx", "en_core_web_sm"];
const DICTATION_MODULES = ["mlx_whisper"];
// mlx-whisper times the words the voice speaks.
const CLONE_MODULES = ["zonos3_mlx", "mlx_whisper"];
const TEX_PROGRAMS = ["latex", "dvisvgm", "kpsewhich", "latexmk"];
const SANDBOXED_TEX = ["latex", "dvisvgm", "kpsewhich"];
const MAX_OUTPUT = 16 * 1024 * 1024;
const RECHECK_MS = 60_000;

// -I: import nothing from the interpreter's folder or the user's site.
const PROBE = [
	"import importlib, json, sys",
	"bad = []",
	"for m in sys.argv[1:]:",
	"    try: importlib.import_module(m)",
	"    except Exception: bad.append(m)",
	"try:",
	"    import espeakng_loader; espeak = espeakng_loader.get_data_path()",
	"except Exception: espeak = None",
	"print(json.dumps({'bad': bad, 'prefix': sys.prefix, 'base': sys.base_prefix, 'espeak': espeak}))",
].join("\n");

type Probe = { bad: string[]; prefix: string; base: string; espeak: string | null };

type Checked = { at: number; result: CheckResult; roots: string[]; espeak: string | null };

const fail = (problem: string): Checked => ({ at: Date.now(), result: { ok: false, problem }, roots: [], espeak: null });
const pass = (roots: string[] = [], espeak: string | null = null): Checked => ({ at: Date.now(), result: { ok: true }, roots, espeak });

const isFile = (p: string, executable: boolean): boolean => {
	try {
		const st = fs.statSync(p);
		return st.isFile() && (!executable || (st.mode & 0o111) !== 0);
	} catch {
		return false;
	}
};
const isDir = (p: string): boolean => {
	try { return fs.statSync(p).isDirectory(); } catch { return false; }
};
const real = (p: string): string => fs.realpathSync.native(p);

// Runs in an empty temp folder and its own process group, killed whole on timeout.
function run(cmd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
	return new Promise((resolve) => {
		const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-check-"));
		let stdout = "";
		let done = false;
		let timer: NodeJS.Timeout | undefined;
		const finish = (ok: boolean) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			fs.rmSync(cwd, { recursive: true, force: true });
			resolve({ ok, stdout });
		};
		const child = spawn(/* turbopackIgnore: true */ cmd, args, { cwd, env: installerEnv(process.env, runtimePaths()), stdio: ["ignore", "pipe", "ignore"], detached: true });
		child.stdout.setEncoding("utf8").on("data", (c: string) => { if (stdout.length < MAX_OUTPUT) stdout += c; });
		timer = setTimeout(() => { killTree(child); finish(false); }, CHECK_TIMEOUT_MS);
		child.on("error", () => finish(false));
		child.on("close", (code) => finish(code === 0));
	});
}

async function probe(python: string, modules: string[]): Promise<Probe | null> {
	const r = await run(python, ["-I", "-c", PROBE, ...modules]);
	const last = r.stdout.trim().split("\n").at(-1) ?? "";
	try {
		const v = JSON.parse(last) as Partial<Probe>;
		if (!Array.isArray(v.bad) || typeof v.prefix !== "string" || typeof v.base !== "string") return null;
		return { bad: v.bad.map(String), prefix: v.prefix, base: v.base, espeak: typeof v.espeak === "string" ? v.espeak : null };
	} catch {
		return null;
	}
}

function sandboxRoots(roots: string[]): { roots: string[] } | { problem: string } {
	const out = new Set<string>();
	for (const r of roots) {
		try {
			out.add(installRoot(r));
		} catch (error) {
			return { problem: error instanceof Error ? error.message : String(error) };
		}
	}
	return { roots: [...out] };
}

// Above its bin/ (TeX: above bin/<arch>/).
function prefixOf(program: string): string {
	const dir = path.dirname(real(program));
	if (path.basename(path.dirname(dir)) === "bin") return path.dirname(path.dirname(dir));
	return path.basename(dir) === "bin" ? path.dirname(dir) : dir;
}

async function checkLatex(folder: string): Promise<Checked> {
	if (!isDir(folder)) return fail("not found");
	const missing = TEX_PROGRAMS.filter((n) => !isFile(path.join(folder, n), true));
	if (missing.length) return fail(`missing ${missing.join(", ")}`);
	const r = sandboxRoots(SANDBOXED_TEX.map((n) => prefixOf(path.join(folder, n))));
	return "problem" in r ? fail(r.problem) : pass(r.roots);
}

async function checkPython(python: string, modules: string[], sandboxed: boolean): Promise<Checked> {
	if (!isFile(python, true)) return fail("not found");
	const p = await probe(python, modules);
	if (!p) return fail(`can't import ${modules.join(", ")}`);
	const bad = modules.filter((m) => p.bad.includes(m));
	if (bad.length) return fail(`can't import ${bad.join(", ")}`);
	if (!sandboxed) return pass();
	if (!isDir(p.prefix) || !isDir(p.base)) return fail("not found");
	// Check its own folders first, so nothing the sandbox wouldn't open is ever read.
	const own = sandboxRoots([p.prefix, p.base]);
	if ("problem" in own) return fail(own.problem);
	const prefixes = own.roots;
	// Compiled modules may load libraries from elsewhere (Homebrew's ssl, pycairo's cairo), so the
	// sandbox opens those prefixes too. A partial scan would miss some, so it is all or fail.
	const framework = path.join(prefixes.at(-1)!, "Python");
	const native = [real(python), ...(isFile(framework, false) ? [framework] : [])];
	let budget = MAX_SCAN_ENTRIES;
	for (const d of prefixes) {
		const scan = await nativeFiles(path.join(d, "lib"), budget);
		if (!scan) return fail("too many files to check");
		native.push(...scan.files);
		budget -= scan.seen;
	}
	const libs = await linkedLibraries(native, prefixes);
	const r = sandboxRoots(libs.map(libraryPrefix));
	return "problem" in r ? fail(r.problem) : pass([...new Set([...prefixes, ...r.roots])], p.espeak);
}

const FILTER = (name: string) => new RegExp(`^\\s*\\S+\\s+${name}\\s`, "m");

async function checkFfmpeg(ffmpeg: string): Promise<Checked> {
	if (!isFile(ffmpeg, true)) return fail("not found");
	const filters = await run(ffmpeg, ["-hide_banner", "-filters"]);
	if (!filters.ok) return fail("not found");
	if (!FILTER("ass").test(filters.stdout) || !FILTER("subtitles").test(filters.stdout)) return fail("no caption support (libass)");
	const ffprobe = path.join(path.dirname(ffmpeg), "ffprobe");
	if (!isFile(ffprobe, true)) return fail("missing ffprobe");
	const programs = [real(ffmpeg), real(ffprobe)];
	const libs = await linkedLibraries(programs, []);
	const r = sandboxRoots([...programs.map(prefixOf), ...libs.map(libraryPrefix)]);
	return "problem" in r ? fail(r.problem) : pass(r.roots);
}

function checkFolder(folder: string, wants: { name: string; any?: string[]; dir?: boolean }[]): Checked {
	if (!isDir(folder)) return fail("not found");
	const has = (n: string, dir?: boolean) => (dir ? isDir(path.join(folder, n)) : isFile(path.join(folder, n), false));
	const missing = wants.filter((w) => !(w.any ?? [w.name]).some((n) => has(n, w.dir))).map((w) => (w.dir ? `${w.name}/` : w.name));
	return missing.length ? fail(`missing ${missing.join(", ")}`) : pass();
}

async function inspect(item: ToolItem, p: string): Promise<Checked> {
	if (!path.isAbsolute(p)) return fail("not found");
	switch (item) {
		case "latex": return checkLatex(p);
		case "videoPython": return checkPython(p, VIDEO_MODULES, true);
		case "ffmpeg": return checkFfmpeg(p);
		case "voiceModel": return checkFolder(p, [{ name: "config.json" }, { name: "kokoro-v1_0.pth" }, { name: "voices", dir: true }]);
		case "dictationPython": return checkPython(p, DICTATION_MODULES, false);
		case "dictationModel": return checkFolder(p, [{ name: "config.json" }, { name: "weights.safetensors", any: ["weights.safetensors", "weights.npz"] }]);
		case "clonePython": return checkPython(p, CLONE_MODULES, false);
		case "cloneModel": return checkFolder(p, [{ name: "backbone-ptq.gguf" }, { name: "spk-encoder.gguf" }, { name: "zac-keep2.gguf" }]);
	}
}

let otoolOk: Promise<boolean> | null = null;
// Without the Command Line Tools, /usr/bin/otool only offers to install them.
function hasOtool(): Promise<boolean> {
	otoolOk ??= new Promise((resolve) => execFile("/usr/bin/xcode-select", ["-p"], (error) => resolve(!error && fs.existsSync("/usr/bin/otool"))));
	return otoolOk;
}

const MAX_LIBRARIES = 1000;

// Never follows folder links; null past maxEntries.
async function nativeFiles(dir: string, maxEntries: number): Promise<{ files: string[]; seen: number } | null> {
	const files: string[] = [];
	let seen = 0;
	const walk = async (folder: string): Promise<boolean> => {
		let entries: fs.Dirent[];
		try { entries = await fs.promises.readdir(folder, { withFileTypes: true }); } catch { return true; }
		for (const e of entries) {
			if (++seen > maxEntries) return false;
			const p = path.join(folder, e.name);
			if (e.isDirectory()) { if (!(await walk(p))) return false; }
			else if (e.isFile() && /\.(so|dylib)$/.test(e.name)) files.push(p);
		}
		return true;
	};
	return (await walk(dir)) ? { files, seen } : null;
}

// @rpath dependencies are not followed: wheels and static builds keep those beside themselves.
async function linkedLibraries(files: string[], inside: string[]): Promise<string[]> {
	if (process.platform !== "darwin" || files.length === 0 || !(await hasOtool())) return [];
	const within = (p: string) => inside.some((d) => p === d || p.startsWith(`${d}/`));
	const seen = new Set<string>(files);
	const found: string[] = [];
	const queue = [...files];
	while (queue.length > 0 && found.length < MAX_LIBRARIES) {
		const batch = queue.splice(0, 200);
		const r = await run("/usr/bin/otool", ["-L", ...batch]);
		let current = "";
		for (const line of r.stdout.split("\n")) {
			const header = /^(\S.*?)(?: \(architecture \S+\))?:$/.exec(line);
			if (header) { current = header[1]!; continue; }
			let lib = /^\s+(\S.*?) \(compatibility version/.exec(line)?.[1];
			if (!lib || !current) continue;
			if (lib.startsWith("@loader_path/") || lib.startsWith("@executable_path/")) lib = path.join(path.dirname(current), lib.slice(lib.indexOf("/") + 1));
			if (!path.isAbsolute(lib) || lib.startsWith("/usr/lib/") || lib.startsWith("/System/")) continue;
			let file: string;
			try { file = real(lib); } catch { continue; }
			if (seen.has(file) || within(file)) continue;
			seen.add(file);
			found.push(file);
			queue.push(file);
		}
	}
	return found;
}

function libraryPrefix(lib: string): string {
	const dir = path.dirname(lib);
	return path.basename(dir) === "lib" ? path.dirname(dir) : dir;
}

type OwnGlobal = { checked: Map<string, Checked>; pending: Map<string, Promise<Checked>> };
const g = globalThis as typeof globalThis & { __jltOwnTools?: OwnGlobal };
const O = (g.__jltOwnTools ??= { checked: new Map(), pending: new Map() });
const key = (item: ToolItem, p: string) => `${item}\0${p}`;

export async function checkOwnCopy(item: ToolItem, p: string): Promise<CheckResult> {
	return (await checkNow(item, p)).result;
}

function checkNow(item: ToolItem, p: string): Promise<Checked> {
	const k = key(item, p);
	const running = O.pending.get(k);
	if (running) return running;
	const before = O.checked.get(k)?.result;
	const promise = inspect(item, p)
		.catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
		.then((c) => {
			O.checked.set(k, c);
			if (JSON.stringify(before) !== JSON.stringify(c.result)) emit("runtime-changed", {});
			return c;
		})
		.finally(() => O.pending.delete(k));
	O.pending.set(k, promise);
	return promise;
}

export function savedTools(): ToolsSettings {
	return ownCopiesActive() ? (readSettings()?.tools ?? {}) : {};
}

function savedChecks(items: readonly ToolItem[] = TOOL_ITEMS): { item: ToolItem; path: string; checked?: Checked }[] {
	const saved = savedTools();
	return items.flatMap((item) => {
		const p = saved[item];
		return p ? [{ item, path: p, checked: O.checked.get(key(item, p)) }] : [];
	});
}

// null: passed or not checked yet. Unchecked copies are checked in the background.
export function ownPieces(): Map<PieceId, string | null> {
	const out = new Map<PieceId, string | null>();
	for (const { item, path: p, checked } of savedChecks()) {
		if (!checked || checked.at === 0) void checkNow(item, p);
		out.set(TOOL_PIECES[item], checked && !checked.result.ok ? noLongerWorks(item, checked.result.problem) : null);
	}
	return out;
}

export async function recheckOwnCopies(items: readonly ToolItem[] = TOOL_ITEMS): Promise<string[]> {
	const results = await Promise.all(savedChecks(items).map(async ({ item, path: p, checked }) => {
		const c = checked && Date.now() - checked.at < RECHECK_MS ? checked : await checkNow(item, p);
		return c.result.ok ? null : noLongerWorks(item, c.result.problem);
	}));
	return results.filter((r): r is string => r !== null);
}

export async function ownCopyResults(): Promise<Partial<Record<ToolItem, { path: string; result: CheckResult }>>> {
	const out: Partial<Record<ToolItem, { path: string; result: CheckResult }>> = {};
	await Promise.all(savedChecks().map(async ({ item, path: p, checked }) => {
		out[item] = { path: p, result: (checked && checked.at !== 0 ? checked : await checkNow(item, p)).result };
	}));
	return out;
}

// The last results stand until the new ones land.
export function forgetOwnChecks(): void {
	for (const c of O.checked.values()) c.at = 0;
}

export async function refreshOwnChecks(): Promise<void> {
	forgetOwnChecks();
	await Promise.all(savedChecks().map(({ item, path: p }) => checkNow(item, p)));
}

// Only copies whose last check passed; the roots come from the check, never computed here.
export function ownCopyRoots(): string[] {
	const roots = savedChecks(["latex", "videoPython", "ffmpeg"]).flatMap(({ checked }) => (checked?.result.ok ? checked.roots : []));
	return [...new Set(roots)];
}

// Realpath'd: the sandbox sees real paths.
export function ownBins(): string[] {
	const saved = savedTools();
	const out: string[] = [];
	const dirOf = (program: string) => {
		try { out.push(path.dirname(real(program))); } catch { /* gone: the re-check says so */ }
	};
	if (saved.latex) dirOf(path.join(saved.latex, "latex"));
	if (saved.ffmpeg) dirOf(saved.ffmpeg);
	return [...new Set(out)];
}

export function ownSandbox(): { allowRoots: string[]; bins: string[] } {
	return { allowRoots: ownCopyRoots(), bins: ownBins() };
}

export function ownEspeakData(): string | null {
	return savedChecks(["videoPython"])[0]?.checked?.espeak ?? null;
}

export type ToolPaths = {
	latexBin: string;
	videoPython: string;
	ffmpeg: string;
	ffprobe: string;
	voiceModel: string;
	dictationPython: string;
	dictationModel: string;
	zonosPython: string;
	// A folder with backbone-ptq.gguf, spk-encoder.gguf and zac-keep2.gguf.
	zonosModel: string;
	own: Record<ToolItem, boolean>;
};

// Every caller looks tools up here.
export function toolPaths(p: RuntimePaths = runtimePaths()): ToolPaths {
	const saved = savedTools();
	return {
		latexBin: saved.latex ?? p.texBin,
		videoPython: saved.videoPython ?? p.videoPython,
		ffmpeg: saved.ffmpeg ?? p.ffmpeg,
		ffprobe: saved.ffmpeg ? path.join(path.dirname(saved.ffmpeg), "ffprobe") : p.ffprobe,
		voiceModel: saved.voiceModel ?? hfSnapshot(p, PINS.kokoro),
		dictationPython: saved.dictationPython ?? p.whisperPython,
		dictationModel: saved.dictationModel ?? hfSnapshot(p, PINS.whisper.model),
		zonosPython: saved.clonePython ?? p.zonosPython,
		zonosModel: saved.cloneModel ?? p.zonosModel,
		own: Object.fromEntries(TOOL_ITEMS.map((i) => [i, saved[i] !== undefined])) as Record<ToolItem, boolean>,
	};
}

// Your LaTeX keeps its generated files (formats, font maps) in its own runtime folder, never the downloaded TeX's.
export function toolEnv(base: NodeJS.ProcessEnv, p: RuntimePaths = runtimePaths()): NodeJS.ProcessEnv {
	const env = runtimeEnv(base, p);
	const bins = ownBins();
	if (bins.length) env.PATH = [...bins, env.PATH].filter(Boolean).join(path.delimiter);
	if (savedTools().latex) {
		env.TEXMFVAR = path.join(p.cache, "own-tex", "texmf-var");
		env.TEXMFCONFIG = path.join(p.cache, "own-tex", "texmf-config");
	}
	return env;
}

export async function saveOwnCopy(item: ToolItem, p: string): Promise<CheckResult> {
	const result = await checkOwnCopy(item, p);
	if (result.ok) {
		const record = readSettings() ?? { version: 1 };
		writeSettings({ ...record, tools: { ...record.tools, [item]: p } });
		emit("runtime-changed", {});
	}
	return result;
}

export function forgetOwnCopy(item: ToolItem): void {
	const record = readSettings() ?? { version: 1 };
	if (!record.tools?.[item]) return;
	const tools = { ...record.tools };
	delete tools[item];
	writeSettings({ ...record, tools });
	emit("runtime-changed", {});
}

// A temp Hugging Face home whose pinned Kokoro-82M is your voice model's folder, so Kokoro loads it offline by name.
export function ownVoiceHome(): { home: string; cleanup(): void } | null {
	const voice = savedTools().voiceModel;
	if (!voice) return null;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-voice-"));
	const model = path.join(home, "hub", `models--${PINS.kokoro.repo.replaceAll("/", "--")}`);
	fs.mkdirSync(path.join(model, "refs"), { recursive: true });
	fs.mkdirSync(path.join(model, "snapshots"), { recursive: true });
	fs.writeFileSync(path.join(model, "refs", "main"), PINS.kokoro.revision);
	fs.symlinkSync(voice, path.join(model, "snapshots", PINS.kokoro.revision));
	return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}
