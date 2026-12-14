import * as fs from "node:fs";
import * as os from "node:os";
import osDefault from "node:os";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

const testData = fs.mkdtempSync(path.join(os.tmpdir(), "lh-vertex-catalog-"));
process.env.LH_DATA_DIR = testData;
after(() => fs.rmSync(testData, { recursive: true, force: true }));

const { catalogContextLimits, catalogProviders, modelCatalog } = await import("../src/server/model-catalog.ts");
import { ANTIGRAVITY_PROVIDER } from "../src/core/contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "../src/core/contracts/claude-code.ts";
const { GOOGLE_VERTEX_PROVIDER, googleVertexAvailable, providerKeyPresent } = await import("../src/server/keys.ts");

const VERTEX_ENV = [
	"GOOGLE_CLOUD_API_KEY",
	"GOOGLE_CLOUD_PROJECT",
	"GCLOUD_PROJECT",
	"GOOGLE_CLOUD_LOCATION",
	"GOOGLE_APPLICATION_CREDENTIALS",
	"GEMINI_API_KEY",
	"LH_IGNORE_ENV_KEYS",
	"HOME",
	"USERPROFILE",
] as const;

const saved: Record<string, string | undefined> = {};
let scratch = "";
let adcFile = "";

beforeEach(() => {
	for (const name of VERTEX_ENV) {
		saved[name] = process.env[name];
		delete process.env[name];
	}
	scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-vertex-adc-"));
	// Point the default ADC lookup at an empty home so a developer's real
	// gcloud login can never leak into these tests.
	process.env.HOME = scratch;
	process.env.USERPROFILE = scratch;
	adcFile = path.join(scratch, "adc.json");
	fs.writeFileSync(adcFile, "{}");
});

afterEach(() => {
	mock.restoreAll();
	syncBuiltinESMExports();
	for (const name of VERTEX_ENV) {
		if (saved[name] === undefined) delete process.env[name];
		else process.env[name] = saved[name];
	}
	fs.rmSync(scratch, { recursive: true, force: true });
});

const vertexModels = () => modelCatalog().models.filter((m) => m.provider === GOOGLE_VERTEX_PROVIDER);
const vertexLimits = () => [...catalogContextLimits().keys()].filter((k) => k.startsWith(`${GOOGLE_VERTEX_PROVIDER}:`));
const vertexRow = () => catalogProviders().find((p) => p.id === GOOGLE_VERTEX_PROVIDER);

