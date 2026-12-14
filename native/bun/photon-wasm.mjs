// Embeds Photon's WASM in the Bun executable. Under Bun, photon_rs.js reads
// photon_rs_bg.wasm at a path baked in at build time (this checkout), so
// src/agent/image-processing/photon.mjs redirects that read to this copy.
import wasm from "../../node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm" with { type: "file" };

globalThis.__lhPhotonWasm = wasm;
