import type { LocalCliId, LocalCliOptions } from "../core/local-cli.ts";

const KEY = Symbol.for("lh.local-cli-options");
const shared = globalThis as typeof globalThis & { [KEY]?: (id: LocalCliId) => LocalCliOptions };
export function configureLocalCliOptions(read: (id: LocalCliId) => LocalCliOptions): void { shared[KEY] = read; }
export function localCliOptions(id: LocalCliId): LocalCliOptions { return shared[KEY]?.(id) ?? {}; }
