/** web_fetch decodes pages by their declared charset, not always as UTF-8.
 * Zero network: the safeFetch seam returns canned bytes. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { safeFetchOverride } from "../src/agent/tools/safe-fetch.ts";
import { webTools } from "../src/agent/tools/web.ts";

const SENTENCE = "L'énergie cinétique dépend de la vitesse du système étudié. ";
const page = (head = "") =>
	`<!doctype html><html><head>${head}<title>Mécanique</title></head><body><article><p>${SENTENCE.repeat(8)}</p></article></body></html>`;
const latin1 = (text: string) => Buffer.from(text, "latin1");
// "你好" in GBK.
const GBK_HELLO = Uint8Array.from([0xc4, 0xe3, 0xba, 0xc3]);

async function fetchPage(body: Uint8Array, contentType: string): Promise<string> {
	safeFetchOverride.current = async () => new Response(Uint8Array.from(body), { headers: { "content-type": contentType } });
	const result = await webTools.web_fetch!.execute("call", { url: "https://example.com/page" });
	const block = result.content[0];
	assert.ok(block?.type === "text");
	return block.text;
}

function assertReadable(text: string): void {
	assert.match(text, /^# Mécanique\n/);
	assert.ok(text.includes(SENTENCE.trim()), text.slice(0, 300));
	assert.ok(!text.includes("\ufffd"), text.slice(0, 300));
}

describe("web_fetch charset", () => {
	afterEach(() => { safeFetchOverride.current = undefined; });

	it("uses the Content-Type charset", async () => {
		assertReadable(await fetchPage(latin1(page()), "text/html; charset=ISO-8859-1"));
		assertReadable(await fetchPage(latin1(page()), 'text/html; Charset="windows-1252"'));
		assert.ok((await fetchPage(GBK_HELLO, "text/plain; charset=gbk")).endsWith("你好"));
	});

	it("uses the page's <meta> charset when the header has none", async () => {
		assertReadable(await fetchPage(latin1(page('<meta charset="iso-8859-1">')), "text/html"));
		assertReadable(await fetchPage(
			latin1(page('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">')), "text/html"));
	});

	it("prefers the header over <meta>, and a byte order mark over both", async () => {
		const mislabeled = Buffer.from(page('<meta charset="iso-8859-1">'));
		assertReadable(await fetchPage(mislabeled, "text/html; charset=utf-8"));
		const bom = Buffer.concat([Uint8Array.from([0xef, 0xbb, 0xbf]), mislabeled]);
		assertReadable(await fetchPage(bom, "text/html; charset=iso-8859-1"));
		const utf16 = Buffer.concat([Uint8Array.from([0xff, 0xfe]), Buffer.from(page(), "utf16le")]);
		assertReadable(await fetchPage(utf16, "text/html"));
	});

	it("keeps reading UTF-8 when the charset is missing, unknown, commented out or impossible", async () => {
		const utf8 = (head = "") => Buffer.from(page(head));
		assertReadable(await fetchPage(utf8(), "text/html"));
		assertReadable(await fetchPage(utf8(), "text/html; charset=not-a-charset"));
		assertReadable(await fetchPage(utf8('<!-- <meta charset="iso-8859-1"> -->'), "text/html"));
		assertReadable(await fetchPage(utf8('<meta charset="utf-16">'), "text/html"));
	});
});
