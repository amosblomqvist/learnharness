import assert from "node:assert/strict";
import { PluginFrontendManager } from "../../components/plugin-manager.ts";
import { createPluginUiStore } from "../../components/plugin-ui-host.tsx";
import type { PluginFrontendContext, PluginInfo } from "../../src/core/index.ts";

const info: PluginInfo = { id: "fixture", origin: "community", enabled: true, status: "active", revision: "1", manifest: { apiVersion: 1, id: "fixture", name: "Fixture", version: "1.0.0", minAppVersion: "0.4.1", main: "index.js" } };

/** A plugin activated by the real manager. Each of its editors puts one text field
 *  in the editor and one beside Submit, and binds Tab in both. */
export async function managedSlotPlugin() {
	const mounts: { signal: AbortSignal; fields: HTMLTextAreaElement[] }[] = [];
	let context!: PluginFrontendContext;
	const bindTab = (field: HTMLElement) => context.ui.registerEditorTabHandler(field, () => true, { signal: new AbortController().signal });
	const mount = (container: HTMLElement, props: { signal: AbortSignal; submitRowContainer?: HTMLElement; onChange(state: { status: "ready"; value: string }): void }) => {
		const fields = [container, props.submitRowContainer!].map(root => root.appendChild(container.ownerDocument.createElement("textarea")));
		mounts.push({ signal: props.signal, fields });
		fields.forEach(bindTab);
		props.onChange({ status: "ready", value: "x" });
		return { update() {}, focus() { fields[0]!.focus(); }, dispose() {} };
	};
	const store = createPluginUiStore();
	const manager = new PluginFrontendManager({
		fetch: async () => Response.json({}), pathname: () => "/", navigate() {}, createUi: options => store.createUi(options),
		async importModule() { return { activate(active) {
			context = active;
			active.registerQuestionRenderer({ id: "code", supportedContractVersions: [1], mountAnswerEditor: mount });
			active.registerProblemRenderer({ id: "code", supportedContractVersions: [1], mountSubmissionEditor: mount });
		} }; },
	});
	manager.reconcile([info]); await new Promise<void>(resolve => setImmediate(resolve));
	return {
		manager, mounts,
		question: () => manager.getSnapshot().questionRenderers![0]!, problem: () => manager.getSnapshot().problemRenderers![0]!,
		/** Both fields hold a live Tab binding owned by this mount. */
		assertBound(index: number) { for (const field of mounts[index]!.fields) assert.throws(() => bindTab(field), /already has a Tab handler/); },
		/** Even put back on the page, neither place belongs to the plugin any more. */
		assertRetired(index: number) {
			const { signal, fields } = mounts[index]!;
			assert.equal(signal.aborted, true);
			for (const field of fields) {
				const root = field.parentElement!; if (!root.isConnected) document.body.append(root);
				assert.throws(() => bindTab(field), /this plugin's mount/); root.remove();
			}
		},
	};
}
