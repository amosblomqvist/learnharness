import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { it } from "node:test";
import { createPluginApiReference, writePluginApiReference } from "../scripts/build-plugin-api-reference.mjs";

function fixture(run: (root: string, write: (file: string, text: string) => void) => void) {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-api-reference-test-")));
	const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
	try { run(root, write); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

it("indexes aliased public exports, nested members, overloads, inheritance and supporting declarations without runtime-helper claims", () => fixture((root, write) => {
	write("index.d.ts", 'export type { Api as PublicApi } from "./contracts.ts"; export type * from "./ui.ts";');
	write("contracts.d.ts", '/** Own API. */ export interface Api extends Base { readonly events: { on(listener: (event: Event) => void): () => void }; send<T>(value: T): Promise<T>; send(value: string): string; optional?: boolean } interface Base { inherited: string } type Event = { type: "ok"; value: number } | { type: "error"; message: string }; export declare function privateRuntimeHelper(): void;');
	write("ui.d.ts", 'declare const brand: unique symbol; export interface Target { readonly [brand]: true } export interface Widget<T> { update(value: Partial<T>): void; dispose(): void }');
	const reference = createPluginApiReference({ sdk: root });
	assert.match(reference.pages.get("README.md")!, /\[PublicApi\]\(contracts.md#api\)/);
	assert.doesNotMatch(reference.pages.get("README.md")!, /privateRuntimeHelper/);
	assert.match(reference.pages.get("contracts.md")!, /exported as `PublicApi`/);
	const api = reference.inventory.find((entry: { name: string }) => entry.name === "Api")!;
	assert.deepEqual(api.exports, ["PublicApi"]);
	assert.equal(api.members.filter((member: { key: string }) => member.key === "send").length, 2);
	assert.ok(api.members.some((member: { key: string }) => member.key === "events.on"));
	assert.match(reference.pages.get("contracts.md")!, /### Api events.on/);
	assert.match(reference.pages.get("contracts.md")!, /\*\*Returns:\*\* `\(\) => void`/);
	for (const name of ["Base", "Event", "brand"]) assert.ok(reference.inventory.some((entry: { name: string; public: boolean }) => entry.name === name && !entry.public));
	assert.deepEqual([...createPluginApiReference({ sdk: root }).pages], [...reference.pages]);
}));

it("does not follow declaration imports outside the SDK", () => fixture((root, write) => {
	write("outside.d.ts", "export interface Private { SECRET_PRIVATE_SENTINEL: string }");
	write("sdk/index.d.ts", 'import type { Private } from "../outside.ts"; export interface Public { value: Private }');
	assert.throws(() => createPluginApiReference({ sdk: path.join(root, "sdk") }), /Refusing.*outside or missing SDK/);
}));

it("refuses source and output links and writing over the input SDK", () => fixture((root, write) => {
	write("sdk/index.d.ts", "export interface Api { readonly value: string }");
	write("keep.txt", "preserve");
	fs.symlinkSync(path.join(root, "keep.txt"), path.join(root, "sdk/linked.d.ts"));
	assert.throws(() => createPluginApiReference({ sdk: path.join(root, "sdk") }), /Refusing.*symlink/);
	fs.unlinkSync(path.join(root, "sdk/linked.d.ts"));
	assert.throws(() => writePluginApiReference({ sdk: path.join(root, "sdk"), output: path.join(root, "sdk") }), /Refusing/);
	fs.mkdirSync(path.join(root, "output")); fs.symlinkSync(path.join(root, "keep.txt"), path.join(root, "output/README.md"));
	assert.throws(() => writePluginApiReference({ sdk: path.join(root, "sdk"), output: path.join(root, "output") }), /Refusing.*symlink/);
	assert.equal(fs.readFileSync(path.join(root, "keep.txt"), "utf8"), "preserve");
}));