describe("google-vertex catalog federation", () => {
	it("names the provider google-vertex", () => {
		assert.equal(GOOGLE_VERTEX_PROVIDER, "google-vertex");
	});

	it("stays absent when nothing is configured", () => {
		assert.equal(googleVertexAvailable(), false);
		assert.equal(providerKeyPresent(GOOGLE_VERTEX_PROVIDER), false);
		assert.equal(vertexRow()?.keyPresent, false);
		assert.deepEqual(vertexModels(), []);
		assert.deepEqual(vertexLimits(), []);
	});

	it("stays absent with ADC and project but no location", () => {
		process.env.GOOGLE_APPLICATION_CREDENTIALS = adcFile;
		process.env.GOOGLE_CLOUD_PROJECT = "my-project";
		assert.equal(googleVertexAvailable(), false);
		assert.deepEqual(vertexModels(), []);
	});

	it("stays absent with ADC and location but no project", () => {
		process.env.GOOGLE_APPLICATION_CREDENTIALS = adcFile;
		process.env.GOOGLE_CLOUD_LOCATION = "us-central1";
		assert.equal(googleVertexAvailable(), false);
	});

	it("stays absent when the ADC file does not exist", () => {
		process.env.GOOGLE_APPLICATION_CREDENTIALS = path.join(scratch, "missing.json");
		process.env.GOOGLE_CLOUD_PROJECT = "my-project";
		process.env.GOOGLE_CLOUD_LOCATION = "us-central1";
		assert.equal(googleVertexAvailable(), false);
		assert.deepEqual(vertexModels(), []);
	});

	it("stays absent when the ADC path is a directory", () => {
		process.env.GOOGLE_APPLICATION_CREDENTIALS = scratch;
		process.env.GOOGLE_CLOUD_PROJECT = "my-project";
		process.env.GOOGLE_CLOUD_LOCATION = "us-central1";
		assert.equal(googleVertexAvailable(), false);
	});

	for (const projectVar of ["GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"] as const) {
		it(`federates models and context limits with ADC + ${projectVar} + location`, () => {
			process.env.GOOGLE_APPLICATION_CREDENTIALS = adcFile;
			process.env[projectVar] = "my-project";
			process.env.GOOGLE_CLOUD_LOCATION = "us-central1";
			assert.equal(googleVertexAvailable(), true);
			assert.equal(providerKeyPresent(GOOGLE_VERTEX_PROVIDER), true);
			assert.equal(vertexRow()?.keyPresent, true);
			assert.equal(vertexRow()?.envVar, "");
			assert.ok(vertexModels().length > 0, "vertex models federate");
			assert.ok(vertexLimits().length > 0, "vertex context limits federate");
		});
	}

	it("falls back to the default gcloud ADC file under the home directory", () => {
		const dir = path.join(scratch, ".config", "gcloud");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "application_default_credentials.json"), "{}");
		process.env.GOOGLE_CLOUD_PROJECT = "my-project";
		process.env.GOOGLE_CLOUD_LOCATION = "us-central1";
		assert.equal(googleVertexAvailable(), true);
	});

	it("federates with GOOGLE_CLOUD_API_KEY alone", () => {
		process.env.GOOGLE_CLOUD_API_KEY = "vertex-key";
		assert.equal(googleVertexAvailable(), true);
		assert.ok(vertexModels().length > 0);
		assert.ok(vertexLimits().length > 0);
	});

	it("ignores a blank GOOGLE_CLOUD_API_KEY", () => {
		process.env.GOOGLE_CLOUD_API_KEY = "   ";
		assert.equal(googleVertexAvailable(), false);
	});

	it("LH_IGNORE_ENV_KEYS=1 hides both the API key and ADC configuration", () => {
		process.env.LH_IGNORE_ENV_KEYS = "1";
		process.env.GOOGLE_CLOUD_API_KEY = "vertex-key";
		assert.equal(googleVertexAvailable(), false);
		assert.deepEqual(vertexModels(), []);
		process.env.GOOGLE_APPLICATION_CREDENTIALS = adcFile;
		process.env.GOOGLE_CLOUD_PROJECT = "my-project";
		process.env.GOOGLE_CLOUD_LOCATION = "us-central1";
		assert.equal(googleVertexAvailable(), false);
		assert.deepEqual(vertexLimits(), []);
	});

	it("preserves the other catalog providers and keeps vertex config from federating them", () => {
		process.env.GOOGLE_CLOUD_API_KEY = "vertex-key";
		const ids = catalogProviders().map((p) => p.id);
		for (const id of [CLAUDE_CODE_PROVIDER, ANTIGRAVITY_PROVIDER, "chatgpt", "google", "openrouter"]) {
			assert.ok(ids.includes(id), `${id} row still listed`);
		}
		assert.equal(new Set(ids).size, ids.length, "no duplicate provider rows");
		assert.equal(providerKeyPresent("google"), false, "GOOGLE_CLOUD_API_KEY does not satisfy the plain google provider");
	});

	it("reports unavailable instead of throwing when the home directory cannot be resolved", () => {
		process.env.GOOGLE_CLOUD_PROJECT = "my-project";
		process.env.GOOGLE_CLOUD_LOCATION = "us-central1";
		mock.method(osDefault, "homedir", () => {
			throw new Error("ENOENT: no home directory");
		});
		syncBuiltinESMExports();
		assert.throws(() => os.homedir(), /no home directory/, "the stub is live on the ESM namespace");
		assert.equal(googleVertexAvailable(), false);
		assert.equal(vertexRow()?.keyPresent, false);
		const ids = catalogProviders().map((p) => p.id);
		for (const id of [CLAUDE_CODE_PROVIDER, ANTIGRAVITY_PROVIDER, "chatgpt", "google", "openrouter"]) {
			assert.ok(ids.includes(id), `${id} row still listed`);
		}
	});
});
