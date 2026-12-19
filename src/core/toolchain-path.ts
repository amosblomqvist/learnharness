/**
 * THE APP'S TOOLCHAIN PATH (2026-12-08)
 *
 * An app launched from the Dock or Finder inherits launchd's minimal PATH
 * (`/usr/bin:/bin:/usr/sbin:/sbin`), not the user's shell PATH. Tools the
 * learner installed are therefore invisible to the app's child processes: a
 * coding-question test that runs `node` fails with `spawn node ENOENT`, and
 * `python3` resolves to the system Python instead of the installed one — the
 * teacher then writes the system interpreter into the test recipe and
 * rejects code the learner's own tools accept (issue #1011).
 *
 * The app already knows the standard install locations: the Claude Code
 * lookup searches them (`src/agent/claude-code/binary.ts`). This module is
 * that list, shared, and the PATH the app's child processes run with: the
 * install locations go in front of the system's own directories (a desktop
 * launch's PATH IS those directories), while a launch from a terminal keeps
 * its own entries in front.
 *
 * Shell-free on purpose: no login shell is executed, so a shell profile never
 * runs inside the app. Version managers that install into per-version
 * directories of their own (nvm, pyenv, asdf) are NOT covered — those exist
 * only on the shell PATH.
 *
 * Pure: no node builtins, no IO, browser-safe (the shell may import it).
 */

export type ToolchainLookup = {
	/** The environment the app was launched with. */
	env: Record<string, string | undefined>;
	platform: NodeJS.Platform;
	/** The learner's home directory. */
	homeDir: string;
};

/** Join path segments with the platform's separator, without a node builtin. */
function join(separator: string, base: string, ...segments: string[]): string {
	const trimmed = base.replace(/[\\/]+$/, "");
	// A base that is nothing but separators is the root itself ("/" or "\").
	const head = trimmed || base;
	return head ? [head, ...segments].join(separator) : segments.join(separator);
}

/**
 * A Windows install root (WinGet's link directory, Scoop's shims) is only
 * usable when it is fully qualified: a drive-qualified path ("D:\Tools") or a
 * UNC share ("\\server\share"). A drive-relative ("D:Tools") or a
 * root-relative ("\Tools") path depends on the process cwd, so it falls back
 * to the location under the learner's home.
 */
function windowsInstallRoot(root: string | undefined, fallback: string): string {
	if (!root) return fallback;
	if (/^[A-Za-z]:[\\/]/.test(root)) return root;
	if (/^\\\\[^\\/]+[\\/][^\\/]/.test(root)) return root;
	return fallback;
}

/** The PATH separator for a platform. */
function separatorFor(platform: NodeJS.Platform): string {
	return platform === "win32" ? ";" : ":";
}

/**
 * The standard install locations a desktop launch's PATH misses: the user's
 * own tools (native installers, npm's global bin, Homebrew, WinGet, Scoop,
 * Nix profiles).
 */
export function knownToolchainDirs({ env, platform, homeDir }: ToolchainLookup): string[] {
	if (platform === "win32") {
		const appData = env.APPDATA ?? join("\\", homeDir, "AppData", "Roaming");
		const npmPrefix = env.npm_config_prefix ?? join("\\", appData, "npm");
		const localAppData = windowsInstallRoot(env.LOCALAPPDATA, join("\\", homeDir, "AppData", "Local"));
		const scoop = windowsInstallRoot(env.SCOOP, join("\\", homeDir, "scoop"));
		return [
			join("\\", homeDir, ".local", "bin"),
			join("\\", homeDir, ".claude", "local"),
			// WinGet's link directory and Scoop's shims hold the learner's own
			// tools on Windows; they are only on PATH after shell init.
			join("\\", localAppData, "Microsoft", "WinGet", "Links"),
			join("\\", scoop, "shims"),
			npmPrefix,
			// `npm install -g @anthropic-ai/claude-code` puts only claude.cmd /
			// claude.ps1 shims in the prefix; the native claude.exe they launch
			// lives inside the package.
			join("\\", npmPrefix, "node_modules", "@anthropic-ai", "claude-code", "bin"),
		];
	}
	const npmBin = env.npm_config_prefix
		? join("/", env.npm_config_prefix, "bin")
		: join("/", homeDir, ".npm-global", "bin");
	return [
		join("/", homeDir, ".local", "bin"),
		join("/", homeDir, ".claude", "local"),
		npmBin,
		// Homebrew (Apple Silicon and Intel) and the classic local install.
		"/opt/homebrew/bin",
		"/usr/local/bin",
		// Nix (home-manager with useUserPackages, standalone home-manager /
		// nix profile, NixOS/nix-darwin system packages). These are only on
		// PATH after shell init, so desktop launches never see them.
		...(env.USER ? [join("/", "/etc/profiles/per-user", env.USER, "bin")] : []),
		join("/", homeDir, ".nix-profile", "bin"),
		"/run/current-system/sw/bin",
	];
}

/**
 * The directories a desktop launch inherits: launchd's minimal PATH. The
 * install locations go in front of these, so the learner's own tools win.
 */
const LAUNCH_SYSTEM_DIRS = ["/bin", "/sbin", "/usr/bin", "/usr/sbin"];

/**
 * The PATH the app's child processes run with: the launch PATH with the
 * standard install locations inserted in front of the system's own
 * directories, and without repeats.
 *
 * A desktop launch's PATH IS the system's directories, so the install
 * locations come first there. A launch from a terminal keeps its own entries
 * in front — the learner's PATH already puts their tools first.
 */
export function toolchainPath(lookup: ToolchainLookup): string {
	const separator = separatorFor(lookup.platform);
	const launch = (lookup.env.PATH ?? "").split(separator).filter(Boolean);
	const systemStart = lookup.platform === "win32"
		? -1
		: launch.findIndex((dir) => LAUNCH_SYSTEM_DIRS.includes(dir));
	const head = systemStart === -1 ? launch : launch.slice(0, systemStart);
	const tail = systemStart === -1 ? [] : launch.slice(systemStart);
	const seen = new Set<string>();
	const dirs: string[] = [];
	for (const dir of [...head, ...knownToolchainDirs(lookup), ...tail]) {
		if (seen.has(dir)) continue;
		seen.add(dir);
		dirs.push(dir);
	}
	return dirs.join(separator);
}
