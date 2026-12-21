const MAX_PLUGIN_SVG_ICON_LENGTH = 16_384;

const ALLOWED_SVG_TAGS = new Set([
	"svg",
	"g",
	"path",
	"circle",
	"ellipse",
	"rect",
	"line",
	"polyline",
	"polygon",
	"defs",
	"clippath",
	"lineargradient",
	"radialgradient",
	"stop",
	"mask",
	"pattern",
	"title",
	"desc",
	"text",
	"tspan",
]);

const FORBIDDEN_ATTR_NAMES = new Set(["src", "srcset", "poster", "action", "formaction"]);

const XML_NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
};

const DISALLOWED_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const LOCAL_FRAGMENT_ID_RE = /^#[A-Za-z_][\w:.-]*$/;

const FORBIDDEN_VALUE_PATTERNS = [
	/javascript\s*:/i,
	/vbscript\s*:/i,
	/data\s*:/i,
	/@import\b/i,
	/image-set\s*\(/i,
	/expression\s*\(/i,
	/:\/\//,
	/\/\//,
];

/** Decode numeric references and the 5 standard XML named entities; fail closed on any unknown `&...` reference. */
function decodeStrictEntities(raw: string): string | null {
	if (!raw.includes("&")) return raw;
	let out = "";
	for (let i = 0; i < raw.length; ) {
		const amp = raw.indexOf("&", i);
		if (amp < 0) {
			out += raw.slice(i);
			break;
		}
		out += raw.slice(i, amp);
		const rest = raw.slice(amp);
		const num = /^&#(?:x([0-9a-f]+)|(\d+));?/i.exec(rest);
		if (num) {
			const code = num[1] ? Number.parseInt(num[1], 16) : Number.parseInt(num[2]!, 10);
			if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return null;
			out += String.fromCodePoint(code);
			i = amp + num[0].length;
			continue;
		}
		const named = /^&(amp|lt|gt|quot|apos);/i.exec(rest);
		if (!named) return null;
		out += XML_NAMED_ENTITIES[named[1]!.toLowerCase()]!;
		i = amp + named[0].length;
	}
	return out;
}

function hasOnlyLocalUrlFunctions(value: string): boolean {
	const re = /url\s*\(/gi;
	let match: RegExpExecArray | null;
	while ((match = re.exec(value)) !== null) {
		const end = value.indexOf(")", re.lastIndex);
		if (end < 0) return false;
		let inner = value.slice(re.lastIndex, end).trim();
		if (
			(inner.startsWith('"') && inner.endsWith('"')) ||
			(inner.startsWith("'") && inner.endsWith("'"))
		) {
			inner = inner.slice(1, -1).trim();
		}
		if (!LOCAL_FRAGMENT_ID_RE.test(inner)) return false;
		re.lastIndex = end + 1;
	}
	return true;
}

function validateAttr(attrName: string, rawVal: string): boolean {
	if (/^on/i.test(attrName) || FORBIDDEN_ATTR_NAMES.has(attrName)) return false;
	const decoded = decodeStrictEntities(rawVal);
	if (decoded === null) return false;
	if (DISALLOWED_CONTROL_RE.test(decoded) || decoded.includes("\\") || decoded.includes("<") || decoded.includes(">")) {
		return false;
	}
	if (attrName === "xmlns") return decoded === "http://www.w3.org/2000/svg";
	if (attrName === "xmlns:xlink") return decoded === "http://www.w3.org/1999/xlink";
	if (attrName.startsWith("xmlns:")) return false;
	if (attrName === "href" || attrName === "xlink:href") {
		return !rawVal.includes("&") && LOCAL_FRAGMENT_ID_RE.test(decoded.trim());
	}
	const compact = decoded.replace(/[\t\r\n]+/g, "");
	for (const pattern of FORBIDDEN_VALUE_PATTERNS) {
		if (pattern.test(decoded) || pattern.test(compact)) return false;
	}
	return hasOnlyLocalUrlFunctions(decoded) && hasOnlyLocalUrlFunctions(compact);
}

/** Validate plugin-supplied inline SVG icon markup before registration or rendering.
 * Scans raw tags/attributes linearly against a strict static SVG allowlist,
 * decodes each attribute value independently (failing closed on unknown entities),
 * and permits only local `#id` references and exact SVG/XLink namespace URIs. */
export function isValidPluginSvgIcon(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MAX_PLUGIN_SVG_ICON_LENGTH) return false;
	if (DISALLOWED_CONTROL_RE.test(trimmed) || trimmed.includes("\\")) return false;
	if (!/^<svg(?=[\s/>])/i.test(trimmed)) return false;

	let i = 0;
	let svgOpenCount = 0;
	let svgCloseCount = 0;

	while (i < trimmed.length) {
		if (trimmed[i] !== "<") {
			const next = trimmed.indexOf("<", i);
			const end = next < 0 ? trimmed.length : next;
			const rawText = trimmed.slice(i, end);
			if (rawText.includes(">")) return false;
			const decodedText = decodeStrictEntities(rawText);
			if (
				decodedText === null ||
				DISALLOWED_CONTROL_RE.test(decodedText) ||
				decodedText.includes("\\") ||
				decodedText.includes("<")
			) {
				return false;
			}
			i = end;
			continue;
		}

		if (trimmed[i + 1] === "!" || trimmed[i + 1] === "?") return false;

		if (trimmed[i + 1] === "/") {
			const closeMatch = /^<\/([a-z][a-z0-9-]*)\s*>/i.exec(trimmed.slice(i));
			if (!closeMatch) return false;
			const tag = closeMatch[1]!.toLowerCase();
			if (!ALLOWED_SVG_TAGS.has(tag)) return false;
			if (tag === "svg") {
				svgCloseCount++;
				if (svgCloseCount > 1 || i + closeMatch[0].length !== trimmed.length) return false;
			}
			i += closeMatch[0].length;
			continue;
		}

		const openMatch = /^<([a-z][a-z0-9-]*)(?=[\s/>])/i.exec(trimmed.slice(i));
		if (!openMatch) return false;
		const tag = openMatch[1]!.toLowerCase();
		if (!ALLOWED_SVG_TAGS.has(tag)) return false;
		if (tag === "svg") {
			svgOpenCount++;
			if (svgOpenCount > 1 || i !== 0) return false;
		}
		i += openMatch[0].length;

		let closed = false;
		while (i < trimmed.length) {
			while (i < trimmed.length && /\s/.test(trimmed[i]!)) i++;
			if (i >= trimmed.length) return false;
			if (trimmed[i] === ">") {
				i++;
				closed = true;
				break;
			}
			if (trimmed[i] === "/") {
				if (trimmed[i + 1] !== ">") return false;
				i += 2;
				if (tag === "svg") {
					svgCloseCount++;
					if (svgCloseCount !== 1 || i !== trimmed.length) return false;
				}
				closed = true;
				break;
			}
			const nameMatch = /^[a-z][a-z0-9:_-]*/i.exec(trimmed.slice(i));
			if (!nameMatch) return false;
			const attrName = nameMatch[0].toLowerCase();
			i += nameMatch[0].length;
			while (i < trimmed.length && /\s/.test(trimmed[i]!)) i++;

			let rawVal = "";
			if (trimmed[i] === "=") {
				i++;
				while (i < trimmed.length && /\s/.test(trimmed[i]!)) i++;
				if (i >= trimmed.length) return false;
				const ch = trimmed[i]!;
				if (ch === '"' || ch === "'") {
					const endQuote = trimmed.indexOf(ch, i + 1);
					if (endQuote < 0) return false;
					rawVal = trimmed.slice(i + 1, endQuote);
					i = endQuote + 1;
				} else {
					const startVal = i;
					while (i < trimmed.length && !/[\s"'=<>`]/.test(trimmed[i]!)) i++;
					rawVal = trimmed.slice(startVal, i);
					if (trimmed[i] === ">" && rawVal.endsWith("/")) {
						rawVal = rawVal.slice(0, -1);
						i--;
					}
					if (!rawVal) return false;
				}
			}

			if (rawVal.includes("<") || rawVal.includes(">")) return false;
			if (!validateAttr(attrName, rawVal)) return false;
		}
		if (!closed) return false;
	}

	return svgOpenCount === 1 && svgCloseCount === 1;
}
