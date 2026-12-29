import assert from "node:assert/strict";
import { act } from "react";

export function dropdownMenu(trigger: HTMLElement) {
	const menu = trigger.ownerDocument.getElementById(trigger.getAttribute("aria-controls") ?? "");
	assert.equal(menu?.getAttribute("role"), "menu", "dropdown opens an app menu");
	return menu!;
}

export async function chooseDropdown(trigger: HTMLElement, value: string) {
	assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
	await act(async () => trigger.click());
	const option = [...dropdownMenu(trigger).querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(row => row.getAttribute("value") === value);
	assert.ok(option && !option.disabled, `enabled dropdown option: ${value}`);
	await act(async () => option.click());
}
