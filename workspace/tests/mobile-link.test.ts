import { test } from "node:test";
import assert from "node:assert/strict";
import { mobileShareLink } from "../components/mobile-runtime";

const base = { available: true, enabled: true, remote: false, message: "" };
const direct = "http://100.1.2.3:9081";

test("home mobile link shows the direct tailnet link", () => {
	assert.equal(mobileShareLink({ ...base, directUrl: direct }), direct);
});

test("home mobile link is hidden until the direct link exists", () => {
	assert.equal(mobileShareLink({ ...base, directUrl: null }), null);
	assert.equal(mobileShareLink({ ...base }), null);
});

test("home mobile link is hidden when off, unavailable, or on the phone", () => {
	const ready = { directUrl: direct };
	assert.equal(mobileShareLink(undefined), null);
	assert.equal(mobileShareLink({ ...base, ...ready, enabled: false }), null);
	assert.equal(mobileShareLink({ ...base, ...ready, available: false }), null);
	assert.equal(mobileShareLink({ ...base, ...ready, remote: true }), null);
});

test("mobile link QR code encodes the exact link as a scannable SVG", async () => {
	const { mobileLinkQrSvg } = await import("../components/mobile-link-qr");
	const QRCode = (await import("qrcode")).default;
	const link = direct;
	const svg = await mobileLinkQrSvg(link);
	assert.match(svg, /^<svg[^>]*viewBox=/);
	assert.match(svg, /fill="#ffffff"/);
	assert.match(svg, /stroke="#000000"/);
	const encoded = QRCode.create(link, { errorCorrectionLevel: "M" }).segments
		.map(segment => { const data = (segment as { data: string | Uint8Array }).data; return typeof data === "string" ? data : new TextDecoder().decode(data); })
		.join("");
	assert.equal(encoded, link);
});

test("QR code always uses the direct link and hides without one", async () => {
	const { mobileQrLink } = await import("../components/mobile-runtime");
	assert.equal(mobileQrLink({ ...base, directUrl: direct }), direct);
	assert.equal(mobileQrLink({ ...base, directUrl: null }), null);
	assert.equal(mobileQrLink({ ...base, directUrl: direct, remote: true }), null);
});
