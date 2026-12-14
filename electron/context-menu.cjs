"use strict";

/** Electron shows no context menu by default, so the spellchecker's
 * suggestions were unreachable. Editable fields get the suggestions and the
 * standard edit commands; other right-clicks keep no menu. Renderer menus
 * that call preventDefault() never reach the "context-menu" event. */
/** Edit-role labels for non-English UI languages. English keeps Electron's
 * own role labels, so the English template is unchanged. */
const LABELS = {
	ko: { noSuggestions: "맞춤법 제안 없음", cut: "잘라내기", copy: "복사", paste: "붙여넣기", selectAll: "모두 선택" },
};

function contextMenuTemplate(params, webContents, language = "en") {
	if (!params.isEditable) return null;
	const labels = Object.prototype.hasOwnProperty.call(LABELS, language) ? LABELS[language] : null;
	const item = (role, enabled) => (labels ? { role, label: labels[role], enabled } : { role, enabled });
	const template = [];
	if (params.misspelledWord) {
		const suggestions = params.dictionarySuggestions ?? [];
		for (const suggestion of suggestions) {
			template.push({ label: suggestion, click: () => webContents.replaceMisspelling(suggestion) });
		}
		if (suggestions.length === 0) template.push({ label: labels ? labels.noSuggestions : "No Spelling Suggestions", enabled: false });
	}
	const flags = params.editFlags ?? {};
	template.push(
		item("cut", Boolean(flags.canCut)),
		item("copy", Boolean(flags.canCopy)),
		item("paste", Boolean(flags.canPaste)),
		{ type: "separator" },
		item("selectAll", Boolean(flags.canSelectAll)),
	);
	return template;
}

function attachContextMenu(win, { Menu, language = () => "en" }) {
	win.webContents.on("context-menu", (_event, params) => {
		const template = contextMenuTemplate(params, win.webContents, language());
		if (template) Menu.buildFromTemplate(template).popup({ window: win, frame: params.frame ?? undefined, sourceType: params.menuSourceType });
	});
}

module.exports = { contextMenuTemplate, attachContextMenu };
