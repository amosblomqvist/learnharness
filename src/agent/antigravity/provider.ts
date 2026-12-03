import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";

import { antigravitySwitchOn } from "../../core/fork-config.ts";
import { AcpTransportError } from "./acp-client.ts";
import { AntigravityMessage, ANTIGRAVITY_PROVIDER } from "./constants.ts";
import { antigravityHost } from "./host.ts";
import { findConfigOption, levelsFrom, modelsFromOptions, toPiModel, type AgentModel } from "./models.ts";
import { antigravityRuntime, isValueRefusal, type AgentConnection, type AntigravityRuntime } from "./runtime.ts";
import { closeRawSession, openRawSession, setSessionOption } from "./session.ts";
import { streamAntigravity } from "./stream.ts";

/**
 * The pi provider. Its models are only the ones the agent last reported
 * (persisted by the server), and none at all while the server switch is off
 * or the server says the provider is unavailable.
 */
export function createAntigravityProvider(
	streamSimple: StreamFunction<Api, SimpleStreamOptions> = streamAntigravity,
	models: () => readonly AgentModel[] = () => antigravityHost().models(),
	providerId: string = ANTIGRAVITY_PROVIDER,
	providerName = "Antigravity",
): Provider {
	const provider = createProvider({
		id: providerId,
		name: providerName,
		// The agent owns its sign-in; LearnHarness holds no credential for it.
		auth: { apiKey: { name: `${providerName} CLI`, resolve: async () => ({ auth: {}, source: "agy CLI" }) } },
		models: [],
		api: { stream: streamSimple, streamSimple },
	});
	const list = (): Model<Api>[] => (antigravitySwitchOn() ? models().map((m) => toPiModel(m, providerId)) : []);
	return { ...provider, getModels: list, getAllModels: list };
}

export interface ConnectionCheck {
	agentVersion: string | null;
	models: AgentModel[];
}

/** "Check connection": start the process if needed, open one session, read its models. No prompt. */
/**
 * The agent reports thinking levels only for the model a session currently selects, so the check
 * selects each model in turn on its own throwaway session and reads the levels from the answer.
 * A model whose selection fails, or whose answer doesn't confirm it, gets no levels.
 */
async function discoverLevels(connection: AgentConnection, sessionId: string, initial: unknown, listed: AgentModel[]): Promise<AgentModel[]> {
	// `listed` came from this same option, so it is non-empty only when the option exists.
	const modelOption = findConfigOption(initial, "model");
	if (!modelOption) return [];
	const found: AgentModel[] = [];
	for (const model of listed) {
		let view: unknown;
		if (model.id === modelOption.currentValue) view = initial;
		else {
			try {
				view = (await setSessionOption(connection, sessionId, modelOption.configId, model.id)).configOptions;
			} catch (error) {
				// A refusal of this one model costs only its levels; anything else fails the check.
				if (!isValueRefusal(error)) throw error;
			}
		}
		if (!connection.alive) throw connection.failure ?? new AcpTransportError("closed", AntigravityMessage.Exited);
		const confirmed = findConfigOption(view, "model")?.currentValue === model.id;
		found.push({ ...model, ...(confirmed ? levelsFrom(view) : { levels: [] }) });
	}
	return found;
}

export async function checkAntigravityAgent(runtime: AntigravityRuntime = antigravityRuntime()): Promise<ConnectionCheck> {
	const { connection, release } = await runtime.acquire();
	let sessionId = "";
	try {
		// A missing or empty id breaks the protocol for the whole connection; killed while the answer was
		// in flight (a bad line, the sign-in line): not a success.
		const created = await openRawSession(connection);
		sessionId = created.sessionId;
		// Never touch a session a turn is watching (a duplicate id must not change or end someone else's reply):
		// then the levels stay as they were.
		const shared = connection.watching(sessionId);
		const { configOptions } = created;
		const listed = modelsFromOptions(configOptions) ?? [];
		const models = shared ? listed : await discoverLevels(connection, sessionId, configOptions, listed);
		return { agentVersion: connection.handshake.agentVersion, models };
	} finally {
		// The throwaway session is closed however the check ended, unless a turn owns that id.
		if (sessionId && !connection.watching(sessionId)) closeRawSession(connection, sessionId);
		release();
	}
}
