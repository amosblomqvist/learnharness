import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { visualIdValid, type SelectionVisual } from "../core/selection-visuals.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** Separate session-owned artifacts avoid racing transcript writes. One server
 * owns a profile; never recreate a deleted session from a late worker result. */
export function createSelectionVisualStore(root = path.join(PATHS.data, "visualizations")) {
	const directory = (chatId: string) => {
		if (!visualIdValid(chatId)) throw new Error("Invalid session ID");
		return path.join(root, chatId);
	};
	const file = (chatId: string, id: string) => {
		if (!visualIdValid(id)) throw new Error("Invalid visualization ID");
		return path.join(directory(chatId), `${id}.json`);
	};
	return {
		read(chatId: string, id: string): SelectionVisual | null {
			const target = file(chatId, id);
			let raw: string;
			try { raw = fs.readFileSync(target, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
			const result = JSON.parse(raw) as SelectionVisual;
			if (result.version !== 1 || result.id !== id || result.chatId !== chatId) throw new Error("Unsupported visualization record");
			return result;
		},
		list(chatId: string): SelectionVisual[] {
			const dir = directory(chatId);
			if (!fs.existsSync(dir)) return [];
			return fs.readdirSync(dir).filter(name => name.endsWith(".json")).map(name => this.read(chatId, name.slice(0, -5))!).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
		},
		write(record: SelectionVisual): void {
			fs.mkdirSync(directory(record.chatId), { recursive: true });
			writeFileAtomicSync(file(record.chatId, record.id), JSON.stringify(record));
		},
		removeChat(chatId: string): void { fs.rmSync(directory(chatId), { recursive: true, force: true }); },
	};
}
export const selectionVisualStore = createSelectionVisualStore();
