import type { Api, Model, ThinkingLevel, TranscriptContext } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import type { ResolvedAntigravityRuntime } from "./installation.ts";

export function configurationForReuse(
	model: Model<Api>,
	context: TranscriptContext,
	reasoning: ThinkingLevel | undefined,
	runtime: ResolvedAntigravityRuntime,
	profileDir: string,
	disableTelemetry = true,
) {
	const configuration = {
		model,
		reasoning: reasoning ?? null,
		systemPrompt: getCurrentSystemPrompt(context.messages),
		tools: getCurrentTools(context.messages),
		runtime: {
			source: runtime.source,
			kind: runtime.kind,
			executablePath: runtime.executablePath,
			harnessPath: runtime.harnessPath ?? null,
			args: runtime.args,
			version: runtime.version,
		},
		profileDir,
		disableTelemetry: runtime.kind === "cli" ? disableTelemetry : null,
	};
	// Compare the JSON representation sent to ACP, without TypeBox's schema symbols.
	return JSON.parse(JSON.stringify(configuration)) as typeof configuration;
}
