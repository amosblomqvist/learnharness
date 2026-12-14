import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { Value } from "typebox/value";
import {
	experienceCommand,
	experienceDefinition,
	validExperienceState,
	type ExperienceDefinition,
} from "../../core/experience.ts";
import { experienceDocument } from "../../../lib/experience-document.ts";

const previewInput = Type.Object(
	{
		definition: experienceDefinition,
		state: Type.Optional(Type.String({ maxLength: 24000 })),
		mode: Type.Optional(experienceCommand.properties.mode),
		steps: Type.Array(
			Type.Object(
				{ selector: Type.String({ minLength: 1, maxLength: 160 }), value: Type.Optional(Type.String({ maxLength: 500 })) },
				{ additionalProperties: false },
			),
			{ maxItems: 8 },
		),
	},
	{ additionalProperties: false },
);

export function experienceTools() {
	// A preview belongs to this agent only. Only the exact checked document can be published.
	let checked: { id: string; definition: ExperienceDefinition } | undefined;
	const preview: AgentTool<typeof previewInput> = {
		name: "experience_preview",
		label: "Preview interactive experience",
		executionMode: "sequential",
		parameters: previewInput,
		description: `Design any custom right-panel learning UI in self-contained HTML with inline style and script, including games, SVG, canvas or drag interactions. Use this for custom experiences, NOT the asynchronous demo job. No network, external libraries, storage, parent access or navigation. Responsive from 340px. LearnHarness owns the UI theme. Use native controls, button.primary for the main action, aria-pressed for toggles, .row, .stack, .panel, .muted, .mono and table. Use the existing 4px spacing scale, --radius, --font-ui, --font-mono. No branding, custom UI fonts, hardcoded UI colors or theme resets. Style layout and illustrations freely. Use CSS var(--background), --foreground, --card, --border, --muted-foreground, --primary, --primary-foreground, --accent, --lh-success, --lh-error, --lh-warning in SVG and controls. Read computed tokens for canvas. Keep the main activity visible above secondary metrics.
 definition.initial is a JSON object encoded as a STRING with defaults for every persistent key. lesson.state is that restored object. Call lesson.save(completeObject) after each meaningful learner action, not each animation frame. Render from lesson.state on load. lesson.mode is Explain, Practice or Test. Optional DOM helpers return elements: lesson.slider(label,min,max,step,value,changeCallback), lesson.line(numberArray), lesson.table(headers,rows). Use your own UI freely. No secrets or answer keys in HTML.
 For edits preserve definition.id and top-level keys for compatible values, rename incompatible ones. Pass merged current state as state for preview only. Supply steps to exercise the page: CSS selector alone clicks, with value fills a control. Check screenshot and resulting state. Correct errors by previewing a full replacement. Then call experience with the returned preview token.`,
		async execute(_id, input) {
			checked = undefined;
			if (
				!Value.Check(previewInput, input) ||
				!validExperienceState(input.definition.initial) ||
				!validExperienceState(input.state ?? "{}")
			)
				throw Error("Provide valid HTML and JSON object strings for initial and state.");
			const { loadIsolatedPage, withSystemBrowserPage } = await import("../subagents/headless.ts");
			const id = randomUUID();
			const html = experienceDocument(
				input.definition.html,
				input.state ?? input.definition.initial,
				input.mode ?? "Practice",
				{},
				id,
			);
			const png = await withSystemBrowserPage(async (page) => {
				const old = page.viewport();
				const errors: string[] = [];
				const onError = (err: unknown) => errors.push(String(err).slice(0, 300));
				page.on("pageerror", onError);
				try {
					await page.setViewport({ width: 500, height: 720 });
					const cleanup = await loadIsolatedPage(
						page,
						'<!doctype html><style>*{margin:0;border:0}iframe{display:block;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
						true,
					);
					try {
						await page.evaluate(
							({ html, id }) => {
								const frame = document.querySelector("iframe")!;
								const log: { state?: string; error?: string } = {};
								Object.assign(window, { previewLog: log });
								window.addEventListener("message", (e) => {
									if (e.source !== frame.contentWindow || e.data?.instance !== id || typeof e.data.value !== "string")
										return;
									if (e.data.type === "experience-save") log.state = e.data.value.slice(0, 24000);
									if (e.data.type === "experience-error") log.error = e.data.value.slice(0, 300);
								});
								frame.srcdoc = html;
							},
							{ html, id },
						);
						const frame = await page.waitForFrame((f) => f.url() === "about:srcdoc", { timeout: 5000 });
						await frame.waitForFunction(() => document.readyState === "complete", { timeout: 5000 });
						for (const step of input.steps) {
							const target = await frame.waitForSelector(step.selector, { visible: true, timeout: 1800 });
							if (!target) throw Error("Preview element missing");
							if (step.value === undefined) await target.click();
							else
								await target.evaluate((node, value) => {
									if (!(
										node instanceof HTMLInputElement ||
										node instanceof HTMLSelectElement ||
										node instanceof HTMLTextAreaElement
									))
										throw Error("Expected a form control");
									node.value = value;
									node.dispatchEvent(new Event("input", { bubbles: true }));
									node.dispatchEvent(new Event("change", { bubbles: true }));
								}, step.value);
						}
						await new Promise((resolve) => setTimeout(resolve, 220));
						const image = await page.screenshot({ type: "png" });
						const log = await page.evaluate(
							() => (window as unknown as { previewLog: { error?: string; state?: string } }).previewLog,
						);
						if (log.error || errors.length) throw Error("Repair the preview: " + (log.error || errors[0]));
						if (frame.detached || frame.url() !== "about:srcdoc")
							throw Error("Keep the experience inside its original document.");
						return { image, state: log.state };
					} finally {
						await cleanup();
					}
				} finally {
					page.off("pageerror", onError);
					if (old) await page.setViewport(old);
				}
			});
			checked = { id, definition: input.definition };
			return {
				content: [
					{
						type: "text",
						text: JSON.stringify({
							preview: id,
							afterInteraction: png.state ?? "No state saved. Check lesson.save if your action should persist.",
						}),
					},
					{ type: "image", mimeType: "image/png", data: Buffer.from(png.image).toString("base64") },
				],
				details: { preview: id },
			};
		},
	};
	const publish: AgentTool<typeof experienceCommand> = {
		name: "experience",
		label: "Interactive experience",
		executionMode: "sequential",
		parameters: experienceCommand,
		description:
			"Publish the exact experience_preview token after inspecting its screenshot. Use open for an explicit request, suggest otherwise, edit with current revision for changes. Preserve compatible state. Practice requires approval. Never edit Test. For Test help call hint with current revision and summary only, before giving a hint. Do not assume approval.",
		async execute(_id, input) {
			if (
				!Value.Check(experienceCommand, input) ||
				((input.action === "edit" || input.action === "hint") && !input.revision)
			)
				throw Error("Provide the current revision for edits and hints.");
			const definition = input.action === "hint" ? undefined : checked?.definition;
			if (input.action !== "hint" && (!checked || input.preview !== checked.id))
				throw Error("Preview the complete experience first and use its latest token.");
			checked = undefined;
			return {
				content: [
					{
						type: "text",
						text: "Sent to the exercise panel. Reply briefly in text. The next learner snapshot confirms acceptance.",
					},
				],
				details: definition ? { ...input, definition } : input,
			};
		},
	};
	return [preview, publish] as const;
}
