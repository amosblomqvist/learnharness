import * as fs from "node:fs";
import * as path from "node:path";
import { Readable } from "node:stream";
import { plainFileInside, projectPaths } from "../store/videos.ts";
import { getVideo, videoDeps } from "./videos.ts";

/** Serving a video's files: its outputs (with Range for seeking), the
 *  captions as WebVTT for the player, and the layout-check frames. */

const TYPES: Record<string, string> = { ".mp4": "video/mp4", ".srt": "application/x-subrip; charset=utf-8", ".vtt": "text/vtt; charset=utf-8", ".png": "image/png" };
const REVIEW_PREFIX = "review__";

export function srtToVtt(srt: string): string {
	return `WEBVTT\n\n${srt.replace(/\r\n?/g, "\n").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")}`;
}

/** The layout-check frames, as names this module serves. */
export function reviewFrames(id: string): string[] {
	const r = getVideo(id);
	if (!r?.script) return [];
	const dir = projectPaths(id, r.script.slug, videoDeps.root()).review;
	try { return fs.readdirSync(dir).filter((n) => n.endsWith(".png")).sort().map((n) => `${REVIEW_PREFIX}${n}`); } catch { return []; }
}

const notFound = () => Response.json({ error: "Not found." }, { status: 404 });

export async function videoFileResponse(id: string, rawName: string, range: string | null, download = false): Promise<Response> {
	const r = getVideo(id);
	if (!r?.script) return notFound();
	const name = decodeURIComponent(rawName);
	if (name !== path.basename(name) || name.includes("..")) return notFound();
	const paths = projectPaths(id, r.script.slug, videoDeps.root());
	const outputs = Object.values(r.outputs ?? {}).filter((p): p is string => typeof p === "string");
	let file: string | null = null;
	let vtt = false;
	if (name.startsWith(REVIEW_PREFIX)) {
		const png = name.slice(REVIEW_PREFIX.length);
		if (/^[A-Za-z0-9_.-]+\.png$/.test(png)) file = path.join(paths.review, png);
	} else if (name.endsWith(".vtt")) {
		file = outputs.find((p) => p.endsWith(".srt") && path.basename(p, ".srt") === path.basename(name, ".vtt")) ?? null;
		vtt = true;
	} else {
		file = outputs.find((p) => path.basename(p) === name) ?? null;
	}
	// Only plain files inside this video's folder: never a link, never anywhere else.
	file = file ? plainFileInside(file, paths.root) : null;
	if (!file) return notFound();
	const type = TYPES[vtt ? ".vtt" : path.extname(file)] ?? "application/octet-stream";
	const disposition: Record<string, string> = download ? { "content-disposition": `attachment; filename="${path.basename(file).replace(/"/g, "")}"` } : {};
	if (vtt) return new Response(srtToVtt(fs.readFileSync(file, "utf8")), { headers: { "content-type": type, "cache-control": "no-store" } });
	const size = fs.statSync(file).size;
	const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
	if (m && (m[1] || m[2])) {
		let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
		let end = m[1] && m[2] ? Number(m[2]) : size - 1;
		end = Math.min(end, size - 1);
		if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
		start = Math.max(0, start);
		const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
		return new Response(body, { status: 206, headers: { "content-type": type, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes", ...disposition } });
	}
	const body = Readable.toWeb(fs.createReadStream(file)) as ReadableStream;
	return new Response(body, { status: 200, headers: { "content-type": type, "content-length": String(size), "accept-ranges": "bytes", "cache-control": "no-store", ...disposition } });
}
