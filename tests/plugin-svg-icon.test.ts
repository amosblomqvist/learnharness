import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isValidPluginSvgIcon } from "../components/plugin-svg-icon.ts";

describe("isValidPluginSvgIcon strict allowlist", () => {
	it("rejects bare disallowed tags without dangerous attributes (<img>, <video>, <meta>)", () => {
		assert.equal(isValidPluginSvgIcon("<svg><img/></svg>"), false);
		assert.equal(isValidPluginSvgIcon("<svg><video/></svg>"), false);
		assert.equal(isValidPluginSvgIcon("<svg><meta/></svg>"), false);
	});

	it("rejects <img srcset> inside SVG", () => {
		assert.equal(isValidPluginSvgIcon('<svg><img srcset="https://evil/p.png 1x"/></svg>'), false);
	});

	it("rejects <meta http-equiv='refresh'> inside SVG", () => {
		assert.equal(isValidPluginSvgIcon('<svg><meta http-equiv="refresh" content="0;url=https://evil"/></svg>'), false);
	});

	it("rejects <video poster> inside SVG", () => {
		assert.equal(isValidPluginSvgIcon('<svg><video poster="https://evil/v.png"/></svg>'), false);
	});

	it("rejects CSS backslash escape u\\72 l(...) in style attribute", () => {
		assert.equal(isValidPluginSvgIcon('<svg><rect style="fill:u\\72 l(https://evil/x)"/></svg>'), false);
	});

	it("rejects CSS image-set(...) in style attribute", () => {
		assert.equal(isValidPluginSvgIcon('<svg><rect style=\'background:image-set("https://evil/a" 1x)\'/></svg>'), false);
	});

	it("rejects <animateTransform/> animation element", () => {
		assert.equal(isValidPluginSvgIcon('<svg><animateTransform attributeName="transform"/></svg>'), false);
	});

	it("rejects unquoted spaced external href on allowed tag", () => {
		assert.equal(isValidPluginSvgIcon("<svg><path href = https://evil/x/></svg>"), false);
	});

	it("rejects <style> elements", () => {
		assert.equal(isValidPluginSvgIcon("<svg><style>body{display:none}</style></svg>"), false);
	});

	it("rejects XML comments, DOCTYPE, CDATA, and processing instructions", () => {
		assert.equal(isValidPluginSvgIcon('<svg><!--x--><path d="M0 0"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<!DOCTYPE svg><svg><path d="M0 0"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><![CDATA[x]]><path d="M0 0"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<?xml version="1.0"?><svg><path d="M0 0"/></svg>'), false);
	});

	it("rejects duplicate or nested <svg> elements", () => {
		assert.equal(isValidPluginSvgIcon('<svg><svg><path d="M0 0"/></svg></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><path d="M0 0"/></svg><svg><path d="M0 0"/></svg>'), false);
	});

	it("rejects <use>, <image>, and <feImage> elements", () => {
		assert.equal(isValidPluginSvgIcon('<svg><use href="#a"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><image href="https://evil/i.png"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><feImage href="https://evil/f.png"/></svg>'), false);
	});

	it("rejects external url(...), protocol-relative //, and expression(...) in style and presentation attributes", () => {
		assert.equal(isValidPluginSvgIcon('<svg><rect fill="url(https://evil/g)"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><rect style="fill:url(//evil/g)"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><rect style="width:expression(alert(1))"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><rect style="background: -webkit-image-set(url(#a) 1x)"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><rect style="@import \'https://evil/a.css\'"/></svg>'), false);
	});

	it("rejects quoted or prefixed external href/xlink:href and entity-obfuscated payloads", () => {
		assert.equal(isValidPluginSvgIcon('<svg><path xlink:href="https://evil/x"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><path href="https://evil/x#id"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><path href=""/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><rect style="fill:u&bsol;72 l(https://evil/x)"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><path d="M0 0" action="https://evil/x"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><path d="M0 0" formaction="https://evil/x"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><path d="M0 0" data-x="vbscript:msgbox(1)"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg>&lt;script&gt;alert(1)&lt;/script&gt;</svg>'), false);
	});

	it("rejects quote-desync bypass via style= text inside <title>", () => {
		assert.equal(
			isValidPluginSvgIcon('<svg><title>style="</title><rect style="background:u\\72 l(https://evil.com/p)"/></svg>'),
			false,
		);
		assert.equal(
			isValidPluginSvgIcon('<svg><title>style="</title><rect style="background:url(https://evil.com/p)"/></svg>'),
			false,
		);
	});

	it("rejects quote-desync bypass via &quot; and entity-encoded escapes inside style", () => {
		assert.equal(
			isValidPluginSvgIcon('<svg><rect style="content:&quot;x&quot;;background:&bsol;75 rl(https:&sol;&sol;evil.com/leak)"/></svg>'),
			false,
		);
		assert.equal(
			isValidPluginSvgIcon('<svg><rect style="content:&quot;x&quot;;background:&#92;75 rl(https:&#47;&#47;evil.com/leak)"/></svg>'),
			false,
		);
	});

	it("rejects quote-desync bypass via style= inside a preceding data-* attribute", () => {
		assert.equal(
			isValidPluginSvgIcon('<svg><rect data-x=\'style="\' style="background:u\\72 l(https://evil.com/p)"/></svg>'),
			false,
		);
		assert.equal(
			isValidPluginSvgIcon('<svg><rect data-x=\'style="\' style="background:url(https://evil.com/p)"/></svg>'),
			false,
		);
	});

	it("rejects CSS backslash escapes in presentation attributes such as fill and mask", () => {
		assert.equal(isValidPluginSvgIcon('<svg><rect fill="u\\72 l(https://evil.com/x)"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><rect mask="\\75 rl(https://evil.com/x)"/></svg>'), false);
		assert.equal(isValidPluginSvgIcon('<svg><rect fill="u\\72 l(evil)"/></svg>'), false);
	});

	it("rejects unknown HTML5 named entities such as &ReverseSolidus; fail-closed", () => {
		assert.equal(
			isValidPluginSvgIcon('<svg><rect style=\'background:u&ReverseSolidus;72 l("https&ReverseSolidus;3a &ReverseSolidus;2f &ReverseSolidus;2f evil.com/x")\'/></svg>'),
			false,
		);
	});

	it("accepts clean static SVG icons with xmlns, gradients, local #id references, and multiline attributes", () => {
		assert.equal(
			isValidPluginSvgIcon('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>'),
			true,
		);
		assert.equal(
			isValidPluginSvgIcon(
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g1"><stop offset="0%" stop-color="#000"/><stop offset="100%" stop-color="#fff"/></linearGradient></defs><rect width="24" height="24" fill="url(#g1)" style="stroke: currentColor; fill: url(\'#g1\')"/><path d="M4 4h16" data-online="true"/></svg>',
			),
			true,
		);
		assert.equal(
			isValidPluginSvgIcon('<svg\nxmlns="http://www.w3.org/2000/svg"\nviewBox="0 0 16 16"><title>Gear</title><circle\ncx="8"\ncy="8"\nr="4"/></svg>'),
			true,
		);
	});

	it("accepts valid self-closing <svg ... /> icons", () => {
		assert.equal(isValidPluginSvgIcon('<svg data-selection-icon="true" />'), true);
		assert.equal(isValidPluginSvgIcon("<svg/>"), true);
	});

	it("rejects malicious, trailing, duplicate, or nested self-closing <svg ... /> payloads", () => {
		assert.equal(isValidPluginSvgIcon('<svg onload="alert(1)" />'), false);
		assert.equal(isValidPluginSvgIcon("<svg/><script>alert(1)</script>"), false);
		assert.equal(isValidPluginSvgIcon("<svg/>trailing"), false);
		assert.equal(isValidPluginSvgIcon("<svg><svg/></svg>"), false);
		assert.equal(isValidPluginSvgIcon("<svg></svg><svg/>"), false);
	});
});
