import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MiB ceiling for JSON-bridged PDF transfer
const PDF_MAGIC = Buffer.from("%PDF-");

const BLOCKED_SEGMENTS = new Set([
	".ssh",
	".gnupg",
	".aws",
	".azure",
	".kube",
	".docker",
	".npmrc",
	".pypirc",
	".netrc",
	".git-credentials",
]);

const BLOCKED_BASENAMES = new Set([
	"auth.json",
	".env",
	".env.local",
	".env.production",
	"chatgpt-credentials.json",
	"github-copilot-credentials.json",
	"xai-credentials.json",
]);

export interface LocalPdfReadSuccess {
	ok: true;
	bytes: Uint8Array;
	resolvedPath: string;
	fileName: string;
	size: number;
}

export interface LocalPdfReadFailure {
	ok: false;
	error: string;
}

export type LocalPdfReadResult = LocalPdfReadSuccess | LocalPdfReadFailure;

function expandLocalPath(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === "~") return os.homedir();
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
		return path.join(os.homedir(), trimmed.slice(2));
	}
	if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
	return path.resolve(os.homedir(), trimmed);
}

function isProtectedPath(resolved: string): boolean {
	const parts = resolved.split(/[\\/]+/).filter(Boolean).map((p) => p.toLowerCase());
	for (const part of parts) {
		if (BLOCKED_SEGMENTS.has(part)) return true;
	}
	const base = path.basename(resolved).toLowerCase();
	if (BLOCKED_BASENAMES.has(base) || base.startsWith(".env.")) return true;
	return false;
}

/**
 * Safely read a local `.pdf` file on the learner's machine:
 * - Expands `~/` and resolves relative paths against `os.homedir()`
 * - Refuses protected/sensitive directories and credential files
 * - Enforces `.pdf` extension, regular file, size cap, and `%PDF-` header magic
 */
export async function readSafeLocalPdf(rawPath: string): Promise<LocalPdfReadResult> {
	if (typeof rawPath !== "string" || !rawPath.trim()) {
		return { ok: false, error: "PDF path is required." };
	}
	const expanded = expandLocalPath(rawPath);
	if (isProtectedPath(expanded)) {
		return { ok: false, error: "Access denied: protected path." };
	}

	let resolvedPath: string;
	try {
		resolvedPath = await fs.realpath(expanded);
	} catch {
		return { ok: false, error: "PDF file not found." };
	}

	if (isProtectedPath(resolvedPath)) {
		return { ok: false, error: "Access denied: protected path." };
	}
	if (path.extname(resolvedPath).toLowerCase() !== ".pdf") {
		return { ok: false, error: "Only .pdf files can be opened in PDF Viewer." };
	}

	let stat;
	try {
		stat = await fs.stat(resolvedPath);
	} catch {
		return { ok: false, error: "Unable to read PDF file metadata." };
	}
	if (!stat.isFile()) return { ok: false, error: "Path is not a regular file." };
	if (stat.size === 0) return { ok: false, error: "PDF file is empty." };
	if (stat.size > MAX_PDF_BYTES) {
		return { ok: false, error: "PDF exceeds the 50 MB viewer limit." };
	}

	let handle: fs.FileHandle | undefined;
	try {
		handle = await fs.open(resolvedPath, "r");
		const header = Buffer.alloc(PDF_MAGIC.length);
		const { bytesRead } = await handle.read(header, 0, PDF_MAGIC.length, 0);
		if (bytesRead < PDF_MAGIC.length || !header.equals(PDF_MAGIC)) {
			return { ok: false, error: "File does not have a valid %PDF- header." };
		}
		const buf = await handle.readFile();
		return {
			ok: true,
			bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
			resolvedPath,
			fileName: path.basename(resolvedPath),
			size: buf.byteLength,
		};
	} catch {
		return { ok: false, error: "Failed to read PDF file." };
	} finally {
		await handle?.close().catch(() => {});
	}
}

export interface FastPdfMetadata {
	resolvedPath: string;
	fileName: string;
	title?: string;
	author?: string;
	year?: string;
}

const fastMetaCache = new Map<string, FastPdfMetadata>();

