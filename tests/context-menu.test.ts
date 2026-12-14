import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { it } from "node:test";
const { contextMenuTemplate, attachContextMenu } = createRequire(import.meta.url)("../electron/context-menu.cjs");

type Item = { label?: string; role?: string; type?: string; enabled?: boolean; click?: () => void };

const allEdits = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true };

function fixture() {
	const calls: unknown[][] = [];
	const webContents = Object.assign(new EventEmitter(), {
		replaceMisspelling: (word: string) => calls.push(["replaceMisspelling", word]),
		session: { addWordToSpellCheckerDictionary: (word: string) => calls.push(["addWord", word]) },
	});
	return { webContents, calls };
}

function shape(template: Item[]) {
	return template.map((item) => item.type === "separator" ? "---" : item.role ?? `${item.label}${item.enabled === false ? " (disabled)" : ""}`);
}

it("Korean labels the edit commands and keeps their roles", () => {
	const { webContents } = fixture();
	const template: Item[] = contextMenuTemplate({ isEditable: true, misspelledWord: "teh", dictionarySuggestions: [], editFlags: allEdits }, webContents, "ko");
	assert.deepEqual(template.map((item) => item.type === "separator" ? "---" : `${item.role ?? ""}:${item.label}`),
		[":맞춤법 제안 없음", "cut:잘라내기", "copy:복사", "paste:붙여넣기", "---", "selectAll:모두 선택"]);
	// An unknown language falls back to Electron's own role labels.
	const fallback: Item[] = contextMenuTemplate({ isEditable: true, misspelledWord: "", dictionarySuggestions: [], editFlags: allEdits }, webContents, "xx");
	assert.ok(fallback.every((item) => item.label === undefined));
});

it("non-editable right-clicks keep no menu", () => {
	const { webContents } = fixture();
	assert.equal(contextMenuTemplate({ isEditable: false, misspelledWord: "", dictionarySuggestions: [], editFlags: allEdits }, webContents), null);
});

it("an editable field offers the edit commands, enabled by the renderer's edit flags", () => {
	const { webContents } = fixture();
	const template: Item[] = contextMenuTemplate({ isEditable: true, misspelledWord: "", dictionarySuggestions: [], editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true } }, webContents);
	assert.deepEqual(shape(template), ["cut", "copy", "paste", "---", "selectAll"]);
	assert.deepEqual(template.filter((item) => item.role).map((item) => item.enabled), [false, false, true, true]);
});

it("a misspelled word offers suggestions and edit commands without Add to Dictionary", () => {
	const { webContents, calls } = fixture();
	const template: Item[] = contextMenuTemplate({ isEditable: true, misspelledWord: "misspeled", dictionarySuggestions: ["misspelled", "dispelled"], editFlags: allEdits }, webContents);
	assert.deepEqual(shape(template), ["misspelled", "dispelled", "cut", "copy", "paste", "---", "selectAll"]);
	assert.deepEqual(calls, []);
	template[1]!.click!();
	assert.deepEqual(calls, [["replaceMisspelling", "dispelled"]]);
});

it("a misspelled word without suggestions says so and offers only the edit commands", () => {
	const { webContents, calls } = fixture();
	const template: Item[] = contextMenuTemplate({ isEditable: true, misspelledWord: "qzxv", dictionarySuggestions: [], editFlags: allEdits }, webContents);
	assert.deepEqual(shape(template), ["No Spelling Suggestions (disabled)", "cut", "copy", "paste", "---", "selectAll"]);
	assert.deepEqual(calls, []);
});

it("the window's context-menu event pops the menu over that window only for editable fields", () => {
	const { webContents } = fixture();
	const win = { webContents };
	const popups: unknown[] = [];
	const built: unknown[] = [];
	attachContextMenu(win, { Menu: { buildFromTemplate: (template: unknown) => { built.push(template); return { popup: (options: unknown) => popups.push(options) }; } } });
	webContents.emit("context-menu", {}, { isEditable: false, misspelledWord: "", dictionarySuggestions: [], editFlags: allEdits });
	assert.deepEqual(popups, []);
	const frame = { url: "http://127.0.0.1:9000/" };
	webContents.emit("context-menu", {}, { isEditable: true, misspelledWord: "", dictionarySuggestions: [], editFlags: allEdits, frame, menuSourceType: "keyboard" });
	assert.deepEqual(popups, [{ window: win, frame, sourceType: "keyboard" }]);
	assert.deepEqual(shape(built[0] as Item[]), ["cut", "copy", "paste", "---", "selectAll"]);
});

it("the real app window (main.cjs createWindow) pops the menu for a misspelled word", () => {
	const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
	const mainRequire = createRequire(mainFile);
	const popups: Item[][] = [];
	class FakeWebContents extends EventEmitter {
		setWindowOpenHandler() {}
		send() {}
		getZoomFactor() { return 1; }
	}
	class FakeWindow extends EventEmitter {
		webContents = new FakeWebContents();
		loadURL() {}
		show() {}
		static getAllWindows() { return []; }
	}
	const app = Object.assign(new EventEmitter(), {
		isPackaged: true, name: "LearnHarness", setName() {},
		getPath: () => "/fixture/user-data", setPath() {},
		requestSingleInstanceLock: () => false, quit() {}, whenReady: async () => {},
	});
	const electron = {
		app, BrowserWindow: FakeWindow,
		Menu: { buildFromTemplate: (template: Item[]) => ({ popup: () => popups.push(template) }), setApplicationMenu() {} },
		ipcMain: { on() {}, handle() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
		shell: { openExternal: async () => {} },
	};
	const context = createContext({
		require: (id: string) => {
			if (id === "electron") return electron;
			if (id === "node:fs") return { readFileSync: () => "{}", mkdirSync() {}, appendFileSync() {} };
			return mainRequire(id);
		},
		process: { argv: [], env: {}, platform: "win32", on() {}, stdout: { write() {} } },
		__dirname: path.dirname(mainFile), URL,
		setInterval() {}, setTimeout() {},
	});
	runInContext(readFileSync(mainFile, "utf8"), context, { filename: mainFile });
	const win = runInContext(`createWindow("http://127.0.0.1:9000")`, context) as FakeWindow;
	win.webContents.emit("context-menu", {}, { isEditable: true, misspelledWord: "misspeled", dictionarySuggestions: ["misspelled"], editFlags: allEdits, frame: null, menuSourceType: "mouse" });
	assert.equal(popups.length, 1);
	assert.deepEqual(shape(popups[0]!), ["misspelled", "cut", "copy", "paste", "---", "selectAll"]);
});
