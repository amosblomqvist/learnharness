"use strict";

/** Electron shows no context menu by default, so the spellchecker's
 * suggestions were unreachable. Editable fields get the suggestions and the
 * standard edit commands; other right-clicks keep no menu. Renderer menus
 * that call preventDefault() never reach the "context-menu" event. */
function contextMenuTemplate(params, webContents, options) {
	if (!params.isEditable) return null;
	const ru = options?.locale === "ru";
	const template = [];
	if (params.misspelledWord) {
		const suggestions = params.dictionarySuggestions ?? [];
		for (const suggestion of suggestions) {
			template.push({ label: suggestion, click: () => webContents.replaceMisspelling(suggestion) });
		}
		if (suggestions.length === 0) {
			template.push({ label: ru ? "Нет вариантов исправления" : "No Spelling Suggestions", enabled: false });
		}
	}
	const flags = params.editFlags ?? {};
	const label = (ruText) => (ru ? { label: ruText } : {});
	template.push(
		{ role: "cut", ...label("Вырезать"), enabled: Boolean(flags.canCut) },
		{ role: "copy", ...label("Копировать"), enabled: Boolean(flags.canCopy) },
		{ role: "paste", ...label("Вставить"), enabled: Boolean(flags.canPaste) },
		{ type: "separator" },
		{ role: "selectAll", ...label("Выделить всё"), enabled: Boolean(flags.canSelectAll) },
	);
	return template;
}

function attachContextMenu(win, { Menu, getLocale }) {
	win.webContents.on("context-menu", (_event, params) => {
		const locale = typeof getLocale === "function" ? getLocale() : "en";
		const template = contextMenuTemplate(params, win.webContents, { locale });
		if (template) Menu.buildFromTemplate(template).popup({ window: win, frame: params.frame ?? undefined, sourceType: params.menuSourceType });
	});
}

module.exports = { contextMenuTemplate, attachContextMenu };
