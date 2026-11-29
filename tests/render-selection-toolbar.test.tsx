import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageCircleQuestion, Quote } from "lucide-react";
import { SelectionToolbarButtons, type SelectionAction } from "../components/selection-toolbar.tsx";

const action = (id: string, label: string, icon: SelectionAction["icon"]): SelectionAction => ({
	id, label, ariaLabel: label, icon, visible: () => true, onSelect: () => true,
});

it("the selection toolbar reads Ask then Cite, as plain words", () => {
	const html = renderToStaticMarkup(
		<SelectionToolbarButtons
			capture={{} as never}
			actions={[action("side-ask", "Ask", MessageCircleQuestion), action("cite", "Cite", Quote)]}
			onDone={() => {}}
		/>,
	);
	assert.ok(html.indexOf(">Ask<") >= 0 && html.indexOf(">Ask<") < html.indexOf(">Cite<"));
	assert.doesNotMatch(html, /<svg/, "no icons, just words");
});
