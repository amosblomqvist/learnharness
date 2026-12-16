import childProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, join } from "node:path";
import { after } from "node:test";

/** Use the same synthetic ACP server for discovery, version checks and turns.
 * Windows direct spawn cannot execute the POSIX launcher. Intercept only the
 * test's placeholder and run the fixture with Node, preserving pipes and args. */
export function installAgyHostFixture(bin: string, script: string) {
	const oldPath = process.env.PATH;
	process.env.PATH = [bin, oldPath].join(delimiter);
	after(() => { process.env.PATH = oldPath; });
	if (process.platform !== "win32") {
		writeFileSync(join(bin, "agy"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o700 });
		return;
	}
	const launcher = join(bin, "agy.exe");
	writeFileSync(launcher, "");
	const { spawn, execFile } = childProcess;
	const runFixture = {
		apply(target, receiver, args) {
			if (args[0] === launcher) {
				args[0] = process.execPath;
				args[1] = [script, ...args[1]];
			}
			return Reflect.apply(target, receiver, args);
		},
	} satisfies ProxyHandler<typeof spawn | typeof execFile>;
	childProcess.spawn = new Proxy<typeof spawn>(spawn, runFixture);
	childProcess.execFile = new Proxy<typeof execFile>(execFile, runFixture);
	syncBuiltinESMExports();
	after(() => {
		Object.assign(childProcess, { spawn, execFile });
		syncBuiltinESMExports();
	});
}