function decodePdfLiteralString(raw: string): string {
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (ch === "\\" && i + 1 < raw.length) {
			const next = raw[++i]!;
			if (next === "n") out += "\n";
			else if (next === "r") out += "\r";
			else if (next === "t") out += "\t";
			else if (next === "b") out += "\b";
			else if (next === "f") out += "\f";
			else if (next >= "0" && next <= "7") {
				let oct = next;
				if (i + 1 < raw.length && raw[i + 1]! >= "0" && raw[i + 1]! <= "7") oct += raw[++i]!;
				if (i + 1 < raw.length && raw[i + 1]! >= "0" && raw[i + 1]! <= "7") oct += raw[++i]!;
				out += String.fromCharCode(Number.parseInt(oct, 8));
			} else {
				out += next;
			}
		} else {
			out += ch;
		}
	}
	if (out.length >= 2 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
		const chars: string[] = [];
		for (let i = 2; i + 1 < out.length; i += 2) {
			chars.push(String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1)));
		}
		return chars.join("");
	}
	return out;
}

function decodePdfHexString(hexRaw: string): string {
	const hex = hexRaw.replace(/\s+/g, "");
	if (hex.length < 2) return "";
	const bytes: number[] = [];
	for (let i = 0; i + 1 < hex.length; i += 2) {
		const b = Number.parseInt(hex.slice(i, i + 2), 16);
		if (!Number.isNaN(b)) bytes.push(b);
	}
	if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
		const chars: string[] = [];
		for (let i = 2; i + 1 < bytes.length; i += 2) {
			chars.push(String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!));
		}
		return chars.join("");
	}
	return Buffer.from(bytes).toString("latin1");
}

function extractPdfInfoField(chunk: string, key: string): string | undefined {
	const re = new RegExp(`/${key}\\s*(?:\\(((?:\\\\.|[^()\\\\])*)\\)|<([0-9A-Fa-f\\s]+)>)(?=[\\s/\\]>])`);
	const m = re.exec(chunk);
	if (!m) return undefined;
	const decoded = m[1] !== undefined ? decodePdfLiteralString(m[1]) : m[2] !== undefined ? decodePdfHexString(m[2]) : "";
	const cleaned = decoded.replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
	return cleaned || undefined;
}

function decodeXmlEntities(s: string): string {
	return s
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number.parseInt(n, 10)))
		.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(Number.parseInt(h, 16)));
}

