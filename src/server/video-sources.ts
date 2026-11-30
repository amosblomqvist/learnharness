import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { VIDEOS_DIR } from "../../config.ts";
import type { GatheredSources, VideoFile, VideoRecord } from "../core/videos.ts";
export type { GatheredSources } from "../core/videos.ts";
import { sessionMarkdown } from "../core/session-markdown.ts";
import { MAX_VIDEO_UPLOAD_BYTES, projectPaths, sniffVideoFile, stageVideoFile, videoFilePath } from "../store/videos.ts";
import { openPdfBytes, pdfExtract } from "../agent/subagents/pdf-ops.ts";
import { stores } from "./stores.ts";
import { graphView } from "./graph.ts";
import { toolsRoot } from "./video-sandbox.ts";
import { videoPython } from "./video-tools.ts";
import { serverEnv } from "./video-media.ts";

/** Step 1 of a video: everything it is made from, as text, plus the graph
 *  claims it may cover. Server-owned code (not sandboxed). */

export const SOURCE_CHAR_CAP = 80_000;
export const SOURCES_ASSET_DIR = "sources";

type Claim = { id: string; name: string; statement: string };
type GraphPart = { propositions: Claim[]; chains: { premises: string[]; conclusion: string }[]; nodeSessions: Record<string, string[]> };

export const videoSourceDeps = {
	root: () => VIDEOS_DIR,
	lesson: (chatId: string): { title: string; markdown: string } | null => {
		const record = stores.chatStore.getChat(chatId);
		return record ? { title: record.title, markdown: sessionMarkdown(record.messages, { title: record.title, anchors: false }) } : null;
	},
	graph: (): GraphPart => graphView(),
	pdfText: (file: string) => pdfExtract(file, "all"),
	pdfPages: async (bytes: Uint8Array): Promise<number> => {
		const { doc, task } = await openPdfBytes(new Uint8Array(bytes));
		try { return doc.numPages; } finally { await task.destroy(); }
	},
	/** The skill's own extractor: slides.md, pictures and (with LibreOffice) renders. */
	extractPptx: (file: string, outDir: string): Promise<string> =>
		new Promise((resolve, reject) => {
			fs.mkdirSync(outDir, { recursive: true });
			execFile(videoPython(), [path.join(toolsRoot(), "video_utils", "extract_pptx.py"), file, outDir], { timeout: 180_000, maxBuffer: 16 * 1024 * 1024, env: serverEnv() }, (error, _stdout, stderr) => {
				if (error) {
					const last = String(stderr).trim().split("\n").at(-1) ?? error.message;
					reject(new Error(/No module named/.test(last) ? `Reading slides needs python-pptx and pymupdf: ${videoPython()} -m pip install python-pptx pymupdf` : `Couldn't read the slides: ${last}`));
					return;
				}
				try { resolve(fs.readFileSync(path.join(outDir, "slides.md"), "utf8")); } catch (e) { reject(e); }
			});
		}),
};

export class VideoInputError extends Error {}

export async function stageVideoUpload(name: string, bytes: Uint8Array): Promise<VideoFile> {
	if (bytes.byteLength === 0) throw new VideoInputError("That file is empty.");
	if (bytes.byteLength > MAX_VIDEO_UPLOAD_BYTES) throw new VideoInputError("That file is over 80 MB.");
	const kind = sniffVideoFile(name, bytes);
	if (!kind) throw new VideoInputError("Use a PDF, a PowerPoint deck (.pptx), or a text file (.tex, .md, .txt).");
	let pages = 1;
	if (kind === "pdf") {
		try { pages = await videoSourceDeps.pdfPages(bytes); } catch { throw new VideoInputError("That PDF couldn't be opened."); }
	}
	return stageVideoFile(name, bytes, kind, pages, videoSourceDeps.root());
}

function capEvenly(parts: { name: string; body: string }[]): { name: string; body: string }[] {
	const per = Math.floor(SOURCE_CHAR_CAP / Math.max(1, parts.length));
	const marker = "\n[…the rest is cut for length]";
	return parts.map((p) => (p.body.length > per ? { name: p.name, body: `${p.body.slice(0, per - marker.length)}${marker}` } : p));
}


export async function gatherSources(r: VideoRecord): Promise<GatheredSources> {
	const root = videoSourceDeps.root();
	let graph: GraphPart | null = null;
	const g = () => (graph ??= videoSourceDeps.graph());
	const text: { name: string; body: string }[] = [];
	const claims = new Map<string, Claim>();
	const assets: string[] = [];
	// Extracted slide pictures live where scene code can load them; the slug isn't known yet.
	const assetDir = path.join(projectPaths(r.id, SOURCES_ASSET_DIR, root).src, "assets", SOURCES_ASSET_DIR);
	for (const s of r.settings.sources) {
		if (s.kind === "lesson" && s.chatId) {
			const lesson = videoSourceDeps.lesson(s.chatId);
			if (!lesson) continue;
			text.push({ name: `Lesson: ${lesson.title}`, body: lesson.markdown });
			for (const p of g().propositions) if (g().nodeSessions[p.id]?.includes(s.chatId)) claims.set(p.id, { id: p.id, name: p.name, statement: p.statement });
		} else if (s.kind === "claims" && s.claimIds) {
			const want = new Set(s.claimIds);
			const chosen = g().propositions.filter((p) => want.has(p.id));
			for (const p of chosen) claims.set(p.id, { id: p.id, name: p.name, statement: p.statement });
			const name = (id: string) => chosen.find((p) => p.id === id)?.name ?? id;
			const chains = g().chains.filter((c) => want.has(c.conclusion) && c.premises.every((p) => want.has(p)));
			const lines = [...chosen.map((p) => `- ${p.name}: ${p.statement}`), ...(chains.length ? ["", "How they connect:", ...chains.map((c) => `- ${c.premises.map(name).join(", ")} ⇒ ${name(c.conclusion)}`)] : [])];
			text.push({ name: `Claims: ${s.label}`, body: lines.join("\n") });
		} else if (s.kind === "file" && s.file) {
			const file = videoFilePath(s.file, r.id, root);
			if (!file) continue;
			if (s.file.kind === "text") text.push({ name: s.file.name, body: fs.readFileSync(file, "utf8") });
			else if (s.file.kind === "pdf") text.push({ name: s.file.name, body: await videoSourceDeps.pdfText(file) });
			else {
				const out = path.join(assetDir, s.file.id);
				text.push({ name: s.file.name, body: await videoSourceDeps.extractPptx(file, out) });
				assets.push(out);
			}
		}
	}
	return { text: capEvenly(text), claims: [...claims.values()], assets };
}
