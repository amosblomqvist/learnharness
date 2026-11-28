import assert from "node:assert/strict";
import { createRequire, default as Module } from "node:module";
import * as path from "node:path";
import test from "node:test";
import { browserServiceBinary } from "../src/agent/subagents/headless.ts";

const require = createRequire(import.meta.url);

test("browser service resolves installed Electron without executing its bundled entrypoint", () => {
  const loader = Module as unknown as { _load: (request: string, ...args: unknown[]) => unknown };
  const original = loader._load;
  loader._load = function (this: unknown, request: string, ...args: unknown[]) {
    if (request === "electron") throw new Error("Electron's bundled entrypoint has no package directory");
    return Reflect.apply(original, this, [request, ...args]);
  };
  try {
    assert.equal(browserServiceBinary(), path.join(path.dirname(require.resolve("electron/package.json")), "dist", "electron"));
  } finally {
    loader._load = original;
  }
});
