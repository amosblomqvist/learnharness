import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type, type TSchema } from "typebox";
import type { PluginAgentKind, PluginFieldToolName, PluginToolContext, PluginToolFieldContext } from "../../core/plugins.ts";
import { invalidInputResult } from "../tool-execute.ts";
import { withArgumentHeal } from "./heal.ts";

/** One plugin field admitted for one turn. The plugin host builds it; the agent merges it. */
export interface PluginToolFieldContribution {
	readonly pluginId: string;
	readonly name: string;
	readonly schema: TSchema;
	/** Takes the place of a host argument with the same name. */
	readonly replace: boolean;
	readonly validate?: (value: unknown, context: PluginToolFieldContext) => string[] | Promise<string[]>;
	/** False once the plugin is disabled or its activation ended. */
	live(): boolean;
	/** Record a package warning, for example when the validator throws. */
	warn(message: string): void;
}

/** The host tools that take plugin fields, per agent kind. */
export const PLUGIN_FIELD_TOOLS: Readonly<Record<PluginAgentKind, readonly PluginFieldToolName[]>> = Object.freeze({
	teacher: Object.freeze(["quiz", "explain"] as const),
	prober: Object.freeze(["probe", "recall"] as const),
	practice: Object.freeze(["problem"] as const),
});

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function without(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
	const copy = { ...value };
	for (const key of keys) delete copy[key];
	return copy;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * A copy of a host question or problem tool with the plugin fields added.
 * The fields lead the argument order and are required. The host schema object is
 * never changed. A field with `replace` takes the place of the host argument of the
 * same name: the host's own argument handling and `execute` never see that key.
 * Validators run before the host's `execute`; their problems refuse the call.
 */
export function withPluginFields(
	tool: AgentTool<any>,
	fields: readonly PluginToolFieldContribution[],
	context: PluginToolContext,
): AgentTool<any> {
	if (!fields.length) return tool;
	const base = tool.parameters as TSchema & { properties?: Record<string, TSchema> };
	const hostProperties = base.properties ?? {};
	const replaced = fields.filter(field => field.replace && Object.hasOwn(hostProperties, field.name)).map(field => field.name);
	const options: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(base)) if (key !== "type" && key !== "properties" && key !== "required") options[key] = value;
	const parameters = Type.Object({
		...Object.fromEntries(fields.map(field => [field.name, field.schema])),
		...without(hostProperties, replaced) as Record<string, TSchema>,
	}, options);
	const inner = tool.prepareArguments;
	const execute = tool.execute;
	const merged: AgentTool<any> = {
		...tool,
		parameters,
		prepareArguments: (args: unknown) => {
			if (!replaced.length || !record(args)) return inner ? inner.call(tool, args) : args;
			// The host prepares its own arguments without the replaced keys; the plugin's values go back on after.
			const own = Object.fromEntries(replaced.filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]));
			const prepared: unknown = inner ? inner.call(tool, without(args, replaced)) : without(args, replaced);
			return record(prepared) ? { ...without(prepared, replaced), ...own } : prepared;
		},
		async execute(toolCallId, input, signal, onUpdate) {
			const problems: string[] = [];
			const values = record(input) ? input : {};
			for (const field of fields) {
				if (!field.validate || !field.live()) continue;
				try {
					const found: unknown = await field.validate(values[field.name], { chatId: context.chatId, agent: context.agent, sessionKindId: context.sessionKindId, tool: tool.name as PluginFieldToolName });
					if (!Array.isArray(found) || !found.every(problem => typeof problem === "string")) throw new Error("validate must return a list of strings");
					problems.push(...found);
				} catch (error) {
					// A broken check must not lock the chat: the call goes ahead.
					field.warn(`check failed on ${tool.name}: ${errorText(error)}`);
				}
			}
			if (problems.length) return invalidInputResult(tool.name, problems);
			return execute.call(tool, toolCallId, replaced.length && record(input) ? without(input, replaced) as never : input, signal, onUpdate);
		},
	};
	return withArgumentHeal(merged);
}
