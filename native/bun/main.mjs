/**
 * The native macOS app's one JavaScript executable (Contents/MacOS/lh-server).
 * scripts/build-native-macos.mjs compiles this file, the server and every
 * dependency with Bun into a single binary; the app bundle has no Node runtime
 * and no node_modules.
 *
 *   LH_NATIVE_ROLE unset    the host (native/host.cjs), started by the Cocoa app
 *   LH_NATIVE_ROLE=server   the Hono server (src/http/server.ts), started by the host
 *   LH_NATIVE_ROLE=selftest checks of workers, addons and pdfjs (selftest.mjs)
 *
 * Both roles are the same file, so the host starts the server with
 * process.execPath. Image workers are separate entry points in the same
 * executable (native/bun/*-worker.mjs).
 */
import { registerLazyBedrockProvider } from "@earendil-works/pi-ai/lazy-bedrock-provider";
import { registerLazyOAuthFlows } from "@earendil-works/pi-ai/lazy-oauth";
import "./photon-wasm.mjs";

// pi-ai reaches its OAuth flows and the Bedrock client through variable
// imports of its own files, which a bundle does not contain. These register
// literal imports instead, so the code is inside the executable.
registerLazyOAuthFlows();
registerLazyBedrockProvider();

const role = process.env.LH_NATIVE_ROLE;
if (role === "server") await import("../../src/http/server.ts");
else if (role === "selftest") await import("./selftest.mjs");
else await import("../host.cjs");
