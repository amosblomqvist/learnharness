import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

/** For serial tests: scope the process home used by source resolution. */
export function useScratchHome(t: TestContext): string {
	const home = mkdtempSync(join(tmpdir(), "lh-test-home-"));
	const previousHome = process.env.HOME;
	const previousProfile = process.env.USERPROFILE;
	process.env.HOME = home;
	process.env.USERPROFILE = home;
	t.after(() => {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		if (previousProfile === undefined) delete process.env.USERPROFILE;
		else process.env.USERPROFILE = previousProfile;
		rmSync(home, { recursive: true, force: true });
	});
	return home;
}
