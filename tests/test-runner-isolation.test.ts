import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTestEnvironment } from "../scripts/run-tests.mjs";

const live = path.resolve(import.meta.dirname, "../data");

test("test runner redirects data, auth and home before imports", () => {
  const { env, directory } = createTestEnvironment({
    PATH: process.env.PATH,
    NODE_ENV: "development",
    HOME: os.homedir(),
    LH_DATA_DIR: live,
    LH_AUTH_FILE: path.join(live, "auth.json"),
    LH_IGNORE_ENV_KEYS: "1",
    OPENAI_API_KEY: "do-not-inherit",
  });
  try {
    assert.equal(env.NODE_ENV, "test");
    assert.equal(env.LH_DATA_DIR, path.join(directory, "data"));
    assert.equal(env.LH_AUTH_FILE, path.join(directory, "auth.json"));
    assert.equal(env.HOME, directory);
    assert.equal(path.dirname(directory), path.resolve(import.meta.dirname, "../.test-runtime"));
    assert.equal(env.TMPDIR, path.join(directory, "tmp"));
    assert.equal(env.TMP, env.TMPDIR);
    assert.equal(env.TEMP, env.TMPDIR);
    assert.ok(fs.statSync(env.TMPDIR).isDirectory());
    assert.equal(env.LH_IGNORE_ENV_KEYS, undefined, "fixture keys must remain usable in tests");
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.notEqual(env.LH_DATA_DIR, live);
    assert.ok(fs.statSync(directory).isDirectory());
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
