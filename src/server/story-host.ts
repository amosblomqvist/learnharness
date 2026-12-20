/** The composition of stories: the voice, its downloaded files, the service, and the wiring into the wake pipeline. */
import path from "node:path";
import { resolveStoryWriterSpec } from "../core/settings-resolution.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import type { StoryHost } from "../agent/tools/story.ts";
import { storyStore } from "../store/stories.ts";
import { deliverJobResult, setStoryContext, setStorySteers } from "./jobs.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { createStoryService, type StoryService } from "./stories.ts";
import { createVoice, storyVoiceDir, type Voice } from "./story-voice.ts";
import { createVoiceFiles } from "./story-voice-files.ts";
import { stores } from "./stores.ts";

interface Host {
	voice: Voice;
	files: ReturnType<typeof createVoiceFiles>;
	stories: StoryService;
}
const g = globalThis as typeof globalThis & { __lhStories?: Host };

function build(): Host {
	const program = storyVoiceDir();
	const files = createVoiceFiles({ available: () => storyVoiceDir() !== null, beforeRemove: () => voice.close() });
	// The voice process starts only when a scene first needs it; without the program it never does.
	const voice = createVoice({ dir: program ?? path.join(files.dir, ".."), models: files.dir });
	const stories = createStoryService({
		store: storyStore,
		chats: stores.chatStore,
		voice,
		voiceReady: files.ready,
		deliver: (steer) => void deliverJobResult(steer),
		async engineFor(chat) {
			const spec = resolveStoryWriterSpec(chat.settings, stores.settingsStore.readSettings());
			if (!spec) return "No model is set up for the story writer.";
			if (isSubscriptionProvider(spec.provider)) await refreshConnectionCatalog(spec.provider);
			if (!providerKeyPresent(spec.provider)) return `The key for ${spec.provider} is missing.`;
			try {
				return piEngineForSpec(
					spec,
					false,
					{ captured() {}, beforeDispatch() {}, noDispatch() {} },
					() => stores.settingsStore.readSettings()?.models?.strong?.cacheRetention,
				);
			} catch {
				return "The story writer's model is unavailable.";
			}
		},
	});
	setStorySteers({ pending: stories.pendingSteers, delivered: stories.delivered });
	setStoryContext(stories.contextFor);
	return { voice, files, stories };
}
const host = () => (g.__lhStories ??= build());

export const stories: StoryService = new Proxy({} as StoryService, { get: (_, key) => host().stories[key as keyof StoryService] });
export const storyVoiceFiles = () => host().files;
export const closeStoryVoice = () => g.__lhStories?.voice.close();

/** The `story` tool's host for one chat; undefined where the build has no voice program. */
export function storyToolHost(chatId: string): StoryHost | undefined {
	if (!storyVoiceDir()) return undefined;
	return {
		ready: () => host().files.ready(),
		start: (input) => host().stories.start(chatId, input),
	};
}

// Wire the wake pipeline at boot, so notes owed after a restart are found.
host();
