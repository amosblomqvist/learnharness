import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { VIDEOS_DIR } from "../../config.ts";
import type { ProjectPaths, VideoFile, VideoRecord } from "../core/videos.ts";
export type { ProjectPaths } from "../core/videos.ts";

/** A slug names files and folders inside the video; it can never contain a path. */
export const SLUG = /^[a-z0-9_]{1,24}$/;
import { writeFileAtomicSync } from "./atomic-write.ts";

/**
 * Videos on disk: data/videos/<id>/video.json plus the skill's project
 * layout (intermediate/, final/) and sources/<fileId>/<name> for uploaded
 * notes. Uploads made before a video exists wait in data/videos/uploads/.
 */

export const MAX_VIDEO_UPLOAD_BYTES = 80 * 1024 * 1024;

const ID = /^[a-z0-9_-]{6,64}$/i;
export const isVideoId = (id: string) => ID.test(id);

export function newVideoId(now = Date.now()): string {
	return `vid_${now.toString(36)}_${randomBytes(4).toString("hex")}`;
}

export function videoDir(id: string, root = VIDEOS_DIR): string {
	if (!isVideoId(id)) throw new Error("bad video id");
	return path.join(root, id);
}

/** The skill's project layout for one video, named by its slug. */
export function projectPaths(id: string, slug: string, root = VIDEOS_DIR): ProjectPaths {
	if (!SLUG.test(slug)) throw new Error(`bad video slug ${JSON.stringify(slug)}`);
	const base = videoDir(id, root);
	const intermediate = path.join(base, "intermediate");
	const src = path.join(intermediate, "src");
	const audio = path.join(intermediate, "audio", `video_${slug}`);
	return {
		root: base,
		intermediate,
		src,
		assets: path.join(src, "assets", slug),
		audio,
		review: path.join(intermediate, "review", `video_${slug}`),
		output: path.join(intermediate, "output"),
		final: path.join(base, "final"),
		sceneFile: path.join(src, `video_${slug}.py`),
		durations: path.join(audio, "durations.json"),
	};
}

const recordFile = (id: string, root?: string) => path.join(videoDir(id, root), "video.json");

export function readVideo(id: string, root = VIDEOS_DIR): VideoRecord | null {
	if (!isVideoId(id)) return null;
	try {
		const r = JSON.parse(fs.readFileSync(recordFile(id, root), "utf8")) as VideoRecord;
		if (r?.script && !SLUG.test(r.script.slug)) return null;
		return r && r.version === 1 && r.id === id ? r : null;
	} catch {
		return null;
	}
}

export function writeVideo(r: VideoRecord, root = VIDEOS_DIR): VideoRecord {
	const next = { ...r, updatedAt: new Date().toISOString() };
	fs.mkdirSync(videoDir(r.id, root), { recursive: true });
	writeFileAtomicSync(recordFile(r.id, root), `${JSON.stringify(next, null, "\t")}\n`);
	return next;
}

export function listVideos(root = VIDEOS_DIR): VideoRecord[] {
	let names: string[] = [];
	try { names = fs.readdirSync(root); } catch { return []; }
	return names
		.filter((n) => n !== "uploads" && isVideoId(n))
		.map((n) => readVideo(n, root))
		.filter((r): r is VideoRecord => r !== null)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deleteVideo(id: string, root = VIDEOS_DIR): boolean {
	const dir = videoDir(id, root);
	if (!fs.existsSync(dir)) return false;
	fs.rmSync(dir, { recursive: true, force: true });
	return true;
}

// ─── Uploaded notes ────────────────────────────────────────────────────────

/** What an upload is; null when it isn't accepted. */
export function sniffVideoFile(name: string, bytes: Uint8Array): VideoFile["kind"] | null {
	const head = Buffer.from(bytes.subarray(0, 5));
	if (head.toString("latin1") === "%PDF-") return "pdf";
	if (head[0] === 0x50 && head[1] === 0x4b && /\.pptx$/i.test(name)) return "pptx";
	if (/\.(tex|md|markdown|txt)$/i.test(name)) return Buffer.from(bytes).toString("utf8").includes("�") ? null : "text";
	return null;
}

export function safeVideoFileName(name: string): string {
	const cleaned = path.basename(name).replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/\s+/g, " ").trim().slice(0, 120);
	return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "file";
}

const uploads = (root = VIDEOS_DIR) => path.join(root, "uploads");

export function stageVideoFile(name: string, bytes: Uint8Array, kind: VideoFile["kind"], pages: number, root = VIDEOS_DIR): VideoFile {
	const file: VideoFile = { id: `f_${randomBytes(6).toString("hex")}`, name: safeVideoFileName(name), kind, pages, bytes: bytes.byteLength };
	const dir = path.join(uploads(root), file.id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, file.name), bytes);
	return file;
}

/** A file's path: in the video's sources/ folder, or still staged. */
export function videoFilePath(file: VideoFile, videoId: string | null, root = VIDEOS_DIR): string | null {
	if (!ID.test(file.id)) return null;
	const name = safeVideoFileName(file.name);
	if (videoId) {
		const owned = path.join(videoDir(videoId, root), "sources", file.id, name);
		if (fs.existsSync(owned)) return owned;
	}
	const staged = path.join(uploads(root), file.id, name);
	return fs.existsSync(staged) ? staged : null;
}

/** Copy staged files into the video (copies, so a short made from a video can reuse them). */
export function claimVideoFiles(videoId: string, files: readonly VideoFile[], root = VIDEOS_DIR): VideoFile[] {
	const kept: VideoFile[] = [];
	for (const file of files) {
		const name = safeVideoFileName(file.name);
		const target = path.join(videoDir(videoId, root), "sources", file.id, name);
		if (!fs.existsSync(target)) {
			const from = videoFilePath(file, null, root);
			if (!from) continue;
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.copyFileSync(from, target);
		}
		kept.push({ ...file, name });
	}
	return kept;
}

// ─── Never follow what sandboxed code could plant ──────────────────────────

/** Throw when `dir` holds a symlink or anything that isn't a plain file or folder
 *  (a FIFO, a socket): sandboxed code writes intermediate/, and the app's own
 *  unsandboxed steps must never be steered through such entries. */
export function assertPlainTree(dir: string): void {
	const walk = (d: string) => {
		let names: string[] = [];
		try { names = fs.readdirSync(d); } catch { return; }
		for (const n of names) {
			const p = path.join(d, n);
			const st = fs.lstatSync(p);
			if (st.isDirectory()) walk(p);
			else if (!st.isFile()) throw new Error(`${path.relative(dir, p)} is a link or special file; the app won't follow it. Try again rewrites the scene code.`);
		}
	};
	walk(dir);
}

/** A plain file (not a link) inside `dir`, or null. */
export function plainFileInside(file: string, dir: string): string | null {
	try {
		const st = fs.lstatSync(file);
		if (!st.isFile()) return null;
		const real = fs.realpathSync(file);
		const base = fs.realpathSync(dir);
		return real.startsWith(`${base}${path.sep}`) ? real : null;
	} catch {
		return null;
	}
}

/** Read a plain file inside `dir`; links and special files are refused. */
export function readPlainFile(file: string, dir: string): string {
	const safe = plainFileInside(file, dir);
	if (!safe) throw new Error(`${path.basename(file)} is missing or not a plain file.`);
	return fs.readFileSync(safe, "utf8");
}
