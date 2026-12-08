#!/usr/bin/env node
// This wrapper is independent of the caller's working directory and npm stdout.
import { register } from "tsx/esm/api";
register();
try {
	const { main } = await import("../src/mcp/cli.ts");
	await main();
} catch (error) {
	console.error("[mcp]", error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
