// Entry point of the learner-image-worker thread in the Bun executable (lib/bun-standalone.ts).
import "./photon-wasm.mjs";
import "../../src/agent/image-processing/learner-image-worker.mjs";
