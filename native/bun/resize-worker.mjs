// Entry point of the resize-worker thread in the Bun executable (lib/bun-standalone.ts).
import "./photon-wasm.mjs";
import "../../src/agent/image-processing/resize-worker.mjs";
