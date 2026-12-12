import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GOOGLE_VERTEX_PROVIDER, googleVertexAvailable, providerKeyPresent } from "../src/server/keys.ts";
import { catalogContextLimits, catalogProviders, modelCatalog } from "../src/server/model-catalog.ts";

const VERTEX_ENV_VARS = [
	"GOOGLE_CLOUD_API_KEY",
	"GOOGLE_CLOUD_PROJECT",
	"GCLOUD_PROJECT",
	"GOOGLE_CLOUD_LOCATION",
	"GOOGLE_APPLICATION_CREDENTIALS",
	"LH_IGNORE_ENV_KEYS",
] as const;

function withVertexEnv(overrides: Partial<Record<(typeof VERTEX_ENV_VARS)[number], string | undefined>>, fn: () => void): void {
	const saved = Object.fromEntries(VERTEX_ENV_VARS.map((k) => [k, process.env[k]]));
	try {
		for (const k of VERTEX_ENV_VARS) delete process.env[k];
		for (const [k, v] of Object.entries(overrides)) {
			if (v !== undefined) process.env[k] = v;
		}
		fn();
	} finally {
		for (const k of VERTEX_ENV_VARS) {
			if (saved[k] === undefined) delete process.env[k];
			else process.env[k] = saved[k];
		}
	}
}

describe("google-vertex catalog federation", () => {
	it("stays absent from modelCatalog() when neither API key nor ADC+project+location is configured", () => {
		withVertexEnv({ GOOGLE_APPLICATION_CREDENTIALS: "/nonexistent/vertex-adc.json" }, () => {
			assert.equal(googleVertexAvailable(), false);
			assert.equal(providerKeyPresent(GOOGLE_VERTEX_PROVIDER), false);
			assert.equal(catalogProviders().find((p) => p.id === GOOGLE_VERTEX_PROVIDER)?.keyPresent, false);
			assert.ok(!modelCatalog().models.some((m) => m.provider === GOOGLE_VERTEX_PROVIDER));
		});
	});

	it("federates models and context limits when ADC file, project, and location are present", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-vertex-"));
		const adcFile = path.join(tmpDir, "adc.json");
		fs.writeFileSync(adcFile, "{}");
		try {
			withVertexEnv(
				{
					GOOGLE_CLOUD_PROJECT: "test-project",
					GOOGLE_CLOUD_LOCATION: "global",
					GOOGLE_APPLICATION_CREDENTIALS: adcFile,
				},
				() => {
					assert.equal(googleVertexAvailable(), true);
					assert.equal(providerKeyPresent(GOOGLE_VERTEX_PROVIDER), true);
					assert.equal(catalogProviders().find((p) => p.id === GOOGLE_VERTEX_PROVIDER)?.keyPresent, true);
					const vertexModels = modelCatalog().models.filter((m) => m.provider === GOOGLE_VERTEX_PROVIDER);
					assert.ok(vertexModels.length > 0, "expected google-vertex models in modelCatalog()");
					const limits = catalogContextLimits();
					assert.ok(limits.has(`${GOOGLE_VERTEX_PROVIDER}:${vertexModels[0]!.id}`));
				},
			);

			withVertexEnv(
				{
					GCLOUD_PROJECT: "fallback-project",
					GOOGLE_CLOUD_LOCATION: "us-central1",
					GOOGLE_APPLICATION_CREDENTIALS: adcFile,
				},
				() => {
					assert.equal(googleVertexAvailable(), true);
				},
			);

			withVertexEnv(
				{
					GOOGLE_CLOUD_PROJECT: "test-project",
					GOOGLE_APPLICATION_CREDENTIALS: adcFile,
				},
				() => {
					assert.equal(googleVertexAvailable(), false, "location is required for ADC");
				},
			);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("federates with GOOGLE_CLOUD_API_KEY and respects LH_IGNORE_ENV_KEYS=1", () => {
		withVertexEnv({ GOOGLE_CLOUD_API_KEY: "test-vertex-api-key" }, () => {
			assert.equal(googleVertexAvailable(), true);
			assert.equal(providerKeyPresent(GOOGLE_VERTEX_PROVIDER), true);
		});

		withVertexEnv({ GOOGLE_CLOUD_API_KEY: "test-vertex-api-key", LH_IGNORE_ENV_KEYS: "1" }, () => {
			assert.equal(googleVertexAvailable(), false);
			assert.equal(providerKeyPresent(GOOGLE_VERTEX_PROVIDER), false);
			assert.equal(catalogProviders().find((p) => p.id === GOOGLE_VERTEX_PROVIDER)?.keyPresent, false);
		});
	});
});