function extractXmpField(chunk: string, tag: string): string | undefined {
	const blockRe = new RegExp(`<${tag}[^>]*>([\\s\\S]{1,800}?)</${tag}>`, "i");
	const m = blockRe.exec(chunk);
	if (!m) return undefined;
	// XMP metadata streams are UTF-8 encoded, whereas `chunk` was read as latin1 to preserve binary offsets.
	const utf8Block = Buffer.from(m[1]!, "latin1").toString("utf8");
	const liRe = /<rdf:li[^>]*>([^<]{1,400})<\/rdf:li>/gi;
	const items: string[] = [];
	for (const lm of utf8Block.matchAll(liRe)) {
		const text = decodeXmlEntities(lm[1]!).replace(/\s+/g, " ").trim();
		if (text) items.push(text);
	}
	if (items.length > 0) return items.join(", ");
	const plain = decodeXmlEntities(utf8Block.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
	return plain || undefined;
}

function cleanPdfTitle(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const cleaned = raw.replace(/\s+/g, " ").trim();
	if (cleaned.length < 3) return undefined;
	if (
		/^(?:untitled|document\d*|slide\s*\d+|microsoft\s+(?:word|powerpoint|excel)|powerpoint[-–—\s]+(?:presentation|pr[aä]sentation)|latex)$/i.test(cleaned) ||
		/^microsoft\s+(?:word|powerpoint)\s*[-–—]/i.test(cleaned) ||
		/\.(?:docx?|pptx?|xlsx?|tex|pdf)$/i.test(cleaned)
	) {
		return undefined;
	}
	return cleaned;
}

function formatShortAuthor(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const cleaned = raw.replace(/\s+/g, " ").trim();
	if (
		cleaned.length < 2 ||
		/^(?:unknown|user|admin|author|owner|default|apache\s+poi|libreoffice|openoffice|microsoft(?:\s+office|\s+word|\s+powerpoint)?|latex|pdftex|xetex|luatex|ghostscript|chromium|skia|wkhtmltopdf|quartz|macos|acrobat)$/i.test(
			cleaned,
		)
	) {
		return undefined;
	}
	const firstAuthor = cleaned.split(/\s*[;,]\s*|\s+and\s+|\s*&\s*/i)[0]?.trim() ?? cleaned;
	const words = firstAuthor.split(/\s+/).filter(Boolean);
	const short = words.length > 1 ? words[words.length - 1]! : firstAuthor;
	return short.length <= 28 ? short : `${short.slice(0, 26)}…`;
}

/**
 * Lightweight, cached PDF metadata reader for `@pdfname` autocomplete:
 * verifies the file exists & has `%PDF-` magic, then reads only the first 32 KB
 * and last 64 KB to extract Title, Author, and Year in sub-millisecond time.
 */
export async function readFastPdfMetadata(rawPath: string): Promise<FastPdfMetadata | null> {
	if (typeof rawPath !== "string" || !rawPath.trim()) return null;
	const expanded = expandLocalPath(rawPath);
	if (isProtectedPath(expanded)) return null;

	let resolvedPath: string;
	try {
		resolvedPath = await fs.realpath(expanded);
	} catch {
		return null;
	}
	if (isProtectedPath(resolvedPath)) return null;
	if (path.extname(resolvedPath).toLowerCase() !== ".pdf") return null;

	let stat;
	try {
		stat = await fs.stat(resolvedPath);
	} catch {
		return null;
	}
	if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PDF_BYTES) return null;

	const cacheKey = `${resolvedPath}:${stat.mtimeMs}`;
	const cached = fastMetaCache.get(cacheKey);
	if (cached) return cached;

	let handle: fs.FileHandle | undefined;
	try {
		handle = await fs.open(resolvedPath, "r");
		const headLen = Math.min(stat.size, 32 * 1024);
		const headBuf = Buffer.alloc(headLen);
		const { bytesRead } = await handle.read(headBuf, 0, headLen, 0);
		if (bytesRead < PDF_MAGIC.length || !headBuf.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
			return null;
		}
		let combined = headBuf.subarray(0, bytesRead).toString("latin1");
		if (stat.size > headLen) {
			const tailLen = Math.min(stat.size - headLen, 64 * 1024);
			const tailBuf = Buffer.alloc(tailLen);
			const tailRead = await handle.read(tailBuf, 0, tailLen, stat.size - tailLen);
			combined += "\n" + tailBuf.subarray(0, tailRead.bytesRead).toString("latin1");
		}

		const title = cleanPdfTitle(extractXmpField(combined, "dc:title") ?? extractPdfInfoField(combined, "Title"));
		const author = formatShortAuthor(extractXmpField(combined, "dc:creator") ?? extractPdfInfoField(combined, "Author"));
		const dateRaw =
			extractPdfInfoField(combined, "CreationDate") ??
			extractXmpField(combined, "xmp:CreateDate") ??
			extractPdfInfoField(combined, "ModDate");
		const yearMatch = dateRaw ? /(?:D:)?((?:19|20)\d{2})/.exec(dateRaw) : null;
		const year = yearMatch ? yearMatch[1] : undefined;

		const meta: FastPdfMetadata = {
			resolvedPath,
			fileName: path.basename(resolvedPath),
			...(title ? { title } : {}),
			...(author ? { author } : {}),
			...(year ? { year } : {}),
		};
		if (fastMetaCache.size > 200) {
			const oldest = fastMetaCache.keys().next().value;
			if (oldest) fastMetaCache.delete(oldest);
		}
		fastMetaCache.set(cacheKey, meta);
		return meta;
	} catch {
		return null;
	} finally {
		await handle?.close().catch(() => {});
	}
}

/** True when `dirPath` is safe to scan shallowly for sibling PDFs (skips broad user roots). */
export function isSafeSiblingPdfDir(dirPath: string): boolean {
	const resolved = path.resolve(dirPath);
	if (isProtectedPath(resolved)) return false;
	const home = path.resolve(os.homedir());
	const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
	const rNorm = norm(resolved);
	const hNorm = norm(home);
	if (rNorm === "" || rNorm === "/" || /^[a-z]:$/.test(rNorm)) return false;
	if (
		rNorm === hNorm ||
		rNorm === `${hNorm}/desktop` ||
		rNorm === `${hNorm}/downloads` ||
		rNorm === `${hNorm}/documents`
	) {
		return false;
	}
	return true;
}
