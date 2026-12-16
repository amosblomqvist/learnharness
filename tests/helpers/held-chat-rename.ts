import fs from "node:fs";

/** Model persistent Windows sharing on exactly one synchronous store call.
 * Restore the platform before the host can spawn its synthetic ACP process. */
export function withHeldChatRename<T>(file: string, write: () => T): T {
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	const rename = fs.renameSync;
	try {
		Object.defineProperty(process, "platform", { value: "win32" });
		fs.renameSync = (...args) => {
			if (args[1] === file) throw Object.assign(new Error("fixture sharing violation"), { code: "EPERM" });
			rename(...args);
		};
		return write();
	} finally {
		fs.renameSync = rename;
		Object.defineProperty(process, "platform", platform);
	}
}
