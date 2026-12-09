import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { GET, dynamic } = await import("../app/healthz/route.ts");

describe("GET /healthz", () => {
	it("answers 204 with no body and no caching", async () => {
		const res = await GET();
		assert.equal(res.status, 204);
		assert.equal(res.headers.get("cache-control"), "no-store");
		assert.equal(await res.text(), "");
		assert.equal(dynamic, "force-dynamic");
	});
});
