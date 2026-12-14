import type { SimulationSnapshot, SimulationOutput, SimulationResult } from "@/src/core";

export type Run = { setup: Omit<SimulationSnapshot, "recent">; output: SimulationOutput };
let connection: Promise<IDBDatabase> | undefined;
function open() {
	return (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open("learnharness.simulations", 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore("index");
			request.result.createObjectStore("runs");
		};
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve(request.result);
	}));
}
export async function listRuns(chatId: string): Promise<SimulationResult[]> {
	const db = await open();
	return new Promise((resolve, reject) => {
		const req = db
			.transaction("index")
			.objectStore("index")
			.getAll(IDBKeyRange.bound([chatId, 0], [chatId, Infinity]));
		req.onerror = () => reject(req.error);
		req.onsuccess = () => resolve(req.result);
	});
}
export async function loadRun(chatId: string, id: number): Promise<Run> {
	const db = await open();
	return new Promise((resolve, reject) => {
		const req = db.transaction("runs").objectStore("runs").get([chatId, id]);
		req.onerror = () => reject(req.error);
		req.onsuccess = () => (req.result ? resolve(req.result) : reject(Error("Run unavailable")));
	});
}
export async function saveRun(
	chatId: string,
	snapshot: SimulationSnapshot,
	output: SimulationOutput,
): Promise<SimulationResult> {
	const db = await open();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(["index", "runs"], "readwrite");
		const index = tx.objectStore("index");
		const req = index.openKeyCursor(IDBKeyRange.bound([chatId, 0], [chatId, Infinity]), "prev");
		const { model, values, mode, revision } = snapshot;
		let summary: SimulationResult;
		req.onsuccess = () => {
			const run = req.result ? Number((req.result.key as IDBValidKey[])[1]) + 1 : 1;
			const key = [chatId, run];
			summary = {
				run,
				title: model.title,
				controls: model.controls.map((c) => c.label + (c.unit && !c.label.includes(c.unit) ? " (" + c.unit + ")" : "")),
				values,
				columns: model.columns,
				last: output.rows.at(-1)!,
			};
			index.add(summary, key);
			tx.objectStore("runs").add({ setup: { model, values, mode, revision }, output }, key);
		};
		tx.oncomplete = () => resolve(summary);
		tx.onabort = () => reject(tx.error);
	});
}
