import { directoryReferencePath, isSubmissionImageMimeType, quoteFilePath } from "@/src/core";

const MAX_FILES = 64;
const MAX_PATH_LENGTH = 4096;
const MAX_URI_LIST_LENGTH = 64 * 1024;
const IMAGE_NAME = /\.(?:avif|bmp|gif|heic|heif|ico|jpe?g|jfif|png|svgz?|tiff?|webp)$/i;
const NAUTILUS_HEADER = "x-special/nautilus-clipboard";
const GNOME_MIME = "x-special/gnome-copied-files";

type ClipboardItem = Pick<DataTransferItem, "kind"> & Partial<Pick<DataTransferItem, "type" | "getAsFile" | "webkitGetAsEntry">>;
type Clipboard = { files?: ArrayLike<File>; items?: ArrayLike<ClipboardItem>; getData(type: string): string };
type PathBridge = { platform?: string; getPathForFile?: (file: File) => string };

function validPath(path: string): boolean {
	if (path.length > MAX_PATH_LENGTH) return false;
	try { quoteFilePath(path); return true; } catch { return false; }
}

/** Convert a file-manager URL without URL normalization, I/O, or directory guessing. */
function fileURIToPath(uri: string, platform?: string): string | null {
	if (platform !== "win32" && platform !== "linux" && platform !== "darwin") return null;
	// No credentials, ports, query/fragment, or encoded separators. A POSIX
	// backslash can be a real filename character, but only when percent-encoded.
	const match = /^file:\/\/([^/]*)\/([^?#\\]*)$/i.exec(uri);
	if (!match || /[\u0000-\u0020\u007f-\u009f\u2028\u2029]/u.test(uri)) return null;
	const [, host = "", tail = ""] = match;
	if (/%2f/i.test(tail) || (platform === "win32" && /%5c/i.test(tail))) return null;
	let decoded: string;
	try { decoded = decodeURIComponent(tail); } catch { return null; }
	if (decoded.startsWith("/")) return null; // No implicit UNC in file:////...
	const local = !host || host.toLowerCase() === "localhost";
	let path: string;
	if (!local) {
		if (platform !== "win32" || !/^[a-z0-9][a-z0-9._-]{0,254}$/i.test(host)) return null;
		const share = decoded.split("/", 1)[0]!;
		if (!share || share === "." || share === ".." || /[<>:"|?*]/.test(decoded)) return null;
		path = "\\\\" + host + "\\" + decoded.replaceAll("/", "\\");
	} else if (platform === "win32") {
		if (!/^[a-z]:\//i.test(decoded) || /[<>:"|?*]/.test(decoded.slice(2))) return null;
		path = decoded.replaceAll("/", "\\");
	} else {
		path = "/" + decoded;
	}
	return validPath(path) ? path : null;
}

/** Only explicit URI lists allow comments; ordinary mixed/prose text stays text. */
function uriPaths(text: string, format: string, platform?: string): string[] | null {
	if (!text || text.length > MAX_URI_LIST_LENGTH) return null;
	let lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
	const nautilus = lines[0] === NAUTILUS_HEADER;
	if (nautilus) lines = lines.slice(1);
	if (nautilus || format === GNOME_MIME || format === NAUTILUS_HEADER) {
		if (lines[0] !== "copy" && lines[0] !== "cut") return null;
		lines = lines.slice(1);
	}
	if (format === "text/uri-list" || nautilus) lines = lines.filter(line => !line.startsWith("#"));
	if (!lines.length || lines.length > MAX_FILES) return null;
	const paths: string[] = [];
	for (const line of lines) {
		const path = fileURIToPath(line, platform);
		if (!path) return null;
		paths.push(path);
	}
	return paths;
}

function samePaths(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((path, index) => path === b[index]);
}

/** Produce draft text, not an upload or permission grant. FileManager
 * alternate representations of the same selected paths are not captions. */
export function clipboardFilePaste(data: Clipboard | null | undefined, bridge: PathBridge | undefined, imagesClaimed = false): { paths: string[]; text: string } {
	const read = (format: string) => { try { return data?.getData(format) ?? ""; } catch { return ""; } };
	const text = read("text/plain");
	const ordinary = { paths: [], text };
	if (!data || typeof bridge?.getPathForFile !== "function" || (data.files?.length ?? 0) > MAX_FILES || (data.items?.length ?? 0) > MAX_FILES * 2) return ordinary;
	const resolve = bridge.getPathForFile;
	const items = Array.from(data.items ?? []).filter(item => item.kind === "file");
	if (items.length > MAX_FILES) return ordinary;
	// A caption is discarded only if the entire ordered list is explained by the paste.
	const direct = text && text.length <= MAX_URI_LIST_LENGTH ? text.split(/\r?\n/).filter(Boolean) : [];
	const listed = direct.length && direct.length <= MAX_FILES && direct.every(validPath) ? direct : uriPaths(text, "text/plain", bridge.platform);
	const represented: string[] = [];
	let paths: string[] = [];
	if (data.files?.length || items.length) {
		// Prefer FileList identity/order when available. Only pair native entry
		// metadata when the lists line up; clipboard items can be incomplete.
		const append = (file: File, item?: ClipboardItem) => {
			const imageType = [file.type, item?.type].find(type => type?.startsWith("image/"));
			// Only consult a native image's path to compare a possible redundant listing.
			// A URI or file extension alone never creates an image attachment.
			if (imageType ? !listed || !imagesClaimed || !isSubmissionImageMimeType(imageType) : !file.type && IMAGE_NAME.test(file.name)) return;
			try {
				const path = resolve(file);
				if (!validPath(path)) return;
				represented.push(path);
				if (imageType) return;
				let directory = false;
				try { directory = item?.webkitGetAsEntry?.()?.isDirectory === true; } catch { /* No entry metadata. */ }
				paths.push(directory ? directoryReferencePath(path) : path);
			} catch { /* An unavailable native backing path never becomes a filename guess. */ }
		};
		if (data.files?.length) {
			Array.from(data.files).forEach((file, index, list) => append(file, items.length === list.length ? items[index] : undefined));
		} else {
			for (const item of items) {
				try { const file = item.getAsFile?.(); if (file) append(file, item); } catch { /* No backed File. */ }
			}
		}
	} else {
		for (const format of ["text/uri-list", GNOME_MIME, NAUTILUS_HEADER, "text/plain"]) {
			const available = uriPaths(format === "text/plain" ? text : read(format), format, bridge.platform);
			if (available && !available.some(path => IMAGE_NAME.test(path))) { paths = available; break; }
		}
	}
	// An image-only listing can be fully represented by attachments, without path chips.
	return { paths, text: listed && (samePaths(listed, paths) || samePaths(listed, represented)) ? "" : text };
}
